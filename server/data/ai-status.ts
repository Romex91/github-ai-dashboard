import { runCmd, gh, daysSince, CHAOS, CMD_TIMEOUT, runWithCmdLog } from '../lib/helpers.ts';
// Prefetch yields to live demand — see beginLiveAi in github-service.ts.
import { beginLiveAi, endLiveAi } from './github-service.ts';
import { homedir } from 'node:os';
import { readCacheEntry, writeCacheEntry, hashPrompt, cleanAiCache } from './ai-cache.ts';
import { fetchIssueDetails, fetchPRSummary, fetchPRPromptData, fetchRecentComments } from './github-api.ts';
import { checkDivergence } from './repo-scan.ts';
import { cleanChatPrompts } from '../lib/launch-chat.ts';
import type {
  CorrespondenceEntry,
  FailingCheck,
  AiStreamEvents, DashItem, ItemDetails, ItemMap, PrDetailsEvent, Section,
} from '../../shared/types.ts';
import type http from 'node:http';
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/node';
import { patchFor, sseOnError, type Patcher, type RowContext } from '../render/stream-patch.ts';

// One line of the chronological digest the prompt shows claude. Built from
// GraphQL/REST nodes whose own shapes are external and only partly read, so
// those arrive as `any` while what this file BUILDS is typed.
interface TimelineEntry {
  timestamp: string | null;
  author?: string;
  type: string;
  body: string;
  threadId?: string | null;
  id?: string;
  path?: string;
  line?: number;
  diffHunk?: string;
  url?: string | null;
  htmlUrl?: string | null;
  commentId?: number;
  reactions?: string;
}

function buildTimeline(d: ItemDetails): string[] {
  const entries: TimelineEntry[] = [];
  const botLogins = new Set<string>();

  const commentReactions: Map<number, string> = d.commentReactions || new Map();
  for (const c of (d.comments || []) as any[]) {
    // Extract numeric comment ID from URL (e.g. #issuecomment-12345 → 12345)
    const commentId = c.url ? parseInt(c.url.split('-').pop()!) : null;
    const reactions = (commentId === null ? '' : commentReactions.get(commentId)) || '';
    entries.push({
      timestamp: c.createdAt,
      author: c.author?.login,
      type: 'comment',
      threadId: null,
      body: c.body || '',
      url: c.url || null,
      reactions,
    });
  }

  for (const r of (d.reviews || []) as any[]) {
    entries.push({
      timestamp: r.submittedAt,
      author: r.author?.login,
      type: `review:${r.state}`,
      threadId: null,
      body: r.body || '',
    });
  }

  for (const c of (d.commits || []) as any[]) {
    entries.push({
      timestamp: c.date,
      author: c.author,
      type: 'commit',
      body: `${c.sha} ${c.message}`,
    });
  }

  for (const rc of (d.reviewComments || []) as any[]) {
    entries.push({
      timestamp: rc.created_at,
      author: rc.user?.login,
      type: rc.isOutdated ? 'review-comment:outdated' : 'review-comment',
      threadId: rc.in_reply_to_id ? String(rc.in_reply_to_id) : null,
      id: String(rc.id),
      path: rc.path,
      line: rc.line,
      diffHunk: rc.diffHunk,
      body: rc.body || '',
      url: rc.url || null,
      htmlUrl: d.htmlUrl || null,
      commentId: rc.id,
    });
  }

  entries.sort((a, b) => new Date(a.timestamp || 0).getTime() - new Date(b.timestamp || 0).getTime());

  return entries
    .filter((e) => !botLogins.has(e.author ?? '') && e.body.trim())
    .map(e => {
      const ts = e.timestamp ? new Date(e.timestamp).toISOString().replace('T', ' ').slice(0, 16) : '?';
      const thread = e.threadId ? ` [reply-to:${e.threadId}]` : '';
      const id = e.id ? ` [id:${e.id}]` : '';
      const lineSuffix = e.line ? `:${e.line}` : '';
      const path = e.path ? ` [${e.path}${lineSuffix}]` : '';
      const urlSuffix = e.url ? ` (comment url:${e.url})` : '';
      const reactionsSuffix = e.reactions ? ` reactions:${e.reactions}` : '';
      const prefix = `[${ts}] @${e.author} [${e.type}]${id}${thread}${path}${urlSuffix}${reactionsSuffix}`;
      const diffContext = e.diffHunk ? `\n    \`\`\` diff ${e.path}:${e.line}\n    ${e.diffHunk.split('\n').slice(-5).join('\n    ')}\n    \`\`\`` : '';
      const body = e.body.slice(0, 300).replace(/\n/g, '\n  ');
      return `${prefix}${diffContext}\n  ${body}`;
    });
}

