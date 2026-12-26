import { gh } from '../lib/helpers.ts';
import type { GithubItem } from '../../shared/types.ts';

// The dashboard's list queries. They differ only in the search expression
// and in whether the row carries an author or a merged/closed state, so they are
// a table over one fetch rather than a copy of it each.

/** The subset of `gh api search/issues` this file reads. */
interface SearchRow {
  title: string;
  html_url: string;
  repository_url: string;
  number: number;
  updated_at: string;
  state?: string;
  user?: { login?: string } | null;
  pull_request?: { merged_at?: string | null } | null;
  /** Pull requests only. */
  draft?: boolean;
}

/** Extra fields a query opts into. Kept per-query: adding `state` to a list that
 *  never had it would put a state chip on rows that never showed one. */
type Extra = 'author' | 'state';

/** `https://api.github.com/repos/owner/name` -> `owner/name`. */
const repoOf = (row: SearchRow): string => row.repository_url.split('/').slice(-2).join('/');

async function search(query: string, reason: string, extras: Extra[] = []): Promise<GithubItem[]> {
  const raw = await gh(['api', `search/issues?q=${query}`], { reason });
  const data = JSON.parse(raw) as { items: SearchRow[] };
  return data.items.map((row) => ({
    title: row.title,
    html_url: row.html_url,
    repo: repoOf(row),
    number: row.number,
    updated_at: row.updated_at,
    // Always set: a row is refreshed by Object.assign, and a PR marked ready must lose its old `true`.
    draft: row.draft === true,
    ...(extras.includes('author') ? { author: row.user?.login || 'unknown' } : {}),
    ...(extras.includes('state') ? { state: row.pull_request?.merged_at ? 'merged' : row.state } : {}),
  }));
}

const OPEN = 'state:open&per_page=100';
/** Rows on a page of a search: the most GitHub gives. */
export const PAGE = 100;
const NEWEST = `&per_page=${PAGE}&sort=updated&order=desc`;

export const fetchMyPRs = () =>
  search(`author:@me+type:pr+${OPEN}`, 'my open PRs');

/** The PRs that ask for my review. */
export const fetchReviewPRs = () =>
  search(`review-requested:@me+type:pr+${OPEN}`, 'PRs awaiting my review', ['author']);

/**
 * Open PRs by others that I already reviewed and that are still blocked:
 * needing an approval or with changes requested, and where my review that
 * stands is not an approval. Submitting a review takes me off the requested
 * reviewers, but such a PR waits on its reviewers all the same. One GraphQL
 * search: the REST search cannot see whose review it was.
 */
export async function fetchReviewedPRs(): Promise<GithubItem[]> {
  const query = 'query($q: String!) { viewer { login } search(type: ISSUE, query: $q, first: 100) { nodes { ... on PullRequest {'
    + ' title url number updatedAt isDraft repository { nameWithOwner } author { login } reviewDecision reviews(last: 50) { nodes { author { login } state } } } } } }';
  const raw = await gh(['api', 'graphql', '-f', 'q=reviewed-by:@me -author:@me is:pr is:open sort:updated-desc', '-f', `query=${query}`],
    { reason: 'PRs I reviewed that are still blocked' });
  const data = JSON.parse(raw).data;
  const me: string = data.viewer.login;
  return (data.search.nodes as any[])
    .filter((pr) => pr.reviewDecision === 'REVIEW_REQUIRED' || pr.reviewDecision === 'CHANGES_REQUESTED')
    // A comment after an approval leaves the approval standing: only these three replace one another.
    .filter((pr) => pr.reviews.nodes.filter((r: any) => r.author?.login === me && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)).at(-1)?.state !== 'APPROVED')
    .map((pr) => ({
      title: pr.title,
      html_url: pr.url,
      repo: pr.repository.nameWithOwner,
      number: pr.number,
      updated_at: pr.updatedAt,
      draft: pr.isDraft === true,
      author: pr.author?.login || 'unknown',
    }));
}

export const fetchAssignedIssues = () =>
  search(`assignee:@me+type:issue+${OPEN}`, 'assigned issues');

export const fetchMentionedIssues = () =>
  search(`mentions:@me+type:issue+state:open${NEWEST}`, 'mentioned issues');

export const fetchCreatedIssues = () =>
  search(`author:@me+type:issue+${OPEN}`, 'created issues');

/**
 * What I was in, open or closed: a history that only grows. One page, newest first; with `before`, the page that ends at that
 * moment. fetchHistory (github-service.ts) reads it to its end once and keeps it.
 */
const historyOf = (query: string, reason: string, extras: Extra[] = []) => (before?: string): Promise<GithubItem[]> =>
  search(`${query}${before ? `+updated:<=${before}` : ''}${NEWEST}`, reason, extras);
