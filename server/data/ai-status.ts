import { runIn, gh, daysSince, coalesce } from '../lib/helpers.ts';
import { askJson, askWithin, overLimit } from './claude.ts';
import { limits, type StatusPrompt } from './limits.ts';
import { readCacheEntry, writeCacheEntry, hashPrompt, type CacheEntry } from './ai-cache.ts';
import { fetchIssueDetails, fetchPRSummary, fetchPRPromptData } from './github-api.ts';
import { checkDivergence } from './repo-scan.ts';
import { guarded, prompts } from './prompts.ts';
import { FAILED, happeningsOf, namesMe, standing, type DatedDetails, type Me } from './happenings.ts';
import { models } from './models.ts';
import { rememberSent, sentSubject } from './sent-prompts.ts';
import { rowKey, type AiVerdict, type CiState, type CommentStamp, type DashItem, type DivergeStatus, type FailingCheck, type PromptId, type Section } from '../../shared/types.ts';

/**
 * The GitHub payload for one row: a deep GraphQL response that nothing here
 * mirrors, so it rides along as `any` — same call that github-api.ts makes for
 * its node shapes.
 */
type Details = Record<string, any>;

// One line of the chronological digest the prompt shows claude.
interface TimelineEntry {
  timestamp: string | null;
  author?: string;
  type: string;
  body: string;
  /** The rest only a review comment has: its id, the comment it replies to, and where in the diff it sits. */
  id?: number;
  replyTo?: number | null;
  path?: string;
  line?: number;
  diffHunk?: string;
  url?: string | null;
  reactions?: string;
}

/** A comment's reactions as the prompt shows them. They are keyed by the number its url ends in (`#issuecomment-12345`). */
function reactionsOf(d: Details, comment: any): string {
  return (comment.url && d.commentReactions?.get(parseInt(comment.url.split('-').pop()))) || '';
}

function buildTimeline(d: Details): string[] {
  const entries: TimelineEntry[] = [
    ...(d.comments || []).map((c: any) => ({
      timestamp: c.createdAt, author: c.author?.login, type: 'comment', body: c.body || '', url: c.url, reactions: reactionsOf(d, c),
    })),
    ...(d.reviews || []).map((r: any) => ({
      timestamp: r.submittedAt, author: r.author?.login, type: `review:${r.state}`, body: r.body || '',
    })),
    ...(d.commits || []).map((c: any) => ({
      timestamp: c.date, author: c.author, type: 'commit', body: `${c.sha} ${c.message}`,
    })),
    ...(d.reviewComments || []).map((rc: any) => ({
      timestamp: rc.created_at, author: rc.user?.login, type: rc.isOutdated ? 'review-comment:outdated' : 'review-comment',
      id: rc.id, replyTo: rc.in_reply_to_id, path: rc.path, line: rc.line, diffHunk: rc.diffHunk, body: rc.body || '', url: rc.url,
    })),
  ];
  entries.sort((a, b) => new Date(a.timestamp || 0).getTime() - new Date(b.timestamp || 0).getTime());

  return entries.filter((e) => e.body.trim()).map((e) => {
    const when = e.timestamp ? new Date(e.timestamp).toISOString().replace('T', ' ').slice(0, 16) : '?';
    const id = e.id ? ` [id:${e.id}]` : '';
    const replyTo = e.replyTo ? ` [reply-to:${e.replyTo}]` : '';
    const path = e.path ? ` [${e.path}${e.line ? `:${e.line}` : ''}]` : '';
    const url = e.url ? ` (comment url:${e.url})` : '';
    const reactions = e.reactions ? ` reactions:${e.reactions}` : '';
    const diffContext = e.diffHunk ? `\n    \`\`\` diff ${e.path}:${e.line}\n    ${e.diffHunk.split('\n').slice(-5).join('\n    ')}\n    \`\`\`` : '';
    return `[${when}] @${e.author} [${e.type}]${id}${replyTo}${path}${url}${reactions}${diffContext}\n  ${e.body.slice(0, 300).replace(/\n/g, '\n  ')}`;
  });
}

/** How the prompt names the list a row came from; what I opened is mine in every list. */
const SECTION_TYPE: Partial<Record<Section, string>> = {
  mine: 'My PR', review: 'Review requested from me', mentioned: 'Mentioned in this PR', 'commented-pr': 'I commented on this PR',
  'assigned-issue': 'Assigned to me', 'mentioned-issue': 'Mentioned in this issue', 'created-issue': 'Created by me', 'commented-issue': 'I commented on this issue',
};

