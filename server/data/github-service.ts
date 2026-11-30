// The model. Everything that shells out — gh, git, claude, the terminal, the
// IDE — lives behind this class and the modules under server/data/, and what
// comes out is plain data: DashItem rows, verdicts on them, scans, sync results.
// No request ever waits on a CLI call unless the process has only just started.
//
// One pass every REFRESH_MS: the nine search queries, the clone walk and the
// update check, then a sweep that judges every row that is new, moved on,
// older than VERDICT_TTL_MS, or mine with checks still running. A page rendered after that carries every verdict
// in its HTML; a row the sweep has not reached yet asks for its own.

import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { gh, daysSince, runCmd, runIn } from '../lib/helpers.ts';
import { buildCloneIndex, scanForClones, walkHost, checkDivergence, branchDiff, DEFAULT_BRANCHES, type HostWalk } from './repo-scan.ts';
import { assertHostName } from './ssh-hosts.ts';
import { judgeItem, promptIdFor } from './ai-status.ts';
import { deepJudge, deepKey, type DeepVerdict } from './deep-judge.ts';
import { cleanAiCache } from './ai-cache.ts';
import { EventFeed } from './event-feed.ts';
import { launchChat, cleanChatPrompts } from '../lib/launch-chat.ts';
import { detectIDEs, ideArgs, type DetectedIde } from '../lib/ide-detect.ts';
import { loadRepoColors, updateRepoColors, type RepoColorMap } from '../lib/repo-colors.ts';
import {
  parseCloneAddr, rowKey, type AiVerdict, type Clone, type CloneIndex, type DashEvent, type DashEventKind, type DashItem, type DashboardModel, type GithubItem,
  type PeriodValue, type PromptId, type RowClone, type Scan, type ScannedClone, type Section, type SshHost, type Todo, type UpdateInfo,
} from '../../shared/types.ts';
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
/** Re-judge an untouched row this often: CI can move without updated_at moving. A PR of mine with checks still running does not wait for it — see sweep(). */
const VERDICT_TTL_MS = 60 * 60 * 1000;
/** The host proxy caps claude at 16 across both A/B sides regardless, so this cannot run away. */
const SWEEP_WORKERS = 8;
/**
 * Sections a row lands in through someone ELSE's action. A PR I opened or a
 * thread I commented on is on the dashboard because of me, which is not news.
 */
const ARRIVALS: Section[] = ['review', 'mentioned', 'mentioned-issue', 'assigned-issue'];
/**
 * The in-depth judge runs `claude` inside the checkout. Under twin-servers
 * claude is not in the container at all — it is proxied to the HOST, where the
 * container's checkout does not exist — so there it cannot run, and the host
 * proxy refuses a claude with tools besides.
 */
const DEEP_JUDGE = process.env.TWIN_SERVERS !== 'true';
/** Opus runs at once. Each reads a repository for minutes; the rest wait their turn. */
const DEEP_LANES = 2;

/** The in-depth judgement of one PR, by its url: the question last asked, and the last answer there was. */
interface Deep {
  /** deepKey() of the question in flight or answered. A row whose key differs is asking something else. */
  key: string;
  clone: string;
  repo: string;
  number: number;
  title: string;
  state: Todo['state'];
  /** The newest answer. Kept while a newer question runs, so the TODO panel is not emptied by every push. */
  verdict: DeepVerdict | null;
  error: string;
}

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

