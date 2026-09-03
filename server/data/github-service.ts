// Everything that shells out to gh lives behind this module. No request ever
// waits on a CLI call unless the process has only just started.
//
// One pass every REFRESH_MS: the nine search queries, the clone walk and the
// update check, then a sweep that judges every row that is new, moved on, or
// older than VERDICT_TTL_MS. A page rendered after that carries every verdict
// in its HTML; a row the sweep has not reached yet asks for its own.

import { homedir } from 'node:os';
import { gh, daysSince, runCmd } from '../lib/helpers.ts';
import { buildCloneIndex } from './repo-scan.ts';
import { judgeItem } from './ai-status.ts';
import { cleanAiCache } from './ai-cache.ts';
import { cleanChatPrompts } from '../lib/launch-chat.ts';
import { loadRepoColors, updateRepoColors, type RepoColorMap } from '../lib/repo-colors.ts';
import { rowKey, type AiVerdict, type CloneIndex, type DashItem, type DashboardModel, type GithubItem, type Section } from '../../shared/types.ts';
import {
  fetchMyPRs,
  fetchReviewPRs,
  fetchMentionedPRs,
  fetchAssignedIssues,
  fetchMentionedIssues,
  fetchCreatedIssues,
  fetchCommentedPRs,
  fetchCommentedIssues,
} from './github-api.ts';

const REFRESH_MS = 15 * 60 * 1000;
/** Re-judge an untouched row this often: CI can move without updated_at moving. */
const VERDICT_TTL_MS = 60 * 60 * 1000;
/** The host proxy caps claude at 16 across both A/B sides regardless, so this cannot run away. */
const SWEEP_WORKERS = 8;
/** A checkout on one of these has no PR to summarise, so it skips the AI pass. */
const DEFAULT_BRANCHES = ['main', 'master', 'develop', 'development'];

interface Lists {
  myPRs: GithubItem[];
  reviewPRs: GithubItem[];
  mentionedPRs: GithubItem[];
  assignedIssues: GithubItem[];
  mentionedIssues: GithubItem[];
  createdIssues: GithubItem[];
  commentedPRs: GithubItem[];
  commentedIssues: GithubItem[];
  username: string;
}

/**
 * `since` bounds the four correspondence queries. The other four are already
 * state-bounded (`state:open`) and ignore it.
 */
async function fetchLists(since: string): Promise<Lists> {
  const [
    myPRs, reviewPRs, mentionedPRs, username,
    assignedIssues, mentionedIssues, createdIssues, commentedPRs, commentedIssues,
  ] = await Promise.all([
    fetchMyPRs(),
    fetchReviewPRs(),
    fetchMentionedPRs(since),
    gh(['api', 'user', '--jq', '.login'], { reason: 'get GitHub username' }).then((l) => l.trim()),
    fetchAssignedIssues(),
    fetchMentionedIssues(since),
    fetchCreatedIssues(),
    fetchCommentedPRs(since),
    fetchCommentedIssues(since),
  ]);
  return {
    myPRs, reviewPRs, mentionedPRs, username,
    assignedIssues, mentionedIssues, createdIssues, commentedPRs, commentedIssues,
  };
}

/**
 * Drop the overlaps between sections, so an item appears exactly once. Order
 * matters: a PR I authored outranks one I am merely mentioned in, which outranks
 * one I merely commented on.
 */
function dedupe(lists: Lists) {
  const { myPRs, reviewPRs, assignedIssues } = lists;
  const ownedPRs = new Set([...myPRs, ...reviewPRs].map((pr) => pr.html_url));
  const assignedUrls = new Set(assignedIssues.map((issue) => issue.html_url));

  const mentionedPRs = lists.mentionedPRs.filter((pr) => !ownedPRs.has(pr.html_url));
  const mentionedPRUrls = new Set(mentionedPRs.map((pr) => pr.html_url));
  const mentionedIssues = lists.mentionedIssues.filter((i) => !assignedUrls.has(i.html_url));
  const mentionedIssueUrls = new Set(mentionedIssues.map((i) => i.html_url));

  return {
    myPRs,
    reviewPRs,
    assignedIssues,
    mentionedPRs,
    mentionedIssues,
    createdIssues: lists.createdIssues.filter(
      (i) => !assignedUrls.has(i.html_url) && !mentionedIssueUrls.has(i.html_url),
    ),
    commentedPRs: lists.commentedPRs.filter(
      (pr) => pr.author !== lists.username
        && !ownedPRs.has(pr.html_url)
        && !mentionedPRUrls.has(pr.html_url),
    ),
    commentedIssues: lists.commentedIssues.filter(
      (i) => !assignedUrls.has(i.html_url) && !mentionedIssueUrls.has(i.html_url),
    ),
  };
}