const labelsOf = (d: Details): string => (d.labels || []).map((l: any) => l.name).join(', ') || 'none';

/**
 * GitHub's own word on whether the merge button works right now, spelled out:
 * the bare word is easy to pass over, and "Mergeable: MERGEABLE" two lines up
 * only means there is no conflict — a judge read that as "ready to merge".
 */
const MERGE_STATES: Record<string, string> = {
  CLEAN: 'CLEAN — GitHub allows merging it right now',
  HAS_HOOKS: 'HAS_HOOKS — GitHub allows merging it right now',
  UNSTABLE: 'UNSTABLE — it can be merged, but a check that is not required is failing or still running',
  BLOCKED: 'BLOCKED — GitHub will NOT merge it now: a required review or a required check is missing. It cannot be merged until that is there',
  BEHIND: 'BEHIND — GitHub will NOT merge it now: the branch must first be updated with its base branch',
  DIRTY: 'DIRTY — GitHub will NOT merge it now: it conflicts with its base branch',
  DRAFT: 'DRAFT — GitHub will NOT merge it now: it is a draft',
};
const mergeState = (status: string | undefined): string => MERGE_STATES[status ?? ''] ?? 'UNKNOWN — GitHub has not said whether it can be merged';

/** Who the judges answer to: my GitHub login and every team I am in, as `org/slug`. */

/**
 * My teams in the pull request's organisation, said outright. GitHub asks a
 * TEAM for a review and CODEOWNERS names a team as an owner; a judge that does
 * not know I am in it offers "ask the team to review" — asking me to ask myself.
 */
/** My teams in the pull request's organisation, as GitHub slugs (`org/slug`). */
function teamsIn(pr: DashItem, me: Me): string[] {
  const org = `${pr.repo.split('/')[0]!.toLowerCase()}/`;
  return me.teams.filter((team) => team.toLowerCase().startsWith(org));
}

/** A team paraphrased ("performance team member") is a team the user has to guess: the slug is what they search for. */
const VERBATIM = '\n- Write every team exactly as its slug is given here, with the @ and the organisation (e.g. @<org>/<team>); never paraphrase it ("the performance team", "a performance team member").';

function myTeams(pr: DashItem, d: Details, me: Me): string {
  const teams = teamsIn(pr, me);
  if (!teams.length) return `Me: @${me.login}. I am in no team of this organisation.`;
  const listed = teams.map((team) => `@${team}`).join(', ');
  // GitHub never counts an author's approval of their own PR: on mine, a team
  // of mine needs ANOTHER member, and "self-review via the team" is wrong advice.
  if ((d.author?.login || pr.author) === me.login) {
    return `Me: @${me.login}, the author of this PR. I am a member of these teams: ${listed}.\n- GitHub never counts an author's approval of their own PR, so a review required from one of these teams must come from ANOTHER member: say "needs a review from another member of @<org>/<team>", naming the team the data shows; when the data names none, every team above that could own it.\n- Never suggest that I review or approve my own PR.${VERBATIM}`;
  }
  return `Me: @${me.login}. I am a member of these teams: ${listed}, so a review asked of one of them is one I can give.\n- Name it by the team, as "@<org>/<team> review needed", not as "your review".${VERBATIM}`;
}

/**
 * The review requests the judge is shown. A team is named by its slug
 * (`@acme/performance`), the way my team list names it — by its bare name
 * the judge could not tell the team was mine. On somebody else's PR a team I am
 * not in is theirs to chase, not mine, so it is left out. And when a team of
 * mine is asked, a request to me by name is that same review: the team is
 * what is shown.
 */
function pendingReviews(pr: DashItem, d: Details, me: Me): { shown: string[]; asked: string[]; myTeams: string[] } {
  const mine = new Set(teamsIn(pr, me).map((team) => team.toLowerCase()));
  const byMe = (d.author?.login || pr.author) === me.login;
  const requests: { team: boolean; name: string }[] = (d.reviewRequests || []).map((r: any) => (r.__typename === 'Team'
    ? { team: true, name: r.slug || r.name || 'unknown' }
    : { team: false, name: r.login || r.name || 'unknown' }));
  const myTeams = requests.filter((r) => r.team && mine.has(r.name.toLowerCase())).map((r) => r.name);
  const shown = requests.filter((r) => (r.team
    ? byMe || mine.has(r.name.toLowerCase())
    : !(r.name === me.login && myTeams.length))).map((r) => `@${r.name}${r.team && mine.has(r.name.toLowerCase()) ? ' (my team)' : ''}`);
  return { shown, asked: requests.filter((r) => !r.team).map((r) => r.name), myTeams };
}