/** The date the four correspondence queries are bounded by. */
function sinceFor(period: PeriodValue): string {
  if (period === 'all') return '2000-01-01';
  const days = { '7d': 7, '30d': 30, '90d': 90 }[period];
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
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

/** What a sync ended in: the picker stays up on a divergence; otherwise the clone as the walk now sees it. */
export type SyncResult =
  | { diverged: true }
  | { diverged: false };

/** What the last walk of one ssh host found — or why it failed, in which case it holds no clones. */
interface Remote extends HostWalk {
  error: string | null;
}

/** The in-depth judge's words replace the haiku judge's on a verdict; everything else on it stays. */
function applyDeep(ai: AiVerdict, deep: DeepVerdict): void {
  ai.statusText = deep.statusText;
  ai.statusClass = deep.statusClass;
  ai.nextSteps = deep.nextSteps;
}

/** A clone a row can be used from directly: on the PR's branch and not behind it. Anything else needs the picker. */
const usable = (c: ScannedClone): boolean => c.onPRBranch && c.divergeStatus !== 'behind' && c.divergeStatus !== 'diverged';

export class GithubService {
  /** One search pass per period. The selector changes it, and a test run can sit on a period of its own. */
  lists = new Map<PeriodValue, Lists>();
  /** When a page last asked for each period — see refreshAll. */
  asked = new Map<PeriodValue, number>();
  loading = new Map<string, Promise<void>>();
  clones: CloneIndex = new Map();
  /**
   * Every ssh host any data directory is connected to, by name, as its last
   * walk left it. The service walks them all; which of them a PAGE shows is
   * the page's data directory's business, so every read below names its hosts.
   */
  private remotes = new Map<string, Remote>();
  /** When the newest pass landed. The footer reports this, not the render time. */
  fetchedAt: number | null = null;
  username = '';
  updateInfo: UpdateInfo | null = null;
  repoColors: RepoColorMap = loadRepoColors();
  /** THE rows, by rowKey. Every read hands out these same objects — see DashItem. */
  rows = new Map<string, DashItem>();
  judging = new Map<string, Promise<AiVerdict>>();
  /** In-depth judgements, by PR url — see deepen(). */
  private deeps = new Map<string, Deep>();
  private deepLanes: Promise<void>[] = Array.from({ length: DEEP_LANES }, () => Promise.resolve());
  private deepTurn = 0;
  /** What happened to the rows — see event-feed.ts. Saved next to the other data files. */
  private feed = new EventFeed(new URL('../../data/events.json', import.meta.url).pathname);
  /** Live row requests in flight. The sweep stands down while a page is waiting on rows. */
  live = 0;
  /** The IDEs the host has, for the row buttons. */
  ides: DetectedIde[] = [];
  private ghVersion = 'unknown';
  private claudeVersion = 'unknown';
  private scanQueue: Promise<unknown> = Promise.resolve();

  /** What a failure quotes, so a stack trace says which tools produced it. */
  get versions(): string {
    return `[gh ${this.ghVersion}, claude ${this.claudeVersion}]`;
  }

  /** What the host has. Awaited before the port opens; the versions arrive when they arrive. */
  async init(): Promise<void> {
    this.ides = await detectIDEs();
    console.log(`Detected IDEs: ${this.ides.map((ide) => ide.name).join(', ') || 'none'}`);
    // Not awaited: a broken gh must render as an error on the page, not refuse the port.
    void runCmd('gh', ['--version']).then((v) => { this.ghVersion = v.match(/\d+\.\d+\.\d+/)?.[0] || v.trim(); });
    void runCmd('claude', ['--version']).then((v) => { this.claudeVersion = v.trim(); });
  }

  /**
   * Begin. The returned promise settles with the first pass — but the caller
   * must NOT gate the port on it, or a broken `gh` becomes a dead port instead
   * of a rendered error. See the bottom of server.ts.
   */
  async start(period: PeriodValue, hosts: string[]): Promise<void> {
    const tick = () => this.refreshAll().then(() => this.sweep()).catch(reportFailure);
    setInterval(tick, REFRESH_MS).unref();
    this.asked.set(period, Date.now());
    // Named before the first pass, so that pass walks them with everything else.
    for (const host of hosts) this.remotes.set(host, { host, home: '', index: new Map(), error: null });
    await this.refresh(period);
    void this.sweep().catch(reportFailure);
  }

  /** Coalesced PER PERIOD: two pages wanting the same window share one pass. */
  refresh(period: PeriodValue): Promise<void> {
    const running = this.loading.get(period);
    if (running) return running;
    const pass = (async () => {
      const [lists, clones, , updateInfo] = await Promise.all([
        fetchLists(sinceFor(period)),
        buildCloneIndex(),
        this.walkRemotes(),
        // The one failure the dashboard deliberately survives instead of
        // reporting: a `git fetch` that blinks must not cost the whole page.
        checkForUpdates().catch((err: Error) => { console.error('update check failed:', err.message); return null; }),
      ]);
      // Only a period seen before can have arrivals: its first pass is the
      // baseline, or opening "90 days" would announce every row in it.
      const known = this.lists.has(period) ? new Set(this.rows.keys()) : null;
      this.lists.set(period, lists);
      this.clones = clones;
      this.updateInfo = updateInfo;
      this.username = lists.username;
      this.fetchedAt = Date.now();
      this.prune();
      if (known) this.noteArrivals(period, known);
      this.repoColors = updateRepoColors([...new Set([...this.rows.values()].map((row) => row.repo.split('/').pop()!))]);
    })();
    const tracked = pass.finally(() => { this.loading.delete(period); });
    this.loading.set(period, tracked);
    return tracked;
  }

  /**
   * Every period a page has asked for, SEQUENTIALLY. One pass is 8 search
   * queries and `gh` allows 30 a minute, so refreshing four windows at once
   * would spend the budget in a burst and 403 the lot.
   */
  async refreshAll(): Promise<void> {
    // A period nobody has opened for two passes is let go — except the one
    // opened last, which is what the next visit will most likely want. Without
    // this, picking "All time" once kept its searches and the AI judging of all
    // its rows running every pass until the server restarted.
    const newest = Math.max(...this.asked.values());
    for (const period of [...this.lists.keys()]) {
      const at = this.asked.get(period) ?? 0;
      if (at !== newest && Date.now() - at > 2 * REFRESH_MS) { this.lists.delete(period); this.asked.delete(period); continue; }
      await this.refresh(period);
    }
  }

  /** No CLI calls and no waiting, unless this is a period never fetched before. */
  async model(period: PeriodValue): Promise<DashboardModel> {
    this.asked.set(period, Date.now());
    if (!this.lists.has(period)) await this.refresh(period);
    const lists = this.lists.get(period);
    if (!lists || this.fetchedAt === null) {
      throw new Error(`github-service: no data for period=${period}; the refresh did not complete`);
    }
    return { username: lists.username, fetchedAt: this.fetchedAt, ...this.sections(period) };
  }

  private sections(period: PeriodValue) {
    const fresh = toSections(dedupe(this.lists.get(period)!));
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

  /** Remember the rows this pass brought in. They are announced once judged, so the notification can say what the row is about. */
  private noteArrivals(period: PeriodValue, known: Set<string>): void {
    const { prs, issues, correspondence } = this.sections(period);
    for (const row of [...prs, ...issues, ...correspondence]) {
      if (ARRIVALS.includes(row.section) && !known.has(rowKey(row))) this.feed.arrived(rowKey(row));
    }
  }

  /** Every event after `id` of one of `kinds`, oldest first. */
  eventsSince(id: number, kinds: DashEventKind[]): DashEvent[] {
    return this.feed.since(id, kinds);
  }

  /** Forget rows no list mentions any more. */
  private prune(): void {
    const keep = new Set<string>();
    for (const period of this.lists.keys()) {
      const { prs, issues, correspondence } = this.sections(period);
      for (const row of [...prs, ...issues, ...correspondence]) keep.add(rowKey(row));
    }
    for (const row of this.checkoutRows(this.allHosts)) keep.add(rowKey(row));
    for (const key of this.rows.keys()) if (!keep.has(key)) this.rows.delete(key);
    this.feed.keepArrivals(keep);
    const urls = new Set([...this.rows.values()].map((row) => row.html_url));
    for (const url of this.deeps.keys()) if (!urls.has(url)) this.deeps.delete(url);
  }

  /**
   * Walk one ssh host, coalesced. A host that cannot be reached is NOT a
   * failed pass: it is recorded on the host — the Checkouts tab says so in red
   * — and its clones leave the page until a walk succeeds again. A laptop off
   * the VPN must still get its dashboard.
   */
  private walkRemote(host: string): Promise<void> {
    const key = `ssh:${host}`;
    const running = this.loading.get(key);
    if (running) return running;
    const walk = walkHost(host)
      .then(
        (found) => { if (this.remotes.has(host)) this.remotes.set(host, { ...found, error: null }); },
        (err: Error) => {
          console.error(`ssh host ${host}: walk failed —`, err.message);
          if (this.remotes.has(host)) this.remotes.set(host, { host, home: '', index: new Map(), error: err.message });
        },
      )
      .finally(() => { this.loading.delete(key); });
    this.loading.set(key, walk);
    return walk;
  }

  private async walkRemotes(): Promise<void> {
    await Promise.all([...this.remotes.keys()].map((host) => this.walkRemote(host)));
  }

  private get allHosts(): string[] {
    return [...this.remotes.keys()];
  }

  /** Make sure every one of `hosts` has been walked at least once: a page about to show them waits for this. */
  async attach(hosts: string[]): Promise<void> {
    const fresh = hosts.filter((host) => !this.remotes.has(host));
    for (const host of fresh) {
      assertHostName(host);
      this.remotes.set(host, { host, home: '', index: new Map(), error: null });
    }
    await Promise.all(fresh.map((host) => this.walkRemote(host)));
  }

  /**
   * Connect to an ssh host: walk it now, and throw if that fails — a host
   * that cannot be reached at the moment the user asks for it is an answer to
   * give them, not a state to save.
   */
  async connectHost(host: string): Promise<void> {
    assertHostName(host);
    if (!this.remotes.has(host)) this.remotes.set(host, { host, home: '', index: new Map(), error: null });
    await this.walkRemote(host);
    const error = this.remotes.get(host)!.error;
    if (!error) return;
    this.remotes.delete(host);
    throw new Error(`Cannot connect to ${host}:\n${error}`);
  }

  /** The ssh hosts as the Checkouts tab lists them: the connected ones first, then the rest this machine knows. */
  sshHosts(connected: string[], configured: string[]): SshHost[] {
    return [...new Set([...connected, ...configured])].map((host) => {
      const remote = connected.includes(host) ? this.remotes.get(host) : undefined;
      return {
        host,
        connected: connected.includes(host),
        clones: remote ? [...remote.index.values()].reduce((n, clones) => n + clones.length, 0) : 0,
        error: remote?.error ?? null,
      };
    });
  }

  /** Stop walking `host`, and forget what was found there. */
  disconnectHost(host: string): void {
    this.remotes.delete(host);
    for (const row of this.rows.values()) {
      if (row.clones) row.clones = row.clones.filter((clone) => parseCloneAddr(clone.path).host !== host);
    }
  }

  /** The successful walks among `hosts`. */
  private walks(hosts: string[]): Remote[] {
    return hosts.map((host) => this.remotes.get(host)).filter((remote): remote is Remote => !!remote && !remote.error);
  }

  /** A command is about to run at `addr`: refuse a host nobody connected to, whatever a URL says. */
  private requireConnected(addr: string): void {
    const { host } = parseCloneAddr(addr);
    if (host && !this.remotes.has(host)) throw new Error(`Not connected to ssh host ${host}. Reload the page.`);
  }

  /** The clones the walks found — here, and on each of `hosts` — as dashboard rows. */
  checkoutRows(hosts: string[]): DashItem[] {
    const rows: DashItem[] = [];
    const walks = this.walks(hosts);
    const places = [{ host: null as string | null, home: homedir(), index: this.clones }, ...walks];
    for (const { host, home, index } of places) for (const [repo, clones] of index) {
      for (const clone of clones) {
        const path = parseCloneAddr(clone.path).path;
        const homePath = path.startsWith(home) ? '~' + path.slice(home.length) : path;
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
          _checkoutDisplayPath: host ? `${host}:${homePath}` : homePath,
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
    const walk = Promise.all([buildCloneIndex(), this.walkRemotes()])
      .then(([clones]) => { this.clones = clones; })
      .finally(() => { this.loading.delete('clones'); });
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
      .then(
        (ai) => { item.ai = ai; delete item.aiFailed; this.deepen(item, ai); this.feed.note(key, item, ai, this.username); return ai; },
        (err: unknown) => { item.aiFailed = true; throw err; },
      )
      .finally(() => { this.judging.delete(key); });
    this.judging.set(key, run);
    return run;
  }

  /** A clone with `branch` checked out: on this machine if there is one, otherwise on an ssh host. */
  private cloneOn(repo: string, branch: string): Clone | undefined {
    const indexes = [this.clones, ...this.walks(this.allHosts).map((walk) => walk.index)];
    for (const index of indexes) {
      const clone = index.get(repo.toLowerCase())?.find((entry) => entry.currentBranch === branch);
      if (clone) return clone;
    }
    return undefined;
  }

  /**
   * A PR that is checked out somewhere gets a second, in-depth opinion: opus,
   * run inside that checkout (deep-judge.ts). It takes minutes, so the haiku
   * verdict lands first and this one replaces its status when it arrives.
   *
   * One per PR, not per row: the PR's own row and the checkout's row are the
   * same PR, and ask the same question.
   */
  private deepen(item: DashItem, ai: AiVerdict): void {
    if (!DEEP_JUDGE || item.isIssue || !item.html_url || !ai.branch) return;
    const clone = this.cloneOn(item.repo, ai.branch);
    if (!clone) return;
    const url = item.html_url;
    const key = deepKey(item, ai, clone);
    const known = this.deeps.get(url);
    if (known?.key === key) {
      if (known.state === 'ready') applyDeep(ai, known.verdict!);
      return;
    }
    const deep: Deep = {
      key, clone: clone.path, repo: item.repo, number: item.number, title: item.title,
      state: 'running', verdict: known?.verdict ?? null, error: '',
    };
    this.deeps.set(url, deep);
    const lane = this.deepTurn++ % DEEP_LANES;
    this.deepLanes[lane] = this.deepLanes[lane]!
      .then(() => deepJudge(key, ai, clone, this.username))
      .then(
        (verdict) => {
          deep.verdict = verdict;
          deep.state = 'ready';
          // Superseded while it ran: the newer question's answer is the one to show.
          if (this.deeps.get(url) !== deep) return;
          for (const row of this.rows.values()) if (row.html_url === url && row.ai) applyDeep(row.ai, verdict);
        },
        (err: Error) => {
          deep.state = 'failed';
          deep.error = err.message;
          console.error(`in-depth judgement failed for ${item.repo}#${item.number}:`, err.message);
        },
      );
  }

  /** The TODO panel: every PR the in-depth judge has been asked about, the ones with an answer first. */
  todos(): Todo[] {
    const order: Todo['state'][] = ['ready', 'running', 'failed'];
    return [...this.deeps.entries()]
      .map(([url, deep]): Todo => ({
        url, repo: deep.repo, number: deep.number, title: deep.title, clone: deep.clone, state: deep.state, error: deep.error,
        statusText: deep.verdict?.statusText ?? '', statusClass: deep.verdict?.statusClass ?? '', steps: deep.verdict?.nextSteps ?? [],
      }))
      .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.repo.localeCompare(b.repo) || a.number - b.number);
  }

  /**
   * A prompt was edited: every verdict it produced is now the answer to a
   * question nobody asks any more. Drop them and judge again — the cache is
   * keyed on the prompt, so only the rows this prompt is behind cost anything.
   */
  promptChanged(id: PromptId): void {
    const deep = id === 'deepJudge' || id === 'nextSteps';
    for (const row of this.rows.values()) {
      if (deep ? this.deeps.has(row.html_url) : promptIdFor(row) === id) delete row.ai;
    }
    void this.sweep().catch(reportFailure);
  }

  /** judge() for a row someone is looking at: the sweep stands down until it lands. */
  judgeLive(item: DashItem): Promise<AiVerdict> {
    this.live++;
    return this.judge(item).finally(() => { this.live--; });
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
    for (const row of this.checkoutRows(this.allHosts)) if (!row._checkoutSkipAI) rows.set(rowKey(row), row);
    for (const period of this.lists.keys()) {
      const { prs, issues, correspondence } = this.sections(period);
      for (const row of [...prs, ...issues, ...correspondence]) rows.set(rowKey(row), row);
    }
    const due = [...rows.values()]
      // Running checks on my PR finish within minutes, and the feed owes me the result.
      .filter((row) => !row.ai || Date.now() - row.ai.at > VERDICT_TTL_MS || (row.section === 'mine' && row.ai.ci === 'pending'))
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

  /** The clones of a row's repo — here and on `hosts` — measured against its PR's branch. */
  scan(item: DashItem, hosts: string[]): Promise<Scan> {
    return scanForClones(
      item.repo,
      item.isIssue ? null : (item.ai?.branch || null),
      item.isIssue ? null : (item.ai?.headRefOid ?? null),
      this.clones,
      this.walks(hosts),
    );
  }

  /** The picker's scan: a fresh walk first, because the user is about to act on what it shows. */
  async picker(item: DashItem, hosts: string[]): Promise<Scan> {
    await this.rescanClones();
    return this.scan(item, hosts);
  }

  /**
   * The background scan behind one row: is its PR checked out somewhere it
   * can be used directly? Only a clone actually on the branch and not behind
   * it qualifies; anything else needs the picker.
   *
   * ALL of them, not the first: a PR checked out in two clones gets two lines
   * on its row, on every page load.
   *
   * Serialized: every row fires its own scan as soon as its branch lands, so
   * without this a page of 32 rows starts 32 concurrent git walks.
   */
  async scanRow(item: DashItem, hosts: string[]): Promise<RowClone[]> {
    const run = this.scanQueue.then(() => this.scan(item, hosts));
    // The queue only sequences; a failure is still the caller's, through `run`.
    this.scanQueue = run.then(() => undefined, () => undefined);
    const scan = await run;
    item.clones = scan.clones.filter(usable);
    return item.clones;
  }

  /** Open a terminal with claude on the row: a checkout hands over its diff, anything else the AI's context. */
  async chat(item: DashItem, clonePath: string): Promise<void> {
    if (item.section === 'checkout') {
      const path = clonePath || item._checkoutPath!;
      const { branch, against, diff } = await branchDiff(path);
      await launchChat({
        prompt: `## Diff against ${against} (merge-base)\n\n\`\`\`diff\n${diff}\n\`\`\``,
        url: '',
        repo: item.repo,
        number: 0,
        title: `${branch} in ${item.repo.split('/').pop()}`,
        isIssue: false,
        branch,
        aiStatus: '',
        action: 'chat-here',
        clonePath: path,
      });
      return;
    }
    await launchChat({
      prompt: item.ai?.chatContext || '',
      url: item.html_url,
      repo: item.repo,
      number: item.number,
      title: item.title,
      isIssue: item.isIssue,
      branch: item.ai?.branch || '',
      aiStatus: item.ai?.statusText || '',
      action: 'chat-here',
      clonePath,
    });
  }

  /** Clone the row's repo to `clonePath`, check its branch out, and open a terminal there. */
  async clone(item: DashItem, clonePath: string): Promise<void> {
    await launchChat({
      prompt: item.ai?.chatContext || '',
      url: item.html_url,
      repo: item.repo,
      number: item.number,
      title: item.title,
      isIssue: item.isIssue,
      branch: item.ai?.branch || '',
      aiStatus: item.ai?.statusText || '',
      action: 'clone',
      clonePath,
    });
    item.clones = [...(item.clones ?? []).filter((c) => c.path !== clonePath), { path: clonePath, dirty: false, changedFiles: [], divergeStatus: null }];
  }

  openIde(cmd: string, clonePath: string): void {
    const ide = this.ides.find((entry) => entry.cmd === cmd);
    if (!ide) throw new Error(`IDE "${cmd}" not found.`);
    if (!clonePath) throw new Error('No clone path provided.');
    this.requireConnected(clonePath);
    spawn(ide.cmd, ideArgs(ide, clonePath), { stdio: 'ignore', detached: true }).unref();
  }

  /**
   * Check the PR's branch out in a clone, or pull it, then say what the clone
   * looks like now. `dryRun` performs every step EXCEPT the two that move a
   * working tree — the bargain the A/B suite strikes, see /api/repo-sync.
   */
  async sync(item: DashItem, action: string, clonePath: string, branch: string, dryRun: boolean, hosts: string[]): Promise<SyncResult> {
    if (!clonePath) throw new Error('No clone path.');
    this.requireConnected(clonePath);
    if (action === 'checkout' && branch) {
      if (!dryRun) {
        await runIn(clonePath, 'git', ['fetch', 'origin']);
        await runIn(clonePath, 'git', ['checkout', branch]);
      }
    } else if (action === 'pull' && branch) {
      if (!dryRun) {
        await runIn(clonePath, 'git', ['fetch', 'origin', branch]);
        // No catch on either. An empty SHA does not make checkDivergence report
        // trouble — its first line returns null when a head is missing, and null
        // is not 'diverged', so a swallowed failure here does not fail safe: it
        // DELETES the guard and the pull this branch exists to prevent goes
        // ahead, with no dialog. Let it throw.
        const localHead = (await runIn(clonePath, 'git', ['rev-parse', `refs/heads/${branch}`])).trim();
        const remoteHead = (await runIn(clonePath, 'git', ['rev-parse', `refs/remotes/origin/${branch}`])).trim();
        if (await checkDivergence(clonePath, localHead, remoteHead) === 'diverged') {
          // The picker reopens on the refreshed walk: the row now reads
          // "diverged — resolve manually".
          await this.rescanClones();
          return { diverged: true };
        }
        await runIn(clonePath, 'git', ['pull', 'origin', branch]);
      }
    } else {
      throw new Error(`Unknown sync action: ${action}`);
    }
    await this.rescanClones();
    // The clone as the refreshed walk now sees it, for its dirty state. Its
    // divergence is deliberately NOT read back: the sync just succeeded, so
    // this clone is on the branch and level with it, which is exactly the
    // "clean" the old dashboard draws here.
    //
    // It JOINS the row's other clones instead of replacing them: the PR is
    // still checked out wherever it was before this sync.
    const scan = await this.scan(item, hosts);
    const seen = scan.clones.find((c) => c.path === clonePath);
    const synced: RowClone = { path: clonePath, dirty: seen?.dirty ?? false, changedFiles: seen?.changedFiles ?? [], divergeStatus: null };
    item.clones = [...scan.clones.filter((c) => usable(c) && c.path !== clonePath), synced];
    return { diverged: false };
  }
}

// A background pass that fails must not take the process with it; the lists
// simply stay as they were until the next tick.
function reportFailure(err: Error): void {
  console.error('github-service: background refresh failed —', err.message);
}

export const githubService = new GithubService();
