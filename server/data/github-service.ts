// Everything that shells out to gh lives behind this module. No request ever
// waits on a CLI call unless the process has only just started.
//
// Two refresh tiers run the SAME nine calls; the only difference is the `since`
// handed to the four correspondence queries. "fresh" (every 15 min) uses a
// FRESH_WINDOW_DAYS window, "full" (every 2 hours) the user's selected period.
// So fresh is not the cheap tier, it is the NARROW one, and merging the two is
// only meaningful for the four windowed lists — see OPEN_KEYS / WINDOWED_KEYS.

import { randomUUID } from 'node:crypto';
import { gh, daysSince } from '../lib/helpers.ts';
import { buildCloneIndex } from './repo-scan.ts';
import { computeItemStatus, type ComputedStatus } from './ai-status.ts';
import { homedir } from 'node:os';
import type { CloneIndex, DashItem, DashboardModel, DivergeStatus, GithubItem, Section } from '../../shared/types.ts';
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

/**
 * An item's tier is decided by how long ago IT was updated, not by when we last
 * looked at it: something touched an hour ago is worth re-checking every 15
 * minutes, something untouched for a month is not. Applies to AI statuses too —
 * the AI answer for an item nobody has touched cannot have changed either.
 */
const TIERS = [
  { maxAgeDays: 3, everyMs: 15 * 60 * 1000 },
  { maxAgeDays: 7, everyMs: 2 * 60 * 60 * 1000 },
  { maxAgeDays: Infinity, everyMs: 24 * 60 * 60 * 1000 },
] as const;

function tierFor(updatedAt: string) {
  const ageDays = (Date.now() - new Date(updatedAt).getTime()) / 86_400_000;
  return TIERS.find((t) => ageDays < t.maxAgeDays) ?? TIERS[TIERS.length - 1]!;
}

const FRESH_WINDOW_DAYS = TIERS[0].maxAgeDays;
const FRESH_INTERVAL_MS = TIERS[0].everyMs;

/**
 * DISCOVERY — which PRs and issues exist at all — refreshes every 15 minutes,
 * independently of the per-item tiers.
 *
 * Deliberately not tiered: an item's tier is decided by ITS updated_at, and a
 * PR that does not exist in our lists yet has no updated_at to tier by.
 */
const DISCOVERY_INTERVAL_MS = 15 * 60 * 1000;

/** A checkout on one of these has no PR to summarise, so it skips the AI pass. */
const DEFAULT_BRANCHES = ['main', 'master', 'develop', 'development'];

/** How many snapshots to keep addressable for pages that are still open. */
const SNAPSHOT_HISTORY = 32;

/**
 * Matched to the stream's, not held below it.
 *
 * Started at 4 to "leave headroom for a live page", which had it backwards: the
 * whole point of prefetching is that there are no live per-row requests left to
 * leave room for. Measured at 4 on a cold container — 149 gh calls in 5 minutes,
 * enough for the PRs and issues and nothing else, so correspondence and
 * checkouts were still saying "loading" when a visitor arrived.
 *
 * The host proxy caps claude at 16 across both containers regardless, so this
 * cannot run away.
 */
const AI_PREFETCH_CONCURRENCY = 8;

/**
 * How many AI streams are actively draining rows right now.
 *
 * Prefetch YIELDS to live demand. Both the prefetch sweep and the stream run 8
 * concurrent claude calls, so a page being served could put 16 in flight at
 * once through a single host proxy — and the rows a human (or a test) is
 * actually waiting on would queue behind a background sweep nobody is watching.
 *
 * Measured before this existed: 6 rows finished in 600s and 13 never started,
 * on the experiment side only, because the control side is pinned to a build
 * with no prefetch and therefore never competed with itself.
 */
let liveAiDemand = 0;
export function beginLiveAi(): void { liveAiDemand++; }
export function endLiveAi(): void { liveAiDemand = Math.max(0, liveAiDemand - 1); }
const idle = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const isoDaysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