function toSections(deduped: ReturnType<typeof dedupe>) {
  const tag = (items: GithubItem[], section: Section, extra: Partial<DashItem> = {}): DashItem[] =>
    items.map((item) => ({ ...item, section, days: daysSince(item.updated_at), ...extra }));
  const issue = { isIssue: true };
  return {
    prs: [
      ...tag(deduped.myPRs, 'mine'),
      ...tag(deduped.reviewPRs, 'review'),
    ],
    issues: [
      ...tag(deduped.assignedIssues, 'assigned-issue', issue),
      ...tag(deduped.createdIssues, 'created-issue', issue),
    ],
    correspondence: [
      ...tag(deduped.mentionedPRs, 'mentioned'),
      ...tag(deduped.commentedPRs, 'commented-pr'),
      ...tag(deduped.mentionedIssues, 'mentioned-issue', issue),
      ...tag(deduped.commentedIssues, 'commented-issue', issue),
    ],
  };
}

/** What the version check found, or null when there is nothing to report. */
export interface UpdateInfo {
  behind?: number;
  ahead?: number;
  local?: string;
  remote?: string;
  commits?: string[];
}

async function checkForUpdates(): Promise<UpdateInfo | null> {
  // Under twin-servers the image has no .git and no upstream to compare
  // against, so this would throw on every pass. Skip it.
  if (process.env.TWIN_SERVERS === 'true') return null;
  const R = 'check for app updates';
  await runCmd('git', ['fetch', 'origin', '--quiet'], { reason: R });
  const local = await runCmd('git', ['rev-parse', 'HEAD'], { reason: R });
  const remote = await runCmd('git', ['rev-parse', 'origin/main'], { reason: R });
  if (local === remote) return null;
  const behind = parseInt(await runCmd('git', ['rev-list', '--count', `${local}..${remote}`], { reason: R }));
  if (behind > 0) {
    const log = await runCmd('git', ['log', '--format=%h %s%n%b%n---', `${local}..${remote}`], { reason: R });
    const commits = log.split('\n---\n').map(line => line.trim()).filter(Boolean);
    return { behind, local: local.slice(0, 7), remote: remote.slice(0, 7), commits };
  }
  const ahead = parseInt(await runCmd('git', ['rev-list', '--count', `${remote}..${local}`], { reason: R }));
  return ahead > 0 ? { ahead, local: local.slice(0, 7), remote: remote.slice(0, 7) } : null;
}

const idle = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The verdict answers the row as it was judged; a row that moved on is a different question. */
function dropStaleVerdict(row: DashItem): void {
  if (row.ai && (row.ai.updatedAt !== row.updated_at || row.ai.days !== row.days)) delete row.ai;
}

export class GithubService {
  /** One search pass per `since`. The period selector changes it, and a test run can sit on a period of its own. */
  lists = new Map<string, Lists>();
  loading = new Map<string, Promise<void>>();
  clones: CloneIndex = new Map();
  /** When the newest pass landed. The footer reports this, not the render time. */
  fetchedAt: number | null = null;
  username = '';
  updateInfo: UpdateInfo | null = null;
  repoColors: RepoColorMap = loadRepoColors();
  /** THE rows, by rowKey. Every read hands out these same objects — see DashItem. */
  rows = new Map<string, DashItem>();
  judging = new Map<string, Promise<AiVerdict>>();
  /** Live row requests in flight. The sweep stands down while a page is waiting on rows. */
  live = 0;