export function buildContextForPR(pr: DashItem): string {
  const d = pr.details || {};

  const timeline = buildTimeline(d);

  const checks = ((d.statusCheckRollup || []) as any[]).map((c) => ({
    name: c.name || c.context || '',
    state: c.state || c.conclusion || c.status || '',
    url: c.detailsUrl || c.targetUrl || '',
  }));

  const typeMap: Partial<Record<Section, string>> = { mine: 'My PR', review: 'Review requested from me', mentioned: 'Mentioned in this PR', 'commented-pr': 'I commented on this PR' };

  const pendingReviewers = ((d.reviewRequests || []) as any[]).map((r) => r.login || r.name || r.slug || 'unknown');
  // Resolve effective review state: COMMENTED doesn't override a prior APPROVED
  const effectiveReviewState = new Map<string, string>();
  for (const r of (d.reviews || []) as any[]) {
    const login = r.author?.login;
    if (!login) continue;
    if (r.state === 'COMMENTED' && effectiveReviewState.get(login) === 'APPROVED') continue;
    effectiveReviewState.set(login, r.state);
  }
  const latestReviews = [...effectiveReviewState].map(([login, state]) => `${login}: ${state}`);

  // Detect reviewers whose comments are all in outdated threads
  const reviewerComments = new Map<string, { total: number; outdated: number }>();
  for (const rc of (d.reviewComments || []) as any[]) {
    const author = rc.user?.login;
    if (!author) continue;
    if (!reviewerComments.has(author)) reviewerComments.set(author, { total: 0, outdated: 0 });
    const entry = reviewerComments.get(author)!;
    entry.total++;
    if (rc.isOutdated) entry.outdated++;
  }
  // A reviewer who approved still counts as approved even if they later left a COMMENTED review
  const approvedAuthors = new Set<string>();
  const resolvedAuthors = new Set<string>();
  for (const r of ((d.reviews || []) as any[]).slice().reverse()) {
    const login = r.author?.login;
    if (!login || resolvedAuthors.has(login)) continue;
    if (r.state === 'APPROVED') { approvedAuthors.add(login); resolvedAuthors.add(login); }
    else if (r.state !== 'COMMENTED') resolvedAuthors.add(login);
  }
  const needReReview: string[] = [];
  for (const [author, { total, outdated }] of reviewerComments) {
    if (total > 0 && total === outdated && !approvedAuthors.has(author)) needReReview.push(author);
  }

  return [
    `Title: ${pr.title}`,
    `Repo: ${pr.repo}`,
    `Type: ${typeMap[pr.section] || 'Unknown'}`,
    pr.state ? `PR State: ${pr.state}` : null,
    `Draft: ${d.isDraft || false}`,
    `Review decision: ${d.reviewDecision || 'NONE'} (reflects branch protection rules — REVIEW_REQUIRED means approval requirements are NOT yet met)`,
    `Pending review requests: ${pendingReviewers.length ? pendingReviewers.join(', ') : 'none'}`,
    `Latest reviews: ${latestReviews.length ? latestReviews.join(', ') : 'none'}`,
    needReReview.length ? `IMPORTANT! Need to re-request review from: ${needReReview.map(u => '@' + u).join(', ')} (all their comments are in outdated threads)` : null,
    `Mergeable: ${d.mergeable || 'UNKNOWN'}`,
    `Labels: ${((d.labels || []) as any[]).map((l) => l.name).join(', ') || 'none'}`,
    `Days since last update: ${pr.days}`,
    `\n# CI Checks:\n${checks.length ? checks.map(c => `  ${c.state} ${c.name} ${c.url}`).join('\n') : '  (none)'}`,
    `\n# Timeline (all comments/reviews, chronological):\n${timeline.length ? timeline.join('\n') : '  (none)'}`,
    `\nPR Body:\n${(d.body || '(empty)').slice(0, 1000)}`,
    `\nDiff:\n${d.diff || '(unavailable)'}`,
  ].filter(Boolean).join('\n');
}

export function buildPromptForPR(pr: DashItem, ghUsername: string | null): string {
  const context = buildContextForPR(pr);

  const correspondenceRules = `
- correspondence: Your primary focus. Return a "correspondence" array of ALL relevant conversation starting from the first time ${ghUsername} appears, in chronological order. Very important to extract ALL citations so outside readers understand what happened without opening the PR.
- statusText: if there was a response, or conversation is just hanging waiting somebody. What is the current state of the discussion involving ${ghUsername}?
- Consider emoji reactions as implicit response (e.g. thumbs-up on a comment means acknowledgment). Mention reactions in statusText.
- Consider appropriate code change as implicit response. Mention in statusText
- good: discussion resolved, my points addressed, or PR state makes it moot
- warning: discussion ongoing, may need my input
- bad: ${ghUsername} was asked something and haven't responded, or my comment was ignored
- autoArchive: set to true if ${ghUsername}'s involvement is trivial and not worth tracking. Examples: only approved with "LGTM", only left emoji reactions, only short acknowledgments like "thanks" or "looks good". If there is any meaningful conversation, code review feedback, or unresolved questions involving ${ghUsername}, set to false.`;

  const mentionedRules = correspondenceRules;
  const commentedRules = correspondenceRules;

  const standardRules = `
- statusText should contain the most important details about the PR: ongoing discussions, unfixed issues, pending tasks, or if it's time to ping reviewers. Pick details that are most important for me.
- ALWAYS prefix usernames with @ in statusText (e.g. @alice, @bob). Never write bare usernames.
- Check approval requirements: reviewDecision "APPROVED" means all branch protection requirements are met. "REVIEW_REQUIRED" means approvals are still needed — mention pending reviewers by name.
- good: Approved + CI green/no CI = ready to merge
- warning: Awaiting review with CI passing/no CI, or approved with CI failures, or CI still running. Some questions or concerns are left unanswered. Mention who still needs to review.
- bad: CI failures without approval, or stale 50+ days
- For review-requested PRs: focus on what the reviewer needs to know`;

  const isCorrespondence = pr.section === 'mentioned' || pr.section === 'commented-pr';
  const rules = pr.section === 'mentioned' ? mentionedRules : pr.section === 'commented-pr' ? commentedRules : standardRules;
  const returnShape = isCorrespondence
    ? '{"statusText":"<description>","statusClass":"<good|warning|bad>","autoArchive":<true|false>,"correspondence":[{"author":"<username>","text":"<comment summary>","url":"<comment URL>"}]}'
    : '{"statusText":"<10-20 word description>","statusClass":"<good|warning|bad>","ciUrl":"<failing CI URL or null>"}';

  return `You are a JSON API. Analyze this GitHub PR and return ONLY a single JSON object (no markdown fences, no explanation).

${context}

Return: ${returnShape}

Rules:${rules}`;
}