function buildContextForPR(pr: DashItem, d: Details, me: Me): string {
  const timeline = buildTimeline(d);
  const checks: string[] = (d.statusCheckRollup || []).map((c: any) =>
    `  ${c.state || c.conclusion || c.status || ''} ${c.name || c.context || ''} ${c.detailsUrl || c.targetUrl || ''}`);
  const pendingReviewers = pendingReviews(pr, d, me);

  // The review that counts per reviewer is their latest — except that a later
  // COMMENTED does not take back an APPROVED.
  const reviewState = new Map<string, string>();
  const reviewedAt = new Map<string, string>();
  for (const r of d.reviews || []) {
    const login = r.author?.login;
    if (login && !(r.state === 'COMMENTED' && reviewState.get(login) === 'APPROVED')) {
      reviewState.set(login, r.state);
      reviewedAt.set(login, r.commit?.oid ?? '');
    }
  }
  // An approval of an older commit whose reviewer is asked again — by name, or
  // through a team of mine still waiting (a code-owned file changed) — no
  // longer counts. Said as such, or the judge reports "Approved by @me".
  const asked = new Set(pendingReviewers.asked);
  const stale = (login: string): boolean => reviewState.get(login) === 'APPROVED' && !!d.headRefOid
    && !!reviewedAt.get(login) && reviewedAt.get(login) !== d.headRefOid
    && (asked.has(login) || (login === me.login && pendingReviewers.myTeams.length > 0));

  // Reviewers whose every comment sits in an outdated thread, and who have not approved.
  const reviewComments: any[] = d.reviewComments || [];
  // Its author answers there and reviews nothing: 9 of 16 judgements asked them for a review (2026-12-25).
  const commenters = new Set<string>(reviewComments.map((rc) => rc.user?.login).filter((login) => login && login !== (d.author?.login || pr.author)));
  const withLiveComment = new Set<string>(reviewComments.filter((rc) => !rc.isOutdated).map((rc) => rc.user?.login));
  const needReReview = [...commenters].filter((login) => !withLiveComment.has(login) && reviewState.get(login) !== 'APPROVED');

  return [
    `Title: ${pr.title}`,
    `Repo: ${pr.repo}`,
    `Author: @${d.author?.login || pr.author || 'unknown'}`,
    myTeams(pr, d, me),
    `Type: ${pr.answered ? SECTION_TYPE.mine : SECTION_TYPE[pr.section] || 'Unknown'}`,
    pr.state ? `PR State: ${pr.state}` : null,
    `Draft: ${d.isDraft || false}`,
    `Review decision: ${d.reviewDecision || 'NONE'} (reflects branch protection rules — REVIEW_REQUIRED means approval requirements are NOT yet met)`,
    `Pending review requests (write each exactly as given, e.g. "@org/team review needed"): ${pendingReviewers.shown.join(', ') || 'none'}`,
    `Latest reviews: ${[...reviewState].map(([login, state]) => stale(login)
      ? `${login}: approved an older commit; that approval no longer counts and is not worth mentioning`
      : `${login}: ${state}`).join(', ') || 'none'}`,
    needReReview.length ? `IMPORTANT! Need to re-request review from: ${needReReview.map((login) => '@' + login).join(', ')} (all their comments are in outdated threads)` : null,
    `Mergeable: ${d.mergeable || 'UNKNOWN'}`,
    `Merge state: ${mergeState(d.mergeStateStatus)}`,
    `Labels: ${labelsOf(d)}`,
    `Days since last update: ${pr.days}`,
    `\n# CI Checks:\n${checks.join('\n') || '  (none)'}`,
    `\n# Timeline (all comments/reviews, chronological):\n${timeline.join('\n') || '  (none)'}`,
    `\nPR Body:\n${(d.body || '(empty)').slice(0, 1000)}`,
    `\nDiff:\n${d.diff || '(unavailable)'}`,
  ].filter(Boolean).join('\n');
}