  /**
   * Begin. The returned promise settles with the first pass — but the caller
   * must NOT gate the port on it, or a broken `gh` becomes a dead port instead
   * of a rendered error. See the bottom of server.ts.
   */
  async start(since: string): Promise<void> {
    const tick = () => this.refreshAll().then(() => this.sweep()).catch(reportFailure);
    setInterval(tick, REFRESH_MS).unref();
    await this.refresh(since);
    void this.sweep().catch(reportFailure);
  }

  /** Coalesced PER WINDOW: two pages wanting the same period share one pass. */
  refresh(since: string): Promise<void> {
    const running = this.loading.get(since);
    if (running) return running;
    const pass = (async () => {
      const [lists, clones, updateInfo] = await Promise.all([
        fetchLists(since),
        buildCloneIndex(),
        // The one failure the dashboard deliberately survives instead of
        // reporting: a `git fetch` that blinks must not cost the whole page.
        checkForUpdates().catch((err: Error) => { console.error('update check failed:', err.message); return null; }),
      ]);
      this.lists.set(since, lists);
      this.clones = clones;
      this.updateInfo = updateInfo;
      this.username = lists.username;
      this.fetchedAt = Date.now();
      this.prune();
      this.repoColors = updateRepoColors([...new Set([...this.rows.values()].map((row) => row.repo.split('/').pop()!))]);
    })();
    const tracked = pass.finally(() => { this.loading.delete(since); });
    this.loading.set(since, tracked);
    return tracked;
  }

  /**
   * Every window a page has asked for, SEQUENTIALLY. One pass is 8 search
   * queries and `gh` allows 30 a minute, so refreshing four windows at once
   * would spend the budget in a burst and 403 the lot.
   */
  async refreshAll(): Promise<void> {
    for (const since of [...this.lists.keys()]) await this.refresh(since);
  }

  /** No CLI calls and no waiting, unless this is a period never fetched before. */
  async model(since: string): Promise<DashboardModel> {
    if (!this.lists.has(since)) await this.refresh(since);
    const lists = this.lists.get(since);
    if (!lists || this.fetchedAt === null) {
      throw new Error(`github-service: no data for since=${since}; the refresh did not complete`);
    }
    return { username: lists.username, fetchedAt: this.fetchedAt, ...this.sections(since) };
  }

  private sections(since: string) {
    const fresh = toSections(dedupe(this.lists.get(since)!));
    return {
      prs: fresh.prs.map((row) => this.canon(row)),
      issues: fresh.issues.map((row) => this.canon(row)),
      correspondence: fresh.correspondence.map((row) => this.canon(row)),
    };
  }

  /** The row's one object. GitHub's side of it moves with every pass; what was learned about it stays. */
  private canon(fresh: DashItem): DashItem {
    const key = rowKey(fresh);
    const row = this.rows.get(key);
    if (!row) { this.rows.set(key, fresh); return fresh; }
    Object.assign(row, fresh);
    dropStaleVerdict(row);
    return row;
  }

  /** Forget rows no list mentions any more. */
  private prune(): void {
    const keep = new Set<string>();
    for (const since of this.lists.keys()) {
      const { prs, issues, correspondence } = this.sections(since);
      for (const row of [...prs, ...issues, ...correspondence]) keep.add(rowKey(row));
    }
    for (const row of this.checkoutRows()) keep.add(rowKey(row));
    for (const key of this.rows.keys()) if (!keep.has(key)) this.rows.delete(key);
  }

