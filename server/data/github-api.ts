import { gh } from '../lib/helpers.ts';
import type { GithubItem } from '../../shared/types.ts';

// The eight dashboard list queries. They differ only in the search expression
// and in whether the row carries an author or a merged/closed state, so they are
// a table over one fetch rather than eight copies of it.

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
    ...(extras.includes('author') ? { author: row.user?.login || 'unknown' } : {}),
    ...(extras.includes('state')
      ? { state: row.pull_request?.merged_at ? 'merged' : row.state }
      : {}),
  }));
}

const OPEN = 'state:open&per_page=100';
const WINDOW = (since: string) => `updated:>${since}&per_page=100&sort=updated&order=desc`;

export const fetchMyPRs = () =>
  search(`author:@me+type:pr+${OPEN}`, 'my open PRs');

export const fetchReviewPRs = () =>
  search(`review-requested:@me+type:pr+${OPEN}`, 'PRs awaiting my review', ['author']);

export const fetchMentionedPRs = (since: string) =>
  search(`mentions:@me+type:pr+${WINDOW(since)}`, 'mentioned PRs', ['author', 'state']);

export const fetchAssignedIssues = () =>
  search(`assignee:@me+type:issue+${OPEN}`, 'assigned issues');

export const fetchMentionedIssues = (since: string) =>
  search(`mentions:@me+type:issue+state:open+${WINDOW(since)}`, 'mentioned issues');

export const fetchCreatedIssues = () =>
  search(`author:@me+type:issue+${OPEN}`, 'created issues');

export const fetchCommentedPRs = (since: string) =>
  search(`commenter:@me+type:pr+${WINDOW(since)}`, 'commented PRs', ['author', 'state']);

export const fetchCommentedIssues = (since: string) =>
  search(`commenter:@me+type:issue+${WINDOW(since)}`, 'commented issues');

/** One comment as the AI prompt quotes it. */
export interface RecentComment {
  author: string;
  body: string;
  createdAt: string;
  url: string;
}

// The detail fetchers below read deep GraphQL/REST payloads. Their node shapes
// are external, deeply nested and only partly consumed, so the nodes are
// explicitly `any` rather than mirrored here — the value is in typing what this
// file HANDS BACK, which is done.
export async function fetchRecentComments(
  repo: string,
  number: number,
  { isPR }: { isPR?: boolean } = {},
): Promise<RecentComment[]> {
  const fetches = [gh(['api', `repos/${repo}/issues/${number}/comments?per_page=100`], { reason: `comments for ${repo}#${number}` })];
  if (isPR) fetches.push(gh(['api', `repos/${repo}/pulls/${number}/comments?per_page=100`], { reason: `review comments for ${repo}#${number}` }));
  const results = await Promise.all(fetches);
  const all = results.flatMap((raw) => JSON.parse(raw) as any[]);
  return all.map((c: any) => ({
    author: c.user?.login || 'unknown',
    body: c.body || '',
    createdAt: c.created_at,
    url: c.html_url,
  }));
}

export async function fetchIssueDetails(repo: string, number: number, signal?: AbortSignal) {
  const [owner, name] = repo.split('/');
  const query = `{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){issue(number:${number}){body,labels(first:20){nodes{name}},assignees(first:20){nodes{login}},comments(first:100){nodes{databaseId,body,createdAt,url,author{login},reactions(first:20){nodes{content,user{login}}}}}}}}`;
  const raw = await gh(['api', 'graphql', '-f', `query=${query}`], { reason: `issue details for ${repo}#${number}`, signal });
  const issue = JSON.parse(raw).data.repository.issue;
  const commentReactions = new Map<number, string>();
  const comments = (issue.comments?.nodes || []).map((c: any) => {
    const reactions = (c.reactions?.nodes || []);
    if (reactions.length) {
      const grouped: Record<string, string[]> = {};
      for (const r of reactions as any[]) {
        (grouped[r.content] ??= []).push(r.user?.login || '?');
      }
      commentReactions.set(c.databaseId, Object.entries(grouped).map(([k, v]) => `${k}:${v.join(',')}`).join(' '));
    }
    return { author: c.author, body: c.body, createdAt: c.createdAt, url: c.url };
  });
  return {
    body: issue.body,
    labels: (issue.labels?.nodes || []),
    assignees: (issue.assignees?.nodes || []),
    comments,
    commentReactions,
  };
}

export async function fetchPRSummary(repo: string, number: number, signal?: AbortSignal) {
  const raw = await gh(['pr', 'view', String(number), '--repo', repo,
    '--json', 'reviewDecision,statusCheckRollup,comments,reviews,reviewRequests,latestReviews,updatedAt,isDraft,mergeable,labels,body,headRefName,headRefOid'], { reason: `PR summary for ${repo}#${number}`, signal });
  return JSON.parse(raw);
}

export async function fetchPRPromptData(repo: string, number: number, signal?: AbortSignal) {
  const [owner, name] = repo.split('/');
  const threadsQuery = `{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){pullRequest(number:${number}){url,comments(first:100){nodes{databaseId,reactions(first:20){nodes{content,user{login}}}}},commits(first:100){nodes{commit{oid,message,committedDate,author{user{login}}}}},reviewThreads(first:100){nodes{isOutdated,comments(first:100){nodes{databaseId,path,createdAt,body,author{login},replyTo{databaseId},line,originalLine,diffHunk}}}}}}}`;
  const [diffRaw, threadsRaw] = await Promise.all([
    gh(['pr', 'diff', String(number), '--repo', repo], { reason: `PR diff for ${repo}#${number}`, signal }),
    gh(['api', 'graphql', '-f', `query=${threadsQuery}`], { reason: `PR threads for ${repo}#${number}`, signal }),
  ]);
  const prData = JSON.parse(threadsRaw).data.repository.pullRequest;
  const prUrl = prData.url;
  const commentReactions = new Map<number, string>();
  for (const c of (prData.comments?.nodes || [])) {
    const reactions = (c.reactions?.nodes || []);
    if (reactions.length) {
      const grouped: Record<string, string[]> = {};
      for (const r of reactions as any[]) {
        (grouped[r.content] ??= []).push(r.user?.login || '?');
      }
      commentReactions.set(c.databaseId, Object.entries(grouped).map(([k, v]) => `${k}:${v.join(',')}`).join(' '));
    }
  }
  const threads = prData.reviewThreads.nodes;
  const reviewComments = [];
  for (const thread of threads) {
    for (const c of thread.comments.nodes) {
      const isRoot = !c.replyTo;
      reviewComments.push({
        id: c.databaseId,
        path: c.path,
        created_at: c.createdAt,
        body: c.body,
        user: { login: c.author?.login },
        in_reply_to_id: c.replyTo?.databaseId || null,
        isOutdated: thread.isOutdated,
        line: isRoot ? (c.line || c.originalLine) : null,
        diffHunk: isRoot ? c.diffHunk : null,
        url: `${prUrl}#discussion_r${c.databaseId}`,
      });
    }
  }
  const commits = (prData.commits?.nodes || []).map((n: any) => ({
    sha: n.commit.oid?.slice(0, 7),
    message: n.commit.message,
    date: n.commit.committedDate,
    author: n.commit.author?.user?.login,
  }));
  return {
    diff: diffRaw.length > 20000 ? diffRaw.slice(0, 20000) + '\n... (truncated)' : diffRaw,
    reviewComments,
    commentReactions,
    commits,
  };
}