/** GitHub's own bots, and the accounts of people named as bots (popmenu-bot). */
const isPerson = (who: any): boolean => who?.__typename === 'User' && !/bot$/i.test(who.login);
/**
 * Everything I opened, a page at a time, each saying whether a person other than me wrote there. The REST search tells neither who
 * wrote nor a bot from a person, and in some repositories a bot writes under every pull request.
 */
const answered = (is: string, type: string, extra: string, reviews: string) => async (before?: string): Promise<GithubItem[]> => {
  const query = `query($q: String!) { viewer { login } search(type: ISSUE, query: $q, first: ${PAGE}) { nodes { ... on ${type} {`
    + ` title url number updatedAt state ${extra} repository { nameWithOwner } comments(last: 30) { nodes { author { __typename login } } } ${reviews} } } } }`;
  const raw = await gh(['api', 'graphql', '-f', `q=author:@me is:${is} sort:updated-desc${before ? ` updated:<=${before}` : ''}`, '-f', `query=${query}`],
    { reason: `my ${is}s and who wrote there` });
  const { viewer, search: found } = JSON.parse(raw).data;
  return (found.nodes as any[]).map((row) => ({
    title: row.title, html_url: row.url, repo: row.repository.nameWithOwner, number: row.number, updated_at: row.updatedAt,
    draft: row.isDraft === true, author: viewer.login, state: row.state.toLowerCase(),
    answered: [...row.comments.nodes, ...(row.reviews?.nodes ?? [])].some((said: any) => isPerson(said.author) && said.author.login !== viewer.login),
  }));
};
export const HISTORY = {
  mentionedPRs: historyOf('mentions:@me+type:pr', 'mentioned PRs', ['author', 'state']),
  commentedPRs: historyOf('commenter:@me+type:pr', 'commented PRs', ['author', 'state']),
  commentedIssues: historyOf('commenter:@me+type:issue', 'commented issues', ['author']),
  myAnsweredPRs: answered('pr', 'PullRequest', 'isDraft', 'reviews(last: 30) { nodes { author { __typename login } } }'),
  myAnsweredIssues: answered('issue', 'Issue', '', ''),
};


// The detail fetchers below read deep GraphQL/REST payloads. Their node shapes
// are external, deeply nested and only partly consumed, so the nodes are
// explicitly `any` rather than mirrored here — the value is in typing what this
// file HANDS BACK, which is done.
/** Per comment that has any, its reactions as `THUMBS_UP:alice,bob HEART:carol`, keyed by the comment's database id. */
function reactionsByComment(comments: any[]): Map<number, string> {
  const byComment = new Map<number, string>();
  for (const comment of comments) {
    const logins: Record<string, string[]> = {};
    for (const r of comment.reactions?.nodes || []) (logins[r.content] ??= []).push(r.user?.login || '?');
    const summary = Object.entries(logins).map(([content, who]) => `${content}:${who.join(',')}`).join(' ');
    if (summary) byComment.set(comment.databaseId, summary);
  }
  return byComment;
}

/**
 * The dated events of a PR or an issue that the notifications list (see
 * Happening): who was asked to review, who was assigned, merges, closes,
 * reopens, drafts, force pushes. Read in the same GraphQL call as its comments,
 * so they cost nothing more. The newest hundred: more than 7 days hold.
 */
export interface TimelineItem {
  __typename: string;
  createdAt: string;
  actor: { login: string } | null;
  /** ReviewRequestedEvent: a person (`login`) or a team (`combinedSlug`, org/slug). */
  requestedReviewer?: { login?: string; combinedSlug?: string } | null;
  /** AssignedEvent. */
  assignee?: { login?: string } | null;
}
/** Each kind read, by its GraphQL type, with the fields it adds to `createdAt` and `actor`. */
const EVENT_FIELDS: Record<string, string> = {
  AssignedEvent: ',assignee{...on User{login}}',
  ClosedEvent: '',
  ReopenedEvent: '',
  ReviewRequestedEvent: ',requestedReviewer{...on User{login},...on Team{combinedSlug}}',
  MergedEvent: '',
  ReadyForReviewEvent: '',
  ConvertToDraftEvent: '',
  HeadRefForcePushedEvent: '',
};
const ISSUE_EVENTS = ['AssignedEvent', 'ClosedEvent', 'ReopenedEvent'];
const PR_EVENTS = Object.keys(EVENT_FIELDS);
/** `ReviewRequestedEvent` → `REVIEW_REQUESTED_EVENT`, as itemTypes names it. */
const itemType = (type: string): string => type.replace(/(?<!^)([A-Z])/g, '_$1').toUpperCase();
const timeline = (types: string[]): string =>
  `timelineItems(last:100,itemTypes:[${types.map(itemType).join(',')}]){nodes{__typename`
  + types.map((type) => `,...on ${type}{createdAt,actor{login}${EVENT_FIELDS[type]}}`).join('')
  + '}}';