function buildContextForIssue(issue: DashItem, d: Details): string {
  const comments: string[] = (d.comments || []).map((c: any) => {
    const url = c.url ? ` (comment url:${c.url})` : '';
    const reactions = reactionsOf(d, c);
    return `@${c.author?.login}${url}${reactions && ` reactions:${reactions}`}:\n  ${(c.body || '').slice(0, 300).replace(/\n/g, '\n  ')}`;
  });

  return [
    `Title: ${issue.title}`,
    `Repo: ${issue.repo}`,
    `Type: ${issue.answered ? SECTION_TYPE['created-issue'] : SECTION_TYPE[issue.section] || 'Unknown'}`,
    `Labels: ${labelsOf(d)}`,
    `Assignees: ${(d.assignees || []).map((a: any) => a.login).join(', ') || 'none'}`,
    `Days since last update: ${issue.days}`,
    `\nComments (excluding bots):\n${comments.join('\n') || '  (none)'}`,
    `\nIssue Body:\n${(d.body || '(empty)').slice(0, 1000)}`,
  ].join('\n');
}

function buildContext(item: DashItem, d: Details, me: Me): string {
  return item.isIssue ? buildContextForIssue(item, d) : buildContextForPR(item, d, me);
}

const CORRESPONDENCE_SECTIONS: Section[] = ['mentioned', 'commented-pr', 'mentioned-issue', 'commented-issue'];

/**
 * Which editable prompt judges this row. The frame around it — the data shown
 * and the "Return:" shape — is fixed in buildPrompt below.
 */
export function promptIdFor(item: DashItem): 'prStatus' | 'prCorrespondence' | 'issueStatus' | 'issueCorrespondence' {
  const correspondence = CORRESPONDENCE_SECTIONS.includes(item.section);
  if (item.isIssue) return correspondence ? 'issueCorrespondence' : 'issueStatus';
  return correspondence ? 'prCorrespondence' : 'prStatus';
}

type StatusAnswer = Pick<CacheEntry, 'statusText' | 'statusClass' | 'correspondence' | 'autoArchive'>;

/**
 * The answer's shape, which the claude CLI holds the model to. The user's rules
 * can say anything, a third color too: the status is still green ("no action
 * needed from me now") or red ("it needs my action").
 */
function answerSchema(id: PromptId): object {
  const correspondence = id === 'prCorrespondence' || id === 'issueCorrespondence';
  return {
    type: 'object',
    required: ['statusText', 'statusClass', ...(correspondence ? ['autoArchive', 'correspondence'] : [])],
    properties: {
      statusText: { type: 'string' },
      statusClass: { type: 'string', enum: ['good', 'bad'] },
      ...(correspondence ? {
        autoArchive: { type: 'boolean' },
        correspondence: {
          type: 'array',
          items: { type: 'object', required: ['author', 'text'], properties: { author: { type: 'string' }, text: { type: 'string' }, url: { type: 'string' } } },
        },
      } : {}),
    },
  };
}

/** The whole haiku prompt: the fixed frame, around the row's data and the editable `rules`. */
function assemble(id: PromptId, username: string, context: string, rules: string): string {
  const isIssue = id === 'issueStatus' || id === 'issueCorrespondence';
  const returnShape = id === 'prCorrespondence' || id === 'issueCorrespondence'
    ? '{"statusText":"<description>","statusClass":"<good|bad>","autoArchive":<true|false>,"correspondence":[{"author":"<username>","text":"<comment summary>","url":"<comment URL>"}]}'
    : `{"statusText":"<10-20 word description>","statusClass":"<good|bad>"${isIssue ? '' : ',"ciUrl":"<failing CI URL or null>"'}}`;

  const correspondence = id === 'prCorrespondence' || id === 'issueCorrespondence';
  const limit = limits.of(id as StatusPrompt);
  // The answer's shape comes AFTER the user's rules: the last word on the format is the built-in one.
  return `You are a JSON API. Analyze this GitHub ${isIssue ? 'issue' : 'PR'} and return ONLY a single JSON object (no markdown fences, no explanation).
${isIssue ? `\nMy GitHub username is: ${username}\n` : ''}
${context}

${guarded(`Rules:\n${rules}`)}

Return: ${returnShape}

Length: statusText at most ${limit} characters${correspondence ? `, and each correspondence text at most ${limit}` : ''}. A hard limit: an answer over it is thrown away, never cut.`;
}