/** One row the AI judged too trivial to keep on screen. */
export interface AutoArchiveDecision {
  url: string;
  title: string;
  lastCommentAt: string | null;
  updatedAt: string | null;
}

export interface Lists {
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
 * state-bounded (`state:open`) and ignore it, so a fresh pass re-runs them in
 * full.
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

/** Later wins on a URL collision, so a fresh pass supersedes the full one. */
function mergeByUrl(older: GithubItem[], newer: GithubItem[]): GithubItem[] {
  const byUrl = new Map(older.map((item) => [item.html_url, item] as const));
  for (const item of newer) byUrl.set(item.html_url, item);
  return [...byUrl.values()];
}

// The four state:open queries ignore `since`, so a fresh pass already returns
// the complete current set — take it whole. Unioning it with the older full pass
// would resurrect PRs that have since been merged or closed.
const OPEN_KEYS = ['myPRs', 'reviewPRs', 'assignedIssues', 'createdIssues'] as const satisfies readonly (keyof Lists)[];
// Window-bounded, so a fresh pass sees only the last FRESH_WINDOW_DAYS and the
// full pass still owns everything older. Here the union is the point.
//
// ONE KNOWN EXCEPTION, `mentionedIssues`: alone among these it also carries
// `state:open` (github-api.ts), so an issue closed inside the window is DROPPED
// by the fresh pass rather than updated, and the union keeps the full pass's
// stale open row until the next full refresh. Not fixed here: removing
// `state:open` would start rendering closed issues, and that mapper does not
// carry `state` at all, so they would appear with nothing marking them closed.
const WINDOWED_KEYS = ['mentionedPRs', 'mentionedIssues', 'commentedPRs', 'commentedIssues'] as const satisfies readonly (keyof Lists)[];

function mergeLists(full: Lists, fresh: Lists | null): Lists {
  if (!fresh) return full;
  const merged: Lists = { ...full, username: fresh.username || full.username };
  for (const key of OPEN_KEYS) merged[key] = fresh[key];
  for (const key of WINDOWED_KEYS) merged[key] = mergeByUrl(full[key], fresh[key]);
  return merged;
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

export class GithubService {
  /** One full pass per `since`. The period selector changes `since`, and a
   *  single slot would let one page's period invalidate every other page's. */
  bySince = new Map<string, Lists>();
  /** The last fresh pass, merged over whichever window is being read. */
  fresh: Lists | null = null;
  clones: CloneIndex | null = null;
  /** When the newest full pass landed. The footer reports this, not the render time. */
  fetchedAt: number | null = null;
  snapshots = new Map<string, DashItem[]>();
  timers: NodeJS.Timeout[] = [];
  inFlight = new Map<string, Promise<void>>();
  clonesInFlight: Promise<CloneIndex> | null = null;
  /**
   * By URL and not object identity: toSections() SPREADS every item on each
   * model() call, so anything written onto a DashItem is discarded next render.
   * The url is the identity the windowed lists already merge on.
   */
  aiByUrl = new Map<string, ComputedStatus>();

  /**
   * Every auto-archive decision the AI has made, by URL.
   *
   * The AI answers `autoArchive: true` for an item whose involvement is
   * trivial, and the row then disappears. The STREAM has always acted on that;
   * the background pass computed the same flag and dropped it, so control hid
   * rows experiment still showed.
   *
   * A decision is held here rather than written straight to disk because the
   * service has no request context, and so cannot know WHICH data directory a
   * page will read: an A/B run's `?test_run_id` directory starts empty. The
   * request path materialises these into whatever directory it resolved — see
   * applyAutoArchive() in server.ts.
   */
  autoArchived = new Map<string, AutoArchiveDecision>();

  /**
   * The stable identity of a row, for the prefetch cache.
   *
   * NOT just html_url, for two independent reasons.
   *
   * A Checkouts row is built with `html_url: ''` and only acquires one once its
   * PR is discovered, so keying every checkout row by the empty string collides
   * them all onto one entry. Its clone path is what actually identifies it, and
   * does not change when a PR turns up.
   *
   * And the SECTION is part of the identity, because it is part of the prompt:
   * buildPromptForIssue writes "Assigned to me" / "Created by me" / "I
   * commented on this issue" from item.section, and one issue can sit in
   * several sections at once. Keying on the URL alone deduped those into a
   * single claude call and then reused that one answer for every section — so
   * the row that control described as "Waiting on @Romex91: Review and close"
   * read "Action needed by @Romex91: Fill in issue details" here. Both answers
   * are real and cached; they are answers to two different questions.
   */
  static keyFor(item: DashItem): string {
    return `${item.section ?? ''}\u0000${GithubService.identityOf(item)}`;
  }

  /** The half of keyFor that says WHICH row this is; empty means "not a row". */
  static identityOf(item: DashItem): string {
    return item.html_url || item._checkoutPath || '';
  }
  /** When each url's status was last computed, for the age tiers. */
  aiCheckedAt = new Map<string, number>();

  /**
   * The `days` each held status was computed with.
   *
   * The prompt carries "Days since last update: N", so the answer QUOTES that
   * number back — "no discussion for 18 days". The tiers refresh an item older
   * than a week only daily, so once midnight moves the count the cached answer
   * still says yesterday's number, while a dashboard that judges on demand says
   * today's. That is not a stale-cache nicety: it is the whole of the A/B
   * divergence on Correspondence, Issues and Collapse — one side reading "17
   * days ago" against the other's "18 days", every run, until the tier expires.
   */
  aiJudgedDays = new Map<string, number>();


  /**
   * Begin prefetching. The returned promise settles with the first full pass —
   * but the caller must NOT gate the port on it, or a broken `gh` becomes a dead
   * port instead of a rendered error. See the bottom of server.ts.
   *
   * The timers are armed BEFORE that pass, so a `gh` broken at boot does not
   * also leave the service with no refresh once it recovers.
   */
  async start(since: string): Promise<void> {
    this.timers.push(
      setInterval(() => this.refreshFresh().catch(reportRefreshFailure), FRESH_INTERVAL_MS),
      setInterval(() => this.sweepAi().catch(reportRefreshFailure), TIERS[0].everyMs),
      setInterval(() => this.refreshAll().catch(reportRefreshFailure), DISCOVERY_INTERVAL_MS),
    );
    // Nothing should keep the process alive on the timers' account.
    for (const timer of this.timers) timer.unref?.();
    await this.refreshFull(since);
    // Fire the first AI sweep as soon as there are lists to sweep, rather than
    // making the first visitor wait a full tier. Deliberately NOT awaited: the
    // port must open on the list data, and a slow AI pass must not hold it shut.
    void this.sweepAi().catch(reportRefreshFailure);
  }

  stop(): void {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
  }

  /**
   * Coalesced PER WINDOW: two pages wanting the same period share one pass, but
   * a period change is never handed the pass it is replacing.
   */
  refreshFull(since: string): Promise<void> {
    const running = this.inFlight.get(since);
    if (running) return running;
    const pass = (async () => {
      // The clone walk is the slowest thing here and independent of the gh
      // queries, so it rides along rather than blocking a request later.
      const [lists, clones] = await Promise.all([fetchLists(since), buildCloneIndex()]);
      this.bySince.set(since, lists);
      this.clones = clones;
      // The full pass is the OLDEST data in a merged view, so the footer never
      // claims more freshness than the page actually has.
      this.fetchedAt = Date.now();
      // The fresh half was merged against the previous full pass; drop it
      // rather than let it shadow newer data.
      this.fresh = null;
    })();
    const tracked = pass.finally(() => { this.inFlight.delete(since); });
    this.inFlight.set(since, tracked);
    return tracked;
  }

  /**
   * Refresh every window a page has asked for, SEQUENTIALLY. One pass is 8
   * search queries and `gh` allows 30 a minute, so refreshing four cached
   * windows at once would spend the budget in a burst and 403 the lot.
   */
  async refreshAll(): Promise<void> {
    for (const since of [...this.bySince.keys()]) await this.refreshFull(since);
  }

  async refreshFresh(): Promise<void> {
    if (!this.bySince.size) return;
    this.fresh = await fetchLists(isoDaysAgo(FRESH_WINDOW_DAYS));
  }

  /**
   * Not an optimisation — it is what makes the repo picker usable under load.
   * buildCloneIndex() spawns one `git status --porcelain` per clone, 32 of them
   * here, and every picker click asks for a rescan. Uncoalesced, an A/B suite
   * opening the picker on both sides at once turns 32 spawns into hundreds, the
   * scan outruns the dialog's 30s budget, and the test fails as a timeout with
   * nothing to point at.
   */
  refreshClones(): Promise<CloneIndex> {
    if (this.clonesInFlight) return this.clonesInFlight;
    const walk = buildCloneIndex().then((clones) => {
      this.clones = clones;
      return clones;
    });
    this.clonesInFlight = walk.finally(() => { this.clonesInFlight = null; });
    return this.clonesInFlight;
  }

  /**
   * The clones the scan found, as dashboard rows.
   *
   * Lives HERE and not in the renderer because it is derived entirely from the
   * service's own clone index — and because a row the service cannot see is a
   * row it can never prefetch, which is exactly why Checkouts was the one
   * section that always said "loading".
   */
  checkoutRows(home: string): DashItem[] {
    const cloneIdx = this.clones;
    if (!cloneIdx) return [];
    const isDefaultBranch = new Set(DEFAULT_BRANCHES);
    const rows: DashItem[] = [];
    for (const [repo, clones] of cloneIdx) {
      for (const clone of clones) {
        const skipAI = !clone.currentBranch || isDefaultBranch.has(clone.currentBranch);
        rows.push({
          repo,
          title: '',
          html_url: '',
          number: 0,
          updated_at: new Date().toISOString(),
          section: 'checkout' as Section,
          days: 0,
          isIssue: false,
          _checkoutPath: clone.path,
          _checkoutDisplayPath: clone.path.startsWith(home) ? '~' + clone.path.slice(home.length) : clone.path,
          _checkoutBranch: clone.currentBranch,
          _checkoutDirty: clone.dirty,
          _checkoutChangedFiles: clone.changedFiles.length,
          _checkoutSkipAI: skipAI,
          // ahead/behind/diverged ONLY for a row that gets a status at all.
          // The old dashboard derives those inside its AI stream, which never
          // runs for a default-branch checkout — so such a row shows no diverge
          // chip there, however far behind origin it is. Surfacing the index's
          // answer for every clone put a "behind remote" chip on rows that have
          // never carried one.
          _checkoutDivergeStatus: (!clone.trackingHead ? 'no-remote'
            : clone.localHead === clone.trackingHead ? 'synced'
            : skipAI ? null
            : clone.divergeStatus) as DivergeStatus | null,
        });
      }
    }
    // Decorated HERE and not in model(): these rows never pass through it, which
    // is why Checkouts stayed "loading" while its statuses sat in the cache.
    for (const row of rows) {
      const ai = this.aiByUrl.get(GithubService.keyFor(row));
      if (!ai) continue;
      row.aiStatus = ai.statusText;
      row.aiStatusClass = ai.statusClass;
      row.aiLog = ai.log;
      // The failing checks too: a Checkouts row has a CI column like any other,
      // and the old dashboard fills it from the same pr-details the branch
      // comes from. Leaving it undecorated dropped the failing-check chip that
      // control renders there.
      row.aiBranch = ai.branch;
      row.aiFailing = ai.failing;
      // Re-apply the PR the prefetch discovered. These rows are rebuilt from the
      // clone index on every render, so without this the row keeps only its
      // path and loses the number, title, state badge and age — one line per
      // row, and the tab renders ~157px shorter than control.
      const pr = ai.discoveredPr;
      if (!pr) continue;
      row.title = pr.title;
      row.html_url = pr.html_url;
      row.number = pr.number;
      row.state = pr.state;
      row.updated_at = pr.updated_at;
      row.days = pr.days;
      row._checkoutPRDiscovered = true;
    }
    rows.sort((a, b) => a.repo.localeCompare(b.repo) || a._checkoutPath!.localeCompare(b._checkoutPath!));
    return rows;
  }

  /**
   * Runs on the FASTEST tier's cadence and lets prefetchAi's per-item due-check
   * throttle the rest. Three timers would have to agree about which item belongs
   * to which tier; one sweep plus a per-item rule cannot disagree.
   */
  async sweepAi(): Promise<void> {
    // EVERY window, not an arbitrary one. bySince is keyed by the period the
    // page asked for, and a mention that falls inside one window may be absent
    // from another — sweeping only the first left the renderer's own items
    // uncomputed, which looked exactly like a slow sweep.
    const items: DashItem[] = [...this.checkoutRows(homedir())];
    for (const full of this.bySince.values()) {
      const sections = toSections(dedupe(mergeLists(full, this.fresh)));
      items.push(...sections.prs, ...sections.issues, ...sections.correspondence);
    }
    const seen = new Set<string>();
    const unique = items.filter((i) => {
      const k = GithubService.keyFor(i);
      // identityOf, not the whole key: keyFor always has a section prefix, so
      // `!k` stopped rejecting the rows that have no identity at all.
      if (!GithubService.identityOf(i) || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const sections = { prs: unique, issues: [] as DashItem[], correspondence: [] as DashItem[] };
    await this.prefetchAi(sections.prs, [...this.bySince.values()][0]?.username ?? '');
  }

  async prefetchAi(items: DashItem[], username: string): Promise<void> {
    const due = (item: DashItem) => {
      const key = GithubService.keyFor(item);
      // A changed day count changes the PROMPT, so the held answer is answering
      // a question nobody is asking any more. Re-judge regardless of the tier.
      const judgedDays = this.aiJudgedDays.get(key);
      if (judgedDays !== undefined && judgedDays !== item.days) return true;
      const last = this.aiCheckedAt.get(key) ?? 0;
      return Date.now() - last >= tierFor(item.updated_at).everyMs;
    };
    // FRESHEST FIRST, across all sections rather than in section order.
    //
    // The sweep used to walk prs, then issues, then correspondence, then
    // checkouts — so the last two were systematically the ones still saying
    // "loading" when a visitor arrived, however long the sweep had been running.
    // Measured: after 5 minutes on a cold container, every PR and issue was done
    // and all 24 correspondence rows were untouched.
    const targets = items
      .filter((i) => due(i))
      .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < targets.length) {
        // Stand down while a stream is serving rows someone is looking at.
        while (liveAiDemand > 0) await idle(500);
        const item = targets[next++]!;
        // Failures are per-item and logged, never thrown: one unreachable repo
        // must not abandon the rest of the pass, and a row left without a
        // prefetched status falls back to the live stream.
        // BEFORE the call: computeItemStatus rewrites item.html_url when a
        // checkout row discovers its PR, and the renderer rebuilds that row with
        // an empty url, so a key taken afterwards can never be found again.
        const key = GithubService.keyFor(item);
        // Same reason, one field further: the auto-archive map is keyed by the
        // item's GitHub URL, and computeItemStatus can leave item.html_url
        // empty. Reading it afterwards silently dropped 10 of 11 decisions —
        // the row stayed on screen and the sweep looked like it had simply not
        // judged it yet.
        const archive = { url: item.html_url, title: item.title, updatedAt: item.updated_at };
        const identity = GithubService.identityOf(item);
        const status = await computeItemStatus(item, username)
          .catch((err: Error) => {
            console.error(`prefetch AI failed for ${item.repo}#${item.number}:`, err.message);
            return null;
          });
        // Stamp the check even on failure, so one unreachable repo cannot be
        // retried on every single pass.
        if (!identity) continue;
        this.aiCheckedAt.set(key, Date.now());
        this.aiJudgedDays.set(key, item.days);
        if (status) {
          this.aiByUrl.set(key, status);
          if (status.autoArchive && archive.url) {
            this.autoArchived.set(archive.url, { ...archive, lastCommentAt: status.lastCommentAt });
          }
        }
      }
    };
    await Promise.all(Array.from({ length: AI_PREFETCH_CONCURRENCY }, worker));
    if (targets.length > 0) {
      console.log(`AI prefetch: ${targets.length} judged, ${this.aiByUrl.size} statuses held, ${this.autoArchived.size} auto-archived`);
    }
  }

  /** No CLI calls and no waiting, unless this is a period never fetched before. */
  async model(since: string): Promise<DashboardModel> {
    if (!this.bySince.has(since)) await this.refreshFull(since);
    const full = this.bySince.get(since);
    const fetchedAt = this.fetchedAt;
    // Both are set by the same pass, so either both landed or the refresh threw.
    // Saying so beats rendering a page stamped with the epoch.
    if (!full || fetchedAt === null) {
      throw new Error(`github-service: no data for since=${since}; the refresh did not complete`);
    }
    const lists = mergeLists(full, this.fresh);
    const sections = toSections(dedupe(lists));
    // Paint on what the background pass already computed: a row with a status
    // renders finished on first paint, one without falls back to the live stream.
    for (const list of [sections.prs, sections.issues, sections.correspondence]) {
      for (const item of list) {
        const key = GithubService.keyFor(item);
        const ai = this.aiByUrl.get(key);
        if (!ai) continue;
        // Refuse a status computed against a DIFFERENT day count. The prompt
        // carries "Days since last update: N" and the answer quotes it, so once
        // midnight moves N the held answer describes a different question. The
        // sweep re-judges on its own schedule; until it does, serving nothing is
        // right — the row falls back to the live stream and is judged against
        // today's number, which is what a dashboard without a prefetch does.
        if (this.aiJudgedDays.get(key) !== item.days) continue;
        item.aiStatus = ai.statusText;
        item.aiStatusClass = ai.statusClass;
        item.aiCorrespondence = ai.correspondence;
        item.aiLog = ai.log;
        item.aiLastCommentAt = ai.lastCommentAt;
        item.aiBranch = ai.branch;
        item.aiFailing = ai.failing;
      }
    }
    return { username: lists.username, fetchedAt, ...sections };
  }

  /**
   * Remember `items` under a fresh id. A page quotes the id back on later calls
   * so an index still refers to the row it rendered, however far the service
   * has moved on.
   *
   * The id MUST be unguessable across restarts, not a counter. A counter restarts
   * at 1 with an empty map, so a tab left open across a restart quotes an id the
   * new process hands to somebody else — and /api/chat resolves its row by that
   * id and then has launchChat() run `git checkout` in the clone. A stale tab
   * would act on a different PR's row with nothing reported: a counter turns the
   * loud "Reload the page" a random id gave into a silent wrong action.
   */
  rememberSnapshot(items: DashItem[]): string {
    const id = randomUUID();
    this.snapshots.set(id, items);
    while (this.snapshots.size > SNAPSHOT_HISTORY) {
      const oldest = this.snapshots.keys().next().value;
      if (oldest === undefined) break;
      this.snapshots.delete(oldest);
    }
    return id;
  }

  itemsForSnapshot(id: string): DashItem[] | null {
    return this.snapshots.get(id) ?? null;
  }
}

// A background refresh that fails must not take the process with it; the
// snapshot simply stays as it was until the next tick.
function reportRefreshFailure(err: Error): void {
  console.error('github-service: background refresh failed —', err.message);
}

export const githubService = new GithubService();