export function buildContextForIssue(issue: DashItem): string {
  const d = issue.details || {};

  const issueCommentReactions: Map<number, string> = d.commentReactions || new Map();
  const comments = ((d.comments || []) as any[])
    .map((c) => {
      const urlSuffix = c.url ? ` (comment url:${c.url})` : '';
      const commentId = c.url ? parseInt(c.url.split('-').pop()!) : null;
      const reactions = (commentId === null ? '' : issueCommentReactions.get(commentId)) || '';
      const reactionsSuffix = reactions ? ` reactions:${reactions}` : '';
      return `@${c.author?.login}${urlSuffix}${reactionsSuffix}:\n  ${(c.body || '').slice(0, 300).replace(/\n/g, '\n  ')}`;
    });

  const assignees = ((d.assignees || []) as any[]).map((a) => a.login);

  const typeMap: Partial<Record<Section, string>> = { 'assigned-issue': 'Assigned to me', 'mentioned-issue': 'Mentioned in this issue', 'created-issue': 'Created by me', 'commented-issue': 'I commented on this issue' };

  return [
    `Title: ${issue.title}`,
    `Repo: ${issue.repo}`,
    `Type: ${typeMap[issue.section] || 'Unknown'}`,
    `Labels: ${((d.labels || []) as any[]).map((l) => l.name).join(', ') || 'none'}`,
    `Assignees: ${assignees.join(', ') || 'none'}`,
    `Days since last update: ${issue.days}`,
    `\nComments (excluding bots):\n${comments.length ? comments.join('\n') : '  (none)'}`,
    `\nIssue Body:\n${(d.body || '(empty)').slice(0, 1000)}`,
  ].filter(Boolean).join('\n');
}

export function buildPromptForIssue(issue: DashItem, ghUsername: string | null): string {
  const context = buildContextForIssue(issue);

  const isCorrespondence = issue.section === 'mentioned-issue' || issue.section === 'commented-issue';

  const standardRules = `
- ALWAYS start statusText with "Waiting on @username:" or "Action needed by @username:" identifying who must act next based on the comment thread
- If no comments exist, use the assignee(s). If no assignee, use the issue author.
- bad: I (${ghUsername}) need to take action and haven't yet
- warning: Issue is active, may need my attention soon, or I should check in
- good: No action needed from me right now (waiting on others, stale/low-priority, or I already responded)
- Be specific about what action is needed if any`;

  const correspondenceIssueRules = `
- correspondence: Your primary focus. Return a "correspondence" array of ALL relevant conversation starting from the first time ${ghUsername} appears, in chronological order. Very important to extract ALL citations so outside readers understand what happened without opening the issue.
- statusText: if there was a response, or conversation is just hanging waiting somebody. What is the current state of the discussion involving ${ghUsername}?
- Consider emoji reactions as implicit response (e.g. thumbs-up on a comment means acknowledgment). Mention reactions in statusText.
- If no response yet but issue is closed, note that it's resolved
- good: discussion resolved, my points addressed, or issue closed
- warning: discussion ongoing, may need my input
- bad: ${ghUsername} was asked something and haven't responded, or my comment was ignored
- autoArchive: set to true if ${ghUsername}'s involvement is trivial and not worth tracking. Examples: only left emoji reactions, only short acknowledgments like "thanks" or "looks good". If there is any meaningful conversation or unresolved questions involving ${ghUsername}, set to false.`;

  const mentionedIssueRules = correspondenceIssueRules;
  const commentedIssueRules = correspondenceIssueRules;

  const rules = issue.section === 'mentioned-issue' ? mentionedIssueRules : issue.section === 'commented-issue' ? commentedIssueRules : standardRules;
  const returnShape = isCorrespondence
    ? '{"statusText":"<description>","statusClass":"<good|warning|bad>","autoArchive":<true|false>,"correspondence":[{"author":"<username>","text":"<comment summary>","url":"<comment URL>"}]}'
    : '{"statusText":"<10-20 word description>","statusClass":"<good|warning|bad>"}';

  return `You are a JSON API. Analyze this GitHub issue and return ONLY a single JSON object (no markdown fences, no explanation).

My GitHub username is: ${ghUsername}

${context}

Return: ${returnShape}

Rules:${rules}`;
}

function buildPromptForItem(item: DashItem, ghUsername: string | null): string {
  if (item.isIssue) return buildPromptForIssue(item, ghUsername);
  return buildPromptForPR(item, ghUsername);
}

function buildContextForItem(item: DashItem): string {
  if (item.isIssue) return buildContextForIssue(item);
  return buildContextForPR(item);
}

// Under twin-servers a claude call can sit in the host proxy's queue before it
// even starts, so it needs a longer wall budget than local.
const CLAUDE_TWIN = process.env.TWIN_SERVERS === 'true';
const claudeTimeout = () => (CLAUDE_TWIN ? 180_000 : CMD_TIMEOUT);
/** CLAUDECODE would make the child think it is running inside Claude Code. */
function claudeEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.CLAUDECODE;
  return env;
}