  /** The clones the walk found, as dashboard rows. */
  checkoutRows(home = homedir()): DashItem[] {
    const rows: DashItem[] = [];
    for (const [repo, clones] of this.clones) {
      for (const clone of clones) {
        const fresh: DashItem = {
          repo,
          title: '',
          html_url: '',
          number: 0,
          updated_at: new Date().toISOString(),
          section: 'checkout',
          days: 0,
          isIssue: false,
          _checkoutPath: clone.path,
          _checkoutDisplayPath: clone.path.startsWith(home) ? '~' + clone.path.slice(home.length) : clone.path,
          _checkoutBranch: clone.currentBranch,
          _checkoutDirty: clone.dirty,
          _checkoutChangedFiles: clone.changedFiles.length,
          _checkoutSkipAI: !clone.currentBranch || DEFAULT_BRANCHES.includes(clone.currentBranch),
          _checkoutDivergeStatus: !clone.trackingHead ? 'no-remote' : clone.localHead === clone.trackingHead ? 'synced' : null,
        };
        const key = rowKey(fresh);
        const row = this.rows.get(key);
        // A checkout that switched branch is another PR's row: start over.
        // Otherwise only the working tree moved, and the PR the AI pass
        // discovered for it — title, number, state — is still right.
        if (!row || row._checkoutBranch !== fresh._checkoutBranch) {
          this.rows.set(key, fresh);
          rows.push(fresh);
          continue;
        }
        Object.assign(row, {
          _checkoutDirty: fresh._checkoutDirty,
          _checkoutChangedFiles: fresh._checkoutChangedFiles,
          _checkoutDivergeStatus: fresh._checkoutDivergeStatus,
        });
        if (row._checkoutPRDiscovered) row.days = daysSince(row.updated_at);
        dropStaleVerdict(row);
        rows.push(row);
      }
    }
    rows.sort((a, b) => a.repo.localeCompare(b.repo) || a._checkoutPath!.localeCompare(b._checkoutPath!));
    return rows;
  }

  /**
   * Walk the clones again, coalesced. Not an optimisation — it is what makes the
   * repo picker usable under load: the walk spawns one `git status` per clone,
   * every picker click asks for one, and an A/B suite opening the picker on both
   * sides at once turned 32 spawns into hundreds and the dialog into a timeout.
   */
  rescanClones(): Promise<void> {
    const running = this.loading.get('clones');
    if (running) return running;
    const walk = buildCloneIndex().then((clones) => { this.clones = clones; }).finally(() => { this.loading.delete('clones'); });
    this.loading.set('clones', walk);
    return walk;
  }

  row(key: string): DashItem | undefined {
    return this.rows.get(key);
  }

  /** Judge a row, once at a time: a sweep and a page asking for the same row share the one computation. */
  judge(item: DashItem): Promise<AiVerdict> {
    const key = rowKey(item);
    const running = this.judging.get(key);
    if (running) return running;
    const run = judgeItem(item, this.username)
      .then((ai) => { item.ai = ai; return ai; })
      .finally(() => { this.judging.delete(key); });
    this.judging.set(key, run);
    return run;
  }

  /**
   * Judge every row that needs it, FRESHEST FIRST across all sections, so what a
   * visitor is most likely to look at is what the sweep reaches first.
   *
   * Failures are per-row and logged, never thrown: one unreachable repo must
   * not abandon the rest of the pass, and a row without a verdict falls back
   * to asking for its own when it scrolls into view.
   */
  async sweep(): Promise<void> {
    const rows = new Map<string, DashItem>();
    for (const row of this.checkoutRows()) if (!row._checkoutSkipAI) rows.set(rowKey(row), row);
    for (const since of this.lists.keys()) {
      const { prs, issues, correspondence } = this.sections(since);
      for (const row of [...prs, ...issues, ...correspondence]) rows.set(rowKey(row), row);
    }
    const due = [...rows.values()]
      .filter((row) => !row.ai || Date.now() - row.ai.at > VERDICT_TTL_MS)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const total = due.length;
    const worker = async (): Promise<void> => {
      for (let row = due.shift(); row; row = due.shift()) {
        // Stand down while a page is waiting on rows someone is looking at.
        while (this.live > 0) await idle(500);
        await this.judge(row).catch((err: Error) => {
          console.error(`AI sweep failed for ${row!.repo}#${row!.number}:`, err.message);
        });
      }
    };
    await Promise.all(Array.from({ length: SWEEP_WORKERS }, worker));
    cleanAiCache();
    cleanChatPrompts();
    if (total > 0) console.log(`AI sweep: ${total} judged, ${this.rows.size} rows held`);
  }
}

// A background pass that fails must not take the process with it; the lists
// simply stay as they were until the next tick.
function reportFailure(err: Error): void {
  console.error('github-service: background refresh failed —', err.message);
}

export const githubService = new GithubService();
