import { runCmd, runIn, gh, daysSince, CMD_TIMEOUT } from '../lib/helpers.ts';
import { readCacheEntry, writeCacheEntry, hashPrompt } from './ai-cache.ts';
import { fetchIssueDetails, fetchPRSummary, fetchPRPromptData, fetchRecentComments } from './github-api.ts';
import { checkDivergence } from './repo-scan.ts';
import type { AiVerdict, DashItem, DivergeStatus, FailingCheck, ItemMap, Section } from '../../shared/types.ts';

/**
 * The GitHub payload for one row.
 *
 * Only the fields read back are named. The rest is a deep GraphQL response
 * that nothing here mirrors, so it rides along as `any` — same call that
 * github-api.ts makes for its node shapes.
 */
interface Details {
  headRefName?: string;
  headRefOid?: string;
  htmlUrl?: string;
  [key: string]: any;
}

// One line of the chronological digest the prompt shows claude.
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

function buildTimeline(d: Details): string[] {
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

export function buildContextForPR(pr: DashItem, d: Details): string {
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

export function buildPromptForPR(pr: DashItem, d: Details, ghUsername: string): string {
  const context = buildContextForPR(pr, d);

  const correspondenceRules = `
- correspondence: Your primary focus. Return a "correspondence" array of ALL relevant conversation starting from the first time ${ghUsername} appears, in chronological order. Very important to extract ALL citations so outside readers understand what happened without opening the PR.
- statusText: if there was a response, or conversation is just hanging waiting somebody. What is the current state of the discussion involving ${ghUsername}?
- Consider emoji reactions as implicit response (e.g. thumbs-up on a comment means acknowledgment). Mention reactions in statusText.
- Consider appropriate code change as implicit response. Mention in statusText
- good: discussion resolved, my points addressed, or PR state makes it moot
- warning: discussion ongoing, may need my input
- bad: ${ghUsername} was asked something and haven't responded, or my comment was ignored
- autoArchive: set to true if ${ghUsername}'s involvement is trivial and not worth tracking. Examples: only approved with "LGTM", only left emoji reactions, only short acknowledgments like "thanks" or "looks good". If there is any meaningful conversation, code review feedback, or unresolved questions involving ${ghUsername}, set to false.`;

  const standardRules = `
- statusText should contain the most important details about the PR: ongoing discussions, unfixed issues, pending tasks, or if it's time to ping reviewers. Pick details that are most important for me.
- ALWAYS prefix usernames with @ in statusText (e.g. @alice, @bob). Never write bare usernames.
- Check approval requirements: reviewDecision "APPROVED" means all branch protection requirements are met. "REVIEW_REQUIRED" means approvals are still needed — mention pending reviewers by name.
- good: Approved + CI green/no CI = ready to merge
- warning: Awaiting review with CI passing/no CI, or approved with CI failures, or CI still running. Some questions or concerns are left unanswered. Mention who still needs to review.
- bad: CI failures without approval, or stale 50+ days
- For review-requested PRs: focus on what the reviewer needs to know`;

  const isCorrespondence = pr.section === 'mentioned' || pr.section === 'commented-pr';
  const returnShape = isCorrespondence
    ? '{"statusText":"<description>","statusClass":"<good|warning|bad>","autoArchive":<true|false>,"correspondence":[{"author":"<username>","text":"<comment summary>","url":"<comment URL>"}]}'
    : '{"statusText":"<10-20 word description>","statusClass":"<good|warning|bad>","ciUrl":"<failing CI URL or null>"}';

  return `You are a JSON API. Analyze this GitHub PR and return ONLY a single JSON object (no markdown fences, no explanation).

${context}

Return: ${returnShape}

Rules:${isCorrespondence ? correspondenceRules : standardRules}`;
}

export function buildContextForIssue(issue: DashItem, d: Details): string {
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

export function buildPromptForIssue(issue: DashItem, d: Details, ghUsername: string): string {
  const context = buildContextForIssue(issue, d);

  const isCorrespondence = issue.section === 'mentioned-issue' || issue.section === 'commented-issue';

  const standardRules = `
- ALWAYS start statusText with "Waiting on @username:" or "Action needed by @username:" identifying who must act next based on the comment thread
- If no comments exist, use the assignee(s). If no assignee, use the issue author.
- bad: I (${ghUsername}) need to take action and haven't yet
- warning: Issue is active, may need my attention soon, or I should check in
- good: No action needed from me right now (waiting on others, stale/low-priority, or I already responded)
- Be specific about what action is needed if any`;

  const correspondenceRules = `
- correspondence: Your primary focus. Return a "correspondence" array of ALL relevant conversation starting from the first time ${ghUsername} appears, in chronological order. Very important to extract ALL citations so outside readers understand what happened without opening the issue.
- statusText: if there was a response, or conversation is just hanging waiting somebody. What is the current state of the discussion involving ${ghUsername}?
- Consider emoji reactions as implicit response (e.g. thumbs-up on a comment means acknowledgment). Mention reactions in statusText.
- If no response yet but issue is closed, note that it's resolved
- good: discussion resolved, my points addressed, or issue closed
- warning: discussion ongoing, may need my input
- bad: ${ghUsername} was asked something and haven't responded, or my comment was ignored
- autoArchive: set to true if ${ghUsername}'s involvement is trivial and not worth tracking. Examples: only left emoji reactions, only short acknowledgments like "thanks" or "looks good". If there is any meaningful conversation or unresolved questions involving ${ghUsername}, set to false.`;

  const returnShape = isCorrespondence
    ? '{"statusText":"<description>","statusClass":"<good|warning|bad>","autoArchive":<true|false>,"correspondence":[{"author":"<username>","text":"<comment summary>","url":"<comment URL>"}]}'
    : '{"statusText":"<10-20 word description>","statusClass":"<good|warning|bad>"}';

  return `You are a JSON API. Analyze this GitHub issue and return ONLY a single JSON object (no markdown fences, no explanation).

My GitHub username is: ${ghUsername}

${context}

Return: ${returnShape}

Rules:${isCorrespondence ? correspondenceRules : standardRules}`;
}

function buildPrompt(item: DashItem, d: Details, ghUsername: string): string {
  return item.isIssue ? buildPromptForIssue(item, d, ghUsername) : buildPromptForPR(item, d, ghUsername);
}

function buildContext(item: DashItem, d: Details): string {
  return item.isIssue ? buildContextForIssue(item, d) : buildContextForPR(item, d);
}

// Under twin-servers a claude call can sit in the host proxy's queue before it
// even starts, so it needs a longer wall budget than local.
const CLAUDE_TIMEOUT = process.env.TWIN_SERVERS === 'true' ? 180_000 : CMD_TIMEOUT;

/**
 * CLAUDECODE would make the child think it is running inside Claude Code. And
 * a child that decides to self-update REPLACES THE BINARY under every sibling
 * still starting: with eight in flight, the losers die with `spawn claude
 * EACCES` — observed three times in one sweep, and the host proxy then cached
 * those failures for good. Updating is the user's business, not a sweep's.
 */
function claudeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, DISABLE_AUTOUPDATER: '1' };
  delete env.CLAUDECODE;
  return env;
}

/**
 * A checkout's ahead/behind against the head GitHub actually has for the
 * branch, refining the local tracking-ref view the clone index started with.
 *
 * "Branch not found" is a NORMAL state — a local branch never pushed has no
 * remote head — and keeps the local view. Everything else stays loud: a repo
 * that was deleted or that you lost access to answers `gh: Not Found (HTTP
 * 404)`, and that one has to be reported. The two differ only in that string.
 */
async function checkoutDivergence(item: DashItem): Promise<DivergeStatus | null> {
  const remoteHead = await gh(['api', `repos/${item.repo}/branches/${item._checkoutBranch}`, '--jq', '.commit.sha'],
    { reason: `remote HEAD: ${item.repo}#${item._checkoutBranch}` })
    .then((s) => s.trim() || null, (err: Error) => { if (!/Branch not found/.test(err.message)) throw err; return null; });
  if (!remoteHead) return item._checkoutDivergeStatus ?? null;
  const localHead = (await runIn(item._checkoutPath!, 'git', ['rev-parse', 'HEAD'], { reason: 'local HEAD' })).trim();
  if (localHead === remoteHead) return 'synced';
  return (await checkDivergence(item._checkoutPath!, localHead, remoteHead)) || 'unsynced';
}

/** Find the PR a checkout's branch belongs to and write it onto the row. */
async function discoverPr(item: DashItem): Promise<boolean> {
  const raw = await gh(['pr', 'list', '--repo', item.repo, '--head', item._checkoutBranch!,
    '--state', 'all', '--json', 'number,title,url,state,headRefName,updatedAt', '--limit', '1'],
    { reason: `checkout PR: ${item.repo}#${item._checkoutBranch}` });
  const found = (JSON.parse(raw) as any[])[0];
  if (!found) return false;
  Object.assign(item, {
    title: found.title, html_url: found.url, number: found.number, state: found.state?.toLowerCase(),
    updated_at: found.updatedAt, days: daysSince(found.updatedAt), _checkoutPRDiscovered: true,
  });
  return true;
}

/**
 * Judge one row: fetch its GitHub details, build the prompt, ask claude — or
 * the cache, which is keyed on the prompt so an unchanged item costs nothing —
 * and return the verdict. The ONE pipeline: the background sweep and a live
 * row request both come here.
 */
export async function judgeItem(item: DashItem, ghUsername: string): Promise<AiVerdict> {
  const at = Date.now();
  let divergeStatus: DivergeStatus | null | undefined;
  if (item.section === 'checkout') {
    divergeStatus = await checkoutDivergence(item);
    if (!await discoverPr(item)) {
      return {
        statusText: 'no PR', statusClass: 'warning', correspondence: null, autoArchive: false, lastCommentAt: null,
        log: '', branch: item._checkoutBranch ?? '', headRefOid: null, failing: [], divergeStatus, chatContext: '',
        updatedAt: item.updated_at, days: item.days, at,
      };
    }
  }

  let details: Details;
  let branch = '';
  let headRefOid: string | null = null;
  let failing: FailingCheck[] = [];
  let iResponded = false;
  if (item.isIssue) {
    details = await fetchIssueDetails(item.repo, item.number);
  } else {
    const [summary, promptData] = await Promise.all([
      fetchPRSummary(item.repo, item.number),
      fetchPRPromptData(item.repo, item.number),
    ]);
    details = { ...summary, ...promptData, htmlUrl: item.html_url };
    branch = summary.headRefName || '';
    headRefOid = summary.headRefOid || null;
    failing = ((summary.statusCheckRollup || []) as any[]).filter((c) => {
      const st = (c.conclusion || c.state || c.status || '').toUpperCase();
      return st === 'FAILURE' || st === 'ERROR' || st === 'TIMED_OUT';
    });
    if (item.section === 'mentioned') {
      const mine = (xs: any[], pick: (x: any) => string | undefined) => xs.some((x) => pick(x) === ghUsername);
      iResponded = mine(summary.comments || [], (c) => c.author?.login)
        || mine(summary.reviews || [], (r) => r.author?.login)
        || mine(promptData.reviewComments || [], (rc) => rc.user?.login);
    }
  }

  const timestamps: string[] = [
    ...((details.comments || []) as any[]).map((c) => c.createdAt),
    ...((details.reviews || []) as any[]).map((r) => r.submittedAt),
    ...((details.reviewComments || []) as any[]).map((rc) => rc.created_at),
  ].filter(Boolean);
  const lastCommentAt = timestamps.length ? timestamps.sort().pop()! : null;

  const prompt = buildPrompt(item, details, ghUsername);
  const cacheKey = hashPrompt(prompt);
  let entry = readCacheEntry(cacheKey);
  if (!entry) {
    const raw = await runCmd('claude', ['-p', '--model', 'haiku'], { stdin: prompt, env: claudeEnv(), timeout: CLAUDE_TIMEOUT });
    const match = raw.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : raw);
    entry = {
      statusText: parsed.statusText || 'Unknown',
      statusClass: parsed.statusClass || 'warning',
      ciUrl: parsed.ciUrl || null,
      correspondence: parsed.correspondence || null,
      autoArchive: parsed.autoArchive === true,
      timestamp: new Date().toISOString(),
    };
    writeCacheEntry(cacheKey, entry);
  }

  // `RESPONDED.` wins over whatever claude said, once I have replied.
  const responded = iResponded && !entry.statusText.startsWith('RESPONDED.');
  return {
    statusText: responded ? 'RESPONDED. ' + entry.statusText : entry.statusText,
    statusClass: responded ? 'good' : entry.statusClass,
    correspondence: entry.correspondence ?? null,
    autoArchive: entry.autoArchive || false,
    lastCommentAt,
    // Always the cached form: by the time a page shows this row the answer IS
    // cached, and that is the form the old dashboard's tooltip shows too.
    log: `[AI response was cached to save tokens — ${entry.timestamp}]\n\n=== CMD: claude -p --model haiku ===\n\n=== Prompt ===\n${prompt}\n`,
    branch, headRefOid, failing, divergeStatus,
    chatContext: buildContext(item, details),
    updatedAt: item.updated_at, days: item.days, at,
  };
}

/** The urls in `urlMap` that gained a comment since the AI last saw one. */
export async function urlsWithNewComments(urlMap: ItemMap): Promise<string[]> {
  const hits: string[] = [];
  for (const [url, entry] of Object.entries(urlMap)) {
    const match = url.match(/github\.com\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)/);
    if (!match) continue;
    const [, repo, type, number] = match;
    let comments: Awaited<ReturnType<typeof fetchRecentComments>>;
    // eslint-disable-next-line no-restricted-syntax -- skip items where comment fetch fails (deleted repo, permissions, etc)
    try {
      comments = await fetchRecentComments(repo!, parseInt(number!), { isPR: type === 'pull' });
    } catch {
      continue;
    }
    if (entry.lastCommentAt) comments = comments.filter((c) => c.createdAt > entry.lastCommentAt!);
    if (comments.length) hits.push(url);
  }
  return hits;
}