export interface ComputedStatus {
  statusText: string;
  statusClass: string;
  ciUrl: string | null;
  correspondence: CorrespondenceEntry[] | null;
  autoArchive: boolean;
  lastCommentAt: string | null;
  /**
   * What the "copy prompt for debugging" tooltip shows.
   *
   * Byte-identical to what the old dashboard streams as `ai-log`, CMD line
   * included, and always in the CACHED form: by the time any page renders this
   * row the answer IS cached, which is the form that dashboard shows too.
   */
  log: string;
  /**
   * The PR a Checkouts row turned out to have, when it had one.
   *
   * Carried HERE because computeItemStatus discovers it by mutating the item,
   * and checkoutRows() rebuilds every row from the clone index on each render —
   * so the discovery is thrown away unless the prefetch keeps it. Without this a
   * checkout row renders only its path, losing the number, title, state badge
   * and age that control shows: one line per row, and the whole Checkouts tab
   * comes out ~157px short.
   */
  discoveredPr?: { title: string; html_url: string; number: number; state?: string; updated_at: string; days: number };
  /**
   * The head branch and failing checks — the other half of what `pr-details`
   * used to patch in.
   *
   * Control fills the branch and CI columns from that event. A prefetched row
   * never receives it, so without these the two cells sit at "queued..." for
   * ever: a visible diff AND a hang, because settleAi waits for .status-loading
   * to clear and it never does.
   */
  branch?: string;
  failing?: FailingCheck[];
}

/** Optional progress taps. The STREAM wires these to SSE; the service passes none. */
export interface ComputeHooks {
  onPhase?: (phase: string) => void;
  onLog?: (text: string) => void;
  onPrDetails?: (d: Omit<PrDetailsEvent, 'index'>) => void;
}

/** `RESPONDED.` wins over whatever claude said, once I have replied. */
function applyResponded(item: DashItem, statusText: string, statusClass: string) {
  if (item.iResponded && !statusText.startsWith('RESPONDED.')) {
    return { statusText: 'RESPONDED. ' + statusText, statusClass: 'good' };
  }
  return { statusText, statusClass };
}

/**
 * Cheap to call repeatedly: hashPrompt keys the cache on the PROMPT, so an item
 * whose content has not changed is a cache hit costing nothing. That is what
 * makes a 15-minute tier affordable — only genuinely-changed items pay.
 */
export async function computeItemStatus(
  item: DashItem,
  ghUsername: string | null,
  signal?: AbortSignal,
  hooks: ComputeHooks = {},
): Promise<ComputedStatus> {
  let discovered: ComputedStatus['discoveredPr'];
  let branch: string | undefined;
  let failingChecks: FailingCheck[] | undefined;
  // A Checkouts row has no PR of its own until we look for one. Discovering it
  // is a command like any other, so it belongs on the tiers too — this used to
  // live only in the stream, which is why checkout rows were the one section the
  // background pass could never fill.
  if (item.section === 'checkout') {
    if (item._checkoutSkipAI) {
      // No prompt was ever built for this row, so the tooltip has nothing to show.
      return { statusText: '', statusClass: 'muted', ciUrl: null, correspondence: null,
        autoArchive: false, lastCommentAt: null, log: '', discoveredPr: discovered, branch, failing: failingChecks };
    }
    hooks.onPhase?.(`gh pr list --head ${item._checkoutBranch}`);
    const raw = await gh(['pr', 'list', '--repo', item.repo, '--head', item._checkoutBranch!,
      '--state', 'all', '--json', 'number,title,url,state,headRefName,updatedAt', '--limit', '1'],
      { reason: `checkout PR: ${item.repo}#${item._checkoutBranch}`, signal });
    const found = (JSON.parse(raw) as any[])[0];
    if (!found) {
      item.aiStatus = 'no PR';
      return { statusText: 'no PR', statusClass: 'warning', ciUrl: null, correspondence: null,
        autoArchive: false, lastCommentAt: null, log: '', discoveredPr: discovered, branch, failing: failingChecks };
    }
    item.title = found.title;
    item.html_url = found.url;
    item.number = found.number;
    item.state = found.state?.toLowerCase();
    item.updated_at = found.updatedAt;
    item.days = daysSince(found.updatedAt);
    item._checkoutPRDiscovered = true;
    discovered = {
      title: found.title, html_url: found.url, number: found.number,
      state: found.state?.toLowerCase(), updated_at: found.updatedAt,
      days: daysSince(found.updatedAt),
    };
  }

  if (item.isIssue) {
    hooks.onPhase?.(`gh issue view ${item.number} --repo ${item.repo}`);
    item.details = await fetchIssueDetails(item.repo, item.number, signal);
  } else {
    hooks.onPhase?.('gh pr view + gh pr diff + gh api comments');
    const [summary, promptData] = await Promise.all([
      fetchPRSummary(item.repo, item.number, signal),
      fetchPRPromptData(item.repo, item.number, signal),
    ]);
    item.details = { ...summary, ...promptData, htmlUrl: item.html_url };
    const failing = ((summary.statusCheckRollup || []) as any[]).filter((c) => {
      const st = (c.conclusion || c.state || c.status || '').toUpperCase();
      return st === 'FAILURE' || st === 'ERROR' || st === 'TIMED_OUT';
    });
    branch = summary.headRefName || '';
    failingChecks = failing;
    hooks.onPrDetails?.({ branch: branch ?? '', failing });
    if (item.section === 'mentioned') {
      const mine = (xs: any[], pick: (x: any) => string | undefined) =>
        xs.some((x) => pick(x) === ghUsername);
      item.iResponded = mine((summary.comments || []) as any[], (c) => c.author?.login)
        || mine((summary.reviews || []) as any[], (r) => r.author?.login)
        || mine((promptData.reviewComments || []) as any[], (rc) => rc.user?.login);
    }
  }

  const d = item.details || {};
  const timestamps: string[] = [];
  for (const c of (d.comments || []) as any[]) if (c.createdAt) timestamps.push(c.createdAt);
  for (const r of (d.reviews || []) as any[]) if (r.submittedAt) timestamps.push(r.submittedAt);
  for (const rc of (d.reviewComments || []) as any[]) if (rc.created_at) timestamps.push(rc.created_at);
  const lastCommentAt = timestamps.length ? timestamps.sort().pop()! : null;

  let prompt = buildPromptForItem(item, ghUsername);
  item.builtPrompt = prompt;
  item.chatContext = buildContextForItem(item);
  if (CHAOS && Math.random() < 0.1) prompt = 'Respond with only: CHAOS REIGNS';
  const cacheKey = hashPrompt(prompt);

  const cachedLog = (timestamp: string): string =>
    `[AI response was cached to save tokens — ${timestamp}]\n\n=== CMD: claude -p --model haiku ===\n\n=== Prompt ===\n${prompt}\n`;

  const hit = readCacheEntry(cacheKey);
  if (hit) {
    hooks.onLog?.(cachedLog(hit.timestamp ?? ''));
    const { statusText, statusClass } = applyResponded(item, hit.statusText, hit.statusClass);
    item.aiStatus = statusText;
    return {
      statusText,
      statusClass,
      ciUrl: hit.ciUrl ?? null,
      correspondence: hit.correspondence ?? null,
      autoArchive: hit.autoArchive || false,
      lastCommentAt,
      log: cachedLog(hit.timestamp ?? ''),
      discoveredPr: discovered, branch, failing: failingChecks,
    };
  }

  hooks.onLog?.(`=== CMD: claude -p --model haiku ===\n\n=== Prompt ===\n${prompt}\n\n=== Claude Output ===\n`);
  hooks.onPhase?.('claude -p --model haiku');
  const raw = await runCmd('claude', ['-p', '--model', 'haiku'], {
    stdin: prompt, env: claudeEnv(), signal, timeout: claudeTimeout(),
  });
  const match = raw.match(/\{[\s\S]*\}/);
  const parsed = JSON.parse(match ? match[0] : raw);
  const entry = {
    statusText: parsed.statusText || 'Unknown',
    statusClass: parsed.statusClass || 'warning',
    ciUrl: parsed.ciUrl || null,
    correspondence: parsed.correspondence || null,
    autoArchive: parsed.autoArchive === true,
    timestamp: new Date().toISOString(),
  };
  writeCacheEntry(cacheKey, entry);
  const { statusText, statusClass } = applyResponded(item, entry.statusText, entry.statusClass);
  item.aiStatus = statusText;
  return {
    ...entry, statusText, statusClass, lastCommentAt,
    log: cachedLog(entry.timestamp),
    discoveredPr: discovered, branch, failing: failingChecks,
  };
}