export async function fetchIssueDetails(repo: string, number: number) {
  const [owner, name] = repo.split('/');
  const query = `{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){issue(number:${number}){body,createdAt,author{login},labels(first:20){nodes{name}},assignees(first:20){nodes{login}},comments(last:100){nodes{databaseId,body,createdAt,url,author{login},reactions(first:20){nodes{content,user{login}}}}},${timeline(ISSUE_EVENTS)}}}}`;
  const raw = await gh(['api', 'graphql', '-f', `query=${query}`], { reason: `issue details for ${repo}#${number}` });
  const issue = JSON.parse(raw).data.repository.issue;
  const comments: any[] = issue.comments?.nodes || [];
  return {
    body: issue.body,
    labels: issue.labels?.nodes || [],
    assignees: issue.assignees?.nodes || [],
    comments: comments.map((c) => ({ author: c.author, body: c.body, createdAt: c.createdAt, url: c.url })),
    commentReactions: reactionsByComment(comments),
    createdAt: issue.createdAt as string,
    author: issue.author as { login: string } | null,
    timeline: issue.timelineItems.nodes as TimelineItem[],
  };
}

export async function fetchPRSummary(repo: string, number: number) {
  const raw = await gh(['pr', 'view', String(number), '--repo', repo,
    '--json', 'reviewDecision,statusCheckRollup,comments,reviews,reviewRequests,latestReviews,updatedAt,isDraft,mergeable,mergeStateStatus,author,labels,body,headRefName,headRefOid'], { reason: `PR summary for ${repo}#${number}` });
  return JSON.parse(raw);
}

/**
 * What the status prompt reads under `Diff:` when GitHub refuses to build the
 * diff: it does for a PR of more than 300 files (HTTP 406, `too_large`). That
 * PR is still judged, from everything else; any other failure still fails.
 */
const DIFF_TOO_LARGE = '(too large: over 300 files)';
const tooLarge = (err: Error): string => {
  if (!/PullRequest\.diff too_large/.test(err.message)) throw err;
  return DIFF_TOO_LARGE;
};

export async function fetchPRPromptData(repo: string, number: number) {
  const [owner, name] = repo.split('/');
  const threadsQuery = `{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){pullRequest(number:${number}){url,createdAt,${timeline(PR_EVENTS)},comments(last:100){nodes{databaseId,reactions(first:20){nodes{content,user{login}}}}},commits(last:100){nodes{commit{oid,message,committedDate,author{user{login}}}}},reviewThreads(last:100){nodes{isOutdated,comments(first:100){nodes{databaseId,path,createdAt,body,author{login},replyTo{databaseId},line,originalLine,diffHunk}}}}}}}`;
  const [diffRaw, threadsRaw] = await Promise.all([
    gh(['pr', 'diff', String(number), '--repo', repo], { reason: `PR diff for ${repo}#${number}` }).catch(tooLarge),
    gh(['api', 'graphql', '-f', `query=${threadsQuery}`], { reason: `PR threads for ${repo}#${number}` }),
  ]);
  const prData = JSON.parse(threadsRaw).data.repository.pullRequest;
  const reviewComments = prData.reviewThreads.nodes.flatMap((thread: any) => thread.comments.nodes.map((c: any) => {
    const isRoot = !c.replyTo;
    return {
      id: c.databaseId,
      path: c.path,
      created_at: c.createdAt,
      body: c.body,
      user: { login: c.author?.login },
      in_reply_to_id: c.replyTo?.databaseId || null,
      isOutdated: thread.isOutdated,
      line: isRoot ? (c.line || c.originalLine) : null,
      diffHunk: isRoot ? c.diffHunk : null,
      url: `${prData.url}#discussion_r${c.databaseId}`,
    };
  }));
  const commits = (prData.commits?.nodes || []).map((n: any) => ({
    sha: n.commit.oid?.slice(0, 7),
    message: n.commit.message,
    date: n.commit.committedDate,
    author: n.commit.author?.user?.login,
  }));
  return {
    diff: diffRaw.length > 20000 ? diffRaw.slice(0, 20000) + '\n... (truncated)' : diffRaw,
    reviewComments,
    commentReactions: reactionsByComment(prData.comments?.nodes || []),
    commits,
    createdAt: prData.createdAt as string,
    timeline: prData.timelineItems.nodes as TimelineItem[],
  };
}