function buildPrompt(item: DashItem, d: Details, me: Me): string {
  const id = promptIdFor(item);
  const ghUsername = me.login;
  return assemble(id, ghUsername, buildContext(item, d, me), prompts.fill(id, { username: ghUsername }));
}

/** What a haiku judge was sent about one row, around the editable text. */
export interface HaikuData { username: string; context: string }

/**
 * A haiku prompt as it is sent, with `slot` where its editable text goes. With
 * `of`, the data is that row's own; without, a line says what data stands where.
 */
export function haikuFrame(id: PromptId, slot: string, of?: HaikuData): string {
  if (of) return assemble(id, of.username, of.context, slot);
  const data = id === 'issueStatus' || id === 'issueCorrespondence'
    ? '‹the issue: title, repo, labels, assignees, days since the last update, every comment with its reactions, the body›'
    : '‹the pull request: title, repo, author, branch, draft state, review decision, reviewers, mergeability and merge state, labels, CI checks, every comment and review in order, the body, the diff›';
  return assemble(id, '‹your GitHub username›', data, slot);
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
  const remoteHead = await gh(['api', `repos/${item.repo}/branches/${encodeURIComponent(item._checkoutBranch!)}`, '--jq', '.commit.sha'],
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
 * The checks as one word. A check run reports `status` until it completes and
 * `conclusion` after; a commit status reports `state` only.
 */
function ciState(rollup: any[], failing: number): CiState {
  if (failing) return 'failing';
  if (!rollup.length) return 'none';
  const running = rollup.some((c) => (c.__typename === 'StatusContext'
    ? ['PENDING', 'EXPECTED'].includes((c.state || '').toUpperCase())
    : (c.status || '').toUpperCase() !== 'COMPLETED'));
  return running ? 'pending' : 'passing';
}

/** What GitHub said about an item in the last minute: a thread listed in two tabs is two rows, and one read (CLAUDE.md, "GitHub calls"). */
const heard = new Map<string, { at: number; section: Section; said: Promise<any> }>();
function readOnce<T>(item: DashItem, read: () => Promise<T>): Promise<T> {
  const key = `${item.html_url} ${item.updated_at}`, now = Date.now();
  for (const [each, { at }] of heard) if (now - at > 60_000) heard.delete(each);
  const had = heard.get(key);
  // The same row again wants news: a push, a refresh pressed.
  if (had && had.section !== item.section) return had.said;
  // A read that failed is no answer: the next row asks again.
  const said = read().then((found) => found, (err: Error) => { heard.delete(key); throw err; });
  heard.set(key, { at: now, section: item.section, said });
  return said;
}

/** The questions being asked now, by cache key: two rows with the same question share one answer. */
const asking = new Map<string, Promise<CacheEntry>>();

/**
 * Judge one row: fetch its GitHub details, build the prompt, ask claude — or
 * the cache, which is keyed on the prompt so an unchanged item costs nothing —
 * and return the verdict. The ONE pipeline: the background sweep and a live
 * row request both come here.
 *
 * `listed` finds the row a PR has in my lists (mine, or my review asked). A
 * checkout of that PR is judged as that row, so both ask the same question and
 * show the same answer: asked apart, one PR read red on one row and green on
 * the other (2026-12-23).
 */
export async function judgeItem(item: DashItem, me: Me, listed: (url: string) => DashItem | undefined): Promise<AiVerdict> {
  const ghUsername = me.login;
  const at = Date.now();
  let divergeStatus: DivergeStatus | null | undefined;
  if (item.section === 'checkout') {
    // A default branch or a detached HEAD has no PR to look for, and nothing on GitHub to measure it against.
    if (!item._checkoutNoPrLookup) divergeStatus = await checkoutDivergence(item);
    if (item._checkoutNoPrLookup || !await discoverPr(item)) {
      return {
        statusText: '', statusClass: 'good', correspondence: null, autoArchive: false, lastCommentAt: null, commentStamps: [], happenings: [],
        branch: item._checkoutBranch ?? '', headRefOid: null, failing: [], ci: 'none', nextSteps: null, divergeStatus, prContext: '',
        updatedAt: item.updated_at, days: item.days, at,
      };
    }
  }

  let details: Details;
  let branch = '';
  let headRefOid: string | null = null;
  let failing: FailingCheck[] = [];
  let ci: CiState = 'none';
  if (item.isIssue) {
    details = await readOnce(item, () => fetchIssueDetails(item.repo, item.number));
  } else {
    const [summary, promptData] = await readOnce(item, () => Promise.all([
      fetchPRSummary(item.repo, item.number),
      fetchPRPromptData(item.repo, item.number),
    ]));
    details = { ...summary, ...promptData };
    branch = summary.headRefName || '';
    headRefOid = summary.headRefOid || null;
    const rollup: any[] = standing(summary.statusCheckRollup || []);
    failing = rollup.filter((c) => FAILED.includes((c.conclusion || c.state || c.status || '').toUpperCase()));
    ci = ciState(rollup, failing.length);
  }

  // Who, where and what ride along with when: the notifications list each
  // comment by its text and links to it.
  const commentStamps: CommentStamp[] = [
    ...(details.comments || []).map((c: any) => ({ at: c.createdAt, by: c.author?.login ?? null, url: c.url, body: c.body || '' })),
    ...(details.reviews || []).map((r: any) => ({ at: r.submittedAt, by: r.author?.login ?? null, body: r.body || '', review: r.state })),
    ...(details.reviewComments || []).map((rc: any) => ({ at: rc.created_at, by: rc.user?.login ?? null, url: rc.url, body: rc.body || '' })),
  ].filter((stamp) => stamp.at).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const lastCommentAt = commentStamps.at(-1)?.at ?? null;
  const happenings = happeningsOf(details as DatedDetails, me, (details.author?.login || item.author) === me.login);
  // Before the AI is asked: a review request is listed without waiting for it (notifications.ts).
  item._happenings = happenings;

  const asked = (item.section === 'checkout' && listed(item.html_url)) || item;
  const prompt = buildPrompt(asked, details, me);
  const model = models.of(promptIdFor(item));
  // Another model is another question: its answer is cached apart.
  const cacheKey = hashPrompt(`${model}\n${prompt}`);
  const ask = async (): Promise<CacheEntry> => {
    const limit = limits.of(promptIdFor(item));
    const schema = answerSchema(promptIdFor(asked));
    const parsed = await askWithin(prompt, (text) => askJson<StatusAnswer>({ model, prompt: text, schema, reason: `row judgement: ${item.repo}#${item.number}` }), (answer) => overLimit([
      ['statusText', answer.statusText],
      ...(answer.correspondence ?? []).map((entry, n): [string, string | undefined] => [`correspondence[${n}].text`, entry.text]),
    ], limit), `${item.repo}#${item.number}`, { shorten: true });
    const answered: CacheEntry = {
      statusText: parsed.statusText || 'Unknown',
      statusClass: parsed.statusClass,
      correspondence: parsed.correspondence || null,
      autoArchive: parsed.autoArchive === true,
      timestamp: new Date().toISOString(),
    };
    writeCacheEntry(cacheKey, answered);
    return answered;
  };
  const entry = readCacheEntry(cacheKey) ?? await coalesce(asking, cacheKey, ask);

  // `RESPONDED.` wins over whatever claude said once I have replied, until someone names me again.
  const iResponded = item.section === 'mentioned' && !item.isIssue && commentStamps.findLast((stamp) => stamp.by === ghUsername || namesMe(stamp.body, me))?.by === ghUsername;
  const responded = iResponded && !entry.statusText.startsWith('RESPONDED.');
  const statusText = responded ? 'RESPONDED. ' + entry.statusText : entry.statusText;
  const statusClass = responded ? 'good' : entry.statusClass;
  // A cached answer is the answer to this very prompt: the key is its hash.
  rememberSent(sentSubject.status(rowKey(item)), prompt, [`[${statusClass}] ${statusText}`, ...(entry.correspondence ?? []).map((quote) => `@${quote.author}: ${quote.text}`)].join('\n'));
  return {
    statusText,
    statusClass,
    correspondence: entry.correspondence ?? null,
    autoArchive: entry.autoArchive || false,
    lastCommentAt,
    commentStamps,
    happenings,
    branch, headRefOid, failing, ci, nextSteps: null, divergeStatus,
    prContext: buildContext(asked, details, me),
    updatedAt: item.updated_at, days: item.days, at,
  };
}