/**
 * Everything the stream needs from the server, and every way it writes back.
 *
 * The callbacks are the whole of its access to disk: it never reads or writes a
 * file itself, so a test run's data directory is decided once, by the route.
 */
export interface AiStreamOptions {
  /** Never null: server.ts answers 400 on a missing snapshot before calling in. */
  allItems: DashItem[];
  ghUsername: string | null;
  ghVersion: string;
  claudeVersion: string;
  /** Called with the enqueue function on open, and with null on close. */
  onEnqueueReady: (enqueue: ((indices: number[]) => void) | null) => void;
  archivedUrls: ItemMap;
  onAutoUnarchive: (url: string) => void;
  clearAutoUnarchived: () => void;
  /**
   * Persist "the AI judged this trivial" AND redraw the list on THIS stream.
   *
   * The redraw is not optional. When this only persisted and drew nothing, the
   * row stayed visible on the experiment side while control hid it — the page
   * came out 377px taller and every Correspondence capture diffed by 10-13%.
   *
   * Takes the Patcher rather than returning frames: only the caller knows the
   * current archived/unimportant sets.
   */
  onMarkUnimportant: (patch: Patcher, url: string, title: string | null, lastCommentAt: string | null, updatedAt: string | null) => void;
  unimportantUrls: ItemMap;
  onResetUnimportant: (url: string) => void;
}

/**
 * The page's long-lived AI stream.
 *
 * `keepalive: true` is the whole reason this wrapper exists, and it is the one
 * trap in the SDK: stream() ENDS the response as soon as the onStart callback
 * returns, and this callback returns immediately — it only wires up the queue
 * and waits to be told which rows to run. Without the flag every page would get
 * a stream that closed before the first row finished.
 *
 * The SDK also writes and FLUSHES the SSE headers as it constructs the
 * generator, which this stream depends on. Node otherwise holds a response's
 * headers until the first body write, and this stream writes nothing until a
 * row is enqueued — which deadlocked the page against itself: the browser would
 * not enqueue until its stream fired 'open', and 'open' only fires once the
 * browser has the headers. Observed directly: readyState stuck at CONNECTING
 * for 145s, 32 rows queued, 0 of 32 branch cells filled, no error anywhere. The
 * AB suite never showed it because settleAi POSTs /api/ai-enqueue directly,
 * side-stepping that gate and giving the server something to send.
 */
export function handleAIStream(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  options: AiStreamOptions,
): void {
  // keepalive STAYS: the SDK ends the response the moment onStart returns, and
  // runAiStream returns immediately, so without it every AI stream closes before
  // the first row. onError is additive — it was the last stream in the codebase
  // without one, on the route every page opens on load.
  let patcher: Patcher | null = null;
  void ServerSentEventGenerator.stream(
    req,
    res,
    (patch) => { patcher = patch; return runAiStream(patch, req, options); },
    { keepalive: true, onError: sseOnError(() => patcher) },
  );
}

function runAiStream(
  patch: Patcher,
  req: http.IncomingMessage,
  {
    allItems, ghUsername, ghVersion, claudeVersion, onEnqueueReady, archivedUrls,
    onAutoUnarchive, clearAutoUnarchived, onMarkUnimportant, unimportantUrls,
    onResetUnimportant,
  }: AiStreamOptions,
): void {
  // This page's callback query — the snapshot id plus, under TWIN_SERVERS, the
  // run's data directory. Patched URLs (the per-row scan trigger) quote it back,
  // and the server is what renders them now, so it has to know.
  const streamQuery = new URL(req.url ?? '/', 'http://localhost').search.replace(/^\?/, '');

  let closed = false;
  // No readiness handshake. A row asks for its AI status the moment it scrolls
  // into view, which routinely beats this stream's own request; the server holds
  // those indices until onEnqueueReady fires (pendingEnqueues in server.ts).
  // A handshake on the page instead would only be a bet on event ordering.
  req.on('close', () => { closed = true; onEnqueueReady(null); cleanAiCache(); cleanChatPrompts(); });

  const home = homedir();
  const onSyscall = (entry: { ok: boolean; duration: number; cmd: string; pwd?: string | null; reason?: string | null }) => {
    if (closed) return;
    const dur = entry.duration < 1000 ? `${entry.duration}ms` : `${(entry.duration / 1000).toFixed(1)}s`;
    send('syscall', {
      ok: entry.ok, dur, cmd: entry.cmd,
      pwd: entry.pwd ? entry.pwd.replace(home, '~') : null,
      reason: entry.reason || null,
    });
  };

  // Badges were already rendered in the HTML; clear the list so they don't persist next reload
  if (clearAutoUnarchived) clearAutoUnarchived();

  // Claude's output arrives in chunks. Kept per row because a status patch
  // replaces the whole <td> — and the log div lives inside it, so a patch that
  // omitted the log would silently erase everything said so far.
  const logByIndex = new Map<number, string>();
  // Chat / IDE buttons, rendered once and re-sent with every status patch for
  // the same reason.
  const actionsByIndex = new Map<number, string>();

  /**
   * Emit a domain event as Datastar element patches. The mapping lives in
   * stream-patch.ts and the markup in row-render.ts, so ai-status.ts never grew
   * a template.
   */
  function send<E extends keyof AiStreamEvents>(event: E, data: AiStreamEvents[E]) {
    if (closed) return;
    if (event === 'ai-log') {
      const d = data as AiStreamEvents['ai-log'];
      logByIndex.set(d.index, (logByIndex.get(d.index) ?? '') + d.text);
    }
    const index = (data as { index?: number }).index;
    const ctx: RowContext = {
      query: streamQuery,
      item: index === undefined ? undefined : allItems?.[index],
      log: index === undefined ? '' : (logByIndex.get(index) ?? ''),
      actions: index === undefined ? '' : (actionsByIndex.get(index) ?? ''),
    };
    patchFor(patch, event, data, ctx);
  }

  const allPRs = allItems;
  const env = { ...process.env };
  delete env.CLAUDECODE;

  // Under twin-servers every gh/claude call is funnelled to one host proxy that
  // both A/B containers share, and an A/B visreg run drives several tabs at
  // once. A high per-stream fan-out there would pile far more distinct work on
  // the host than its concurrency cap can run, so each call waits longer in the
  // proxy queue.
  const TWIN = process.env.TWIN_SERVERS === 'true';
  const CONCURRENCY = TWIN ? 8 : 19;

  // Under twin-servers a claude call can sit in the host proxy's concurrency
  // queue before it even starts, so it needs a longer wall budget than the
  // local 60s default — and the per-item timeout must comfortably exceed it.
  const CLAUDE_TIMEOUT = TWIN ? 180000 : CMD_TIMEOUT;
  const RUN_ONE_TIMEOUT = TWIN ? 300000 : CMD_TIMEOUT * 3;

  function spawnClaude(prompt: string, signal: AbortSignal) {
    return runCmd('claude', ['-p', '--model', 'haiku'], { stdin: prompt, env, signal, timeout: CLAUDE_TIMEOUT });
  }

  // Kept for the TIMEOUT MESSAGE — "died while <phase>" is the one place the
  // command is worth naming — and mirrored to the server log. Deliberately not
  // streamed: which command is in flight is a server concern.
  const itemPhase: Record<number, string> = {};
  const setPhase = (index: number, phase: string) => {
    itemPhase[index] = phase;
    console.log(`[ai ${index}] ${phase}`);
  };
  const aborted = new Set<number>();

  function sendIfActive<E extends keyof AiStreamEvents>(index: number, event: E, data: AiStreamEvents[E]) {
    if (aborted.has(index)) return;
    send(event, data);
  }

  async function runOneInner(index: number, signal: AbortSignal) {
    // `index` comes from the browser (POST /api/ai-enqueue). An out-of-range one
    // means the page is quoting a snapshot this process no longer has — the same
    // class as the stale-sid bug. Throw: runOne's per-item handler turns it into
    // an ai-error on that row, which is a real answer rather than a TypeError
    // three lines later.
    const pr = allPRs[index];
    if (!pr) throw new Error(`No row at index ${index}. Reload the page.`);
    if (pr.fetchError) return;

    if (pr.section === 'checkout') {
      if (pr._checkoutSkipAI) return; // default branch, no PR possible
      // "Branch not found" is a NORMAL state: a local branch never pushed has no
      // remote head. Everything else must stay loud — returning null skips the
      // refinement below and leaves the chip comparing LOCAL refs, the wrong
      // answer with nothing saying so.
      //
      // Match the branch message, NOT the 404: a repo that was deleted or that
      // you lost access to answers `gh: Not Found (HTTP 404)`, and that one has
      // to be reported. Verified against the real gh — the two differ only in
      // that string.
      const remoteHeadSha = await gh(['api', `repos/${pr.repo}/branches/${pr._checkoutBranch}`, '--jq', '.commit.sha'],
        { reason: `remote HEAD: ${pr.repo}#${pr._checkoutBranch}`, signal })
        .then((s: string) => s.trim() || null, (err: Error) => { if (!/Branch not found/.test(err.message)) throw err; return null; });
      if (remoteHeadSha) {
        // No catch: `rev-parse HEAD` only fails if the checkout is gone or is not
        // a repo any more, and a Checkouts row pointing at a dead path is worth
        // saying out loud rather than quietly falling back to the local-ref chip.
        const localHead = (await runCmd('git', ['rev-parse', 'HEAD'], { cwd: pr._checkoutPath!, reason: 'local HEAD' })).trim();
        if (localHead === remoteHeadSha) {
          pr._checkoutDivergeStatus = 'synced';
        } else if (localHead) {
          pr._checkoutDivergeStatus = await checkDivergence(pr._checkoutPath!, localHead, remoteHeadSha) || 'unsynced';
        }
      }
      setPhase(index, `gh pr list --head ${pr._checkoutBranch}`);
      const raw = await gh(['pr', 'list', '--repo', pr.repo, '--head', pr._checkoutBranch!, '--state', 'all', '--json', 'number,title,url,state,headRefName,updatedAt', '--limit', '1'], { reason: `checkout PR: ${pr.repo}#${pr._checkoutBranch}`, signal });
      const prs = JSON.parse(raw);
      if (!prs.length) {
        sendIfActive(index, 'pr-details', { index, branch: pr._checkoutBranch ?? '', failing: [], divergeStatus: pr._checkoutDivergeStatus, dirty: pr._checkoutDirty, changedCount: pr._checkoutChangedFiles });
        sendIfActive(index, 'ai-done', { index, statusText: 'no PR', statusClass: 'warning' });
        return;
      }
      const found = prs[0];
      pr.title = found.title;
      pr.html_url = found.url;
      pr.number = found.number;
      pr.state = found.state?.toLowerCase();
      pr.updated_at = found.updatedAt;
      pr.days = daysSince(found.updatedAt);
      pr._checkoutPRDiscovered = true;
    }

    if (pr.isIssue) {
      setPhase(index, `gh issue view ${pr.number} --repo ${pr.repo}`);
      pr.details = await fetchIssueDetails(pr.repo, pr.number, signal);
    } else {
      setPhase(index, `gh pr view + gh pr diff + gh api comments`);
      const [summary, promptData] = await Promise.all([
        fetchPRSummary(pr.repo, pr.number, signal),
        fetchPRPromptData(pr.repo, pr.number, signal),
      ]);
      pr.details = { ...summary, ...promptData, htmlUrl: pr.html_url };
      const branch: string = summary.headRefName || '';
      const failing = ((summary.statusCheckRollup || []) as any[]).filter((c) => {
        const s = (c.conclusion || c.state || c.status || '').toUpperCase();
        return s === 'FAILURE' || s === 'ERROR' || s === 'TIMED_OUT';
      });
      const prDetailsData: PrDetailsEvent = { index, branch, failing };
      if (pr._checkoutPRDiscovered) {
        prDetailsData.prTitle = pr.title;
        prDetailsData.prUrl = pr.html_url;
        prDetailsData.prNumber = pr.number;
        prDetailsData.prState = pr.state;
        prDetailsData.prDays = pr.days;
      }
      if (pr.section === 'checkout') {
        prDetailsData.divergeStatus = pr._checkoutDivergeStatus;
        prDetailsData.dirty = pr._checkoutDirty;
        prDetailsData.changedCount = pr._checkoutChangedFiles;
      }
      sendIfActive(index, 'pr-details', prDetailsData);
      if (pr.section === 'mentioned') {
        const myComments = ((summary.comments || []) as any[]).some((c) => c.author?.login === ghUsername);
        const myReviews = ((summary.reviews || []) as any[]).some((r) => r.author?.login === ghUsername);
        const myReviewComments = ((promptData.reviewComments || []) as any[]).some((rc) => rc.user?.login === ghUsername);
        pr.iResponded = myComments || myReviews || myReviewComments;
      }
    }

    const timestamps: string[] = [];
    const d = pr.details || {};
    for (const c of (d.comments || []) as any[]) if (c.createdAt) timestamps.push(c.createdAt);
    for (const r of (d.reviews || []) as any[]) if (r.submittedAt) timestamps.push(r.submittedAt);
    for (const rc of (d.reviewComments || []) as any[]) if (rc.created_at) timestamps.push(rc.created_at);
    const lastCommentAt = timestamps.length ? timestamps.sort().pop()! : null;

    let prompt = buildPromptForItem(pr, ghUsername);
    pr.builtPrompt = prompt;
    pr.chatContext = buildContextForItem(pr);
    if (CHAOS && Math.random() < 0.1) {
      prompt = 'Respond with only: CHAOS REIGNS';
    }
    const cacheKey = hashPrompt(prompt);

    const cached = readCacheEntry(cacheKey);
    if (cached) {
      sendIfActive(index, 'ai-log', { index, text: `[AI response was cached to save tokens — ${cached.timestamp}]\n\n=== CMD: claude -p --model haiku ===\n\n=== Prompt ===\n${prompt}\n` });
      const { statusText, statusClass } = applyResponded(pr, cached.statusText, cached.statusClass);
      pr.aiStatus = statusText;
      const cachedAutoArchive = cached.autoArchive || false;
      if (cachedAutoArchive && !closed) onMarkUnimportant(patch, pr.html_url, pr.title, lastCommentAt, pr.updated_at);
      sendIfActive(index, 'ai-done', { index, statusText, statusClass, correspondence: cached.correspondence || null });
      return;
    }

    sendIfActive(index, 'ai-log', { index, text: `=== CMD: claude -p --model haiku ===\n\n=== Prompt ===\n${prompt}\n\n=== Claude Output ===\n` });

    setPhase(index, 'claude -p --model haiku');
    const raw = await spawnClaude(prompt, signal);
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    const status = JSON.parse(jsonMatch ? jsonMatch[0] : raw);
    const rawStatusText = status.statusText || 'Unknown';
    const rawStatusClass = status.statusClass || 'warning';
    const rawCiUrl = status.ciUrl || null;
    const rawCorrespondence = status.correspondence || null;
    const rawAutoArchive = status.autoArchive === true;
    writeCacheEntry(cacheKey, {
      statusText: rawStatusText,
      statusClass: rawStatusClass,
      ciUrl: rawCiUrl,
      correspondence: rawCorrespondence,
      autoArchive: rawAutoArchive,
      timestamp: new Date().toISOString(),
    });
    const { statusText, statusClass } = applyResponded(pr, rawStatusText, rawStatusClass);
    pr.aiStatus = statusText;
    if (rawAutoArchive && !closed) onMarkUnimportant(patch, pr.html_url, pr.title, lastCommentAt, pr.updated_at);
    sendIfActive(index, 'ai-done', { index, statusText, statusClass, correspondence: rawCorrespondence });
  }

  async function runOne(index: number) {
    const pr = allPRs[index];
    if (!pr) throw new Error(`No row at index ${index}. Reload the page.`);
    const ac = new AbortController();
    let timer: NodeJS.Timeout;
    const inner = runOneInner(index, ac.signal);
    // eslint-disable-next-line no-restricted-syntax -- top-level error handler: catches runCmd/timeout failures and sends ai-error SSE to FE
    try {
      await Promise.race([
        inner,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            ac.abort();
            reject(new Error(`Timeout after ${RUN_ONE_TIMEOUT / 1000}s while ${itemPhase[index] || 'unknown phase'}`));
          }, RUN_ONE_TIMEOUT);
        }),
      ]);
    } catch (e: any) {
      aborted.add(index); // prevent zombie runOneInner from sending events
      const phase = itemPhase[index] || 'unknown phase';
      if (e.name === 'AbortError' || ac.signal.aborted) e = new Error(`Timeout after ${RUN_ONE_TIMEOUT / 1000}s while ${phase}`);
      console.error(`[${index}] ${pr.repo}#${pr.number} failed:`, e);
      // Clears this row's loading markers. The MESSAGE is not carried here —
      // the ai-error immediately below owns it, and that is what renders the
      // failed cell and the streamError signal.
      if (!pr.isIssue) send('pr-details', { index, branch: '', failing: [] });
      const errMsg = e.message.startsWith('Timeout') ? e.message : (e.stack || e.message);
      send('ai-error', { index, error: `${errMsg}\n\n[gh ${ghVersion}, claude ${claudeVersion}]` });
    } finally {
      clearTimeout(timer!);
    }
  }

  // Tell the prefetch sweep to stand down while this stream has work: the two
  // together would otherwise put 16 concurrent claude calls through one proxy.
  let demandHeld = false;
  const holdDemand = () => { if (!demandHeld) { demandHeld = true; beginLiveAi(); } };
  const releaseDemand = () => { if (demandHeld) { demandHeld = false; endLiveAi(); } };

  const queued = new Set<number>();
  const waiting: number[] = [];
  const running = new Set<Promise<void>>();

  function drain() {
    while (waiting.length > 0 && running.size < CONCURRENCY && !closed) {
      const idx = waiting.shift()!;
      holdDemand();
      const p = runOne(idx)
        .catch((e: Error) => send('ai-error', { index: idx, error: e.stack || e.message }))
        .finally(() => {
          running.delete(p);
          if (waiting.length === 0 && running.size === 0) releaseDemand();
          drain();
        });
      running.add(p);
    }
  }

  onEnqueueReady((indices: number[]) => runWithCmdLog(onSyscall, () => {
    for (const idx of indices) {
      if (queued.has(idx) || idx < 0 || idx >= allPRs.length) continue;
      queued.add(idx);
      waiting.push(idx);
    }
    drain();
  }));

  // Fire-and-forget: check archived and unimportant items for new comments
  if (archivedUrls && onAutoUnarchive && Object.keys(archivedUrls).length) {
    runWithCmdLog(onSyscall, () => checkNewComments(archivedUrls, send, 'auto-unarchive', onAutoUnarchive, () => closed));
  }
  if (unimportantUrls && onResetUnimportant && Object.keys(unimportantUrls).length) {
    runWithCmdLog(onSyscall, () => checkNewComments(unimportantUrls, send, 'reset-unimportant', onResetUnimportant, () => closed));
  }
}

async function checkNewComments(
  urlMap: ItemMap,
  send: (event: 'auto-unarchive' | 'reset-unimportant', data: { url: string }) => void,
  eventName: 'auto-unarchive' | 'reset-unimportant',
  onMatch: (url: string) => void,
  isClosed: () => boolean,
) {
  for (const [url, entry] of Object.entries(urlMap)) {
    if (isClosed()) break;

    const match = url.match(/github\.com\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)/);
    if (!match) continue;
    const [, repo, type, numStr] = match;
    if (!repo || !type || !numStr) continue;
    const number = parseInt(numStr);

    let comments: Awaited<ReturnType<typeof fetchRecentComments>>;
    // eslint-disable-next-line no-restricted-syntax -- skip items where comment fetch fails (deleted repo, permissions, etc)
    try {
      comments = await fetchRecentComments(repo, number, { isPR: type === 'pull' });
    } catch {
      continue;
    }
    if (entry.lastCommentAt) comments = comments.filter((c) => c.createdAt > entry.lastCommentAt!);
    if (!comments.length) continue;

    if (!isClosed()) {
      onMatch(url);
      send(eventName, { url });
    }
  }
}
