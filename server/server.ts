import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { runCmd, todayStr, escapeHtml } from './lib/helpers.ts';
import { loadRepoColors, updateRepoColors } from './lib/repo-colors.ts';
import { githubService } from './data/github-service.ts';
import { handleAIStream } from './data/ai-status.ts';
import { buildDashboardHtml } from './render/dashboard-html.ts';
import { launchChat } from './lib/launch-chat.ts';
import { scanForClones, checkDivergence } from './data/repo-scan.ts';
import { detectIDEs } from './lib/ide-detect.ts';
import type {
  DashItem, ItemMap, PeriodValue, Section,
} from '../shared/types.ts';
import { COVERAGE, instrumentJs, assertNoInlineScripts, isVendored, stripTypes } from './lib/coverage.ts';
import {
  correspondenceRow, correspondenceTab, infoLine, inlineActions, inlineActionsCell,
  cloneBadge, cloneChips, pageQuery, correspondenceSection, type CorrespondenceCtx,
} from './render/row-render.ts';
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/node';
import { sseOnError, type Patcher } from './render/stream-patch.ts';
import { managedPopup, type ManagedKind } from './render/correspondence-view.ts';
import { repoPicker, toHomePath, type ScannedClone } from './render/repo-picker-view.ts';

// '..' not '.': this file lives in server/, and PROJECT_DIR must stay the
// repo root — DATA_DIR and the /public static route are both resolved from it.
const PROJECT_DIR = new URL('..', import.meta.url).pathname;
const PORT = process.env.PORT || 7777;
const DATA_DIR = join(PROJECT_DIR, 'data');
// The per-request state files, resolved against a directory so a test run can be
// given its own. See runDataDir().
const ARCHIVE_FILE = (dir: string) => join(dir, 'correspondence-archive.json');
const UNIMPORTANT_FILE = (dir: string) => join(dir, 'correspondence-unimportant.json');
const MARKED_IMPORTANT_FILE = (dir: string) => join(dir, 'correspondence-important.json');
const AUTO_UNARCHIVED_FILE = (dir: string) => join(dir, 'auto-unarchived.json');

// req.url is `string | undefined` on IncomingMessage; it is only undefined for
// a malformed request line, which never reaches a handler. One place to say so.
const reqUrl = (req: http.IncomingMessage) => new URL(req.url ?? '/', 'http://localhost');


// TWIN_SERVERS-only. `?test_run_id=<id>` puts this request's correspondence
// writes in data/test-runs/<id>/ instead of data/, so an A/B test can click
// ARCHIVE and "important" for real instead of depending on what the container
// happened to accumulate — and a RETRY, which passes a fresh id, starts from an
// empty directory rather than the failed attempt's leftovers. Rejected ids fall
// back to data/, so a malformed value can never escape it.
function runDataDir(req: http.IncomingMessage): string {
  return testRunId(req) ? join(DATA_DIR, 'test-runs', testRunId(req)) : DATA_DIR;
}

/**
 * Fold the background service's auto-archive decisions into `dir`.
 *
 * Control archives into whatever directory the request named, because its AI
 * stream runs inside the request. The prefetch runs outside any request, so its
 * decisions have to be materialised on the way in instead — and into EVERY
 * directory, not just data/: a `?test_run_id` directory starts empty, so
 * without this the twins disagree about which rows are hidden for the whole run
 * (`comments in PRs (10)` on control against `(19)` on experiment).
 *
 * Idempotent, and writes only when the map actually grew, so calling it on the
 * way to every data directory costs two small reads once the dir has caught up.
 */
function applyAutoArchive(dir: string, shown: Set<string>): void {
  if (githubService.autoArchived.size === 0) return;
  const before = readUnimportant(dir);
  const marked = readMarkedImportant(dir);
  let map = before;
  for (const d of githubService.autoArchived.values()) {
    // ONLY rows this page is showing. The background pass judges every item it
    // knows about, across every period; writing all of it into the directory
    // meant switching to "7 days" left the page advertising nine unimportant
    // rows it does not contain, where the old dashboard — which only ever marks
    // what it judged on the page in front of it — showed no such line.
    if (!shown.has(d.url)) continue;
    map = markUnimportantIn(map, marked, d.url, d.title, d.lastCommentAt, d.updatedAt);
  }
  if (Object.keys(map).length !== Object.keys(before).length) writeUnimportant(map, dir);
}

/** The validated `?test_run_id`, or '' for every request that is not an A/B run. */
function testRunId(req: http.IncomingMessage): string {
  if (process.env.TWIN_SERVERS !== 'true') return '';
  const id = reqUrl(req).searchParams.get('test_run_id');
  return id && /^[a-f0-9]{8}$/.test(id) ? id : '';
}

/** The query every URL this request renders has to carry back; see pageQuery(). */
function requestQuery(req: http.IncomingMessage, sid?: string): string {
  return pageQuery(sid ?? reqUrl(req).searchParams.get('sid') ?? '', testRunId(req));
}
// Same shape and the same reason as the four above: the period is the other
// thing the dashboard persists, so an A/B test that changes it needs its own
// copy or it would repoint the real dashboard's time window.
const PERIOD_FILE = (dir: string) => join(dir, 'period.json');
const VALID_PERIODS: PeriodValue[] = ['7d', '30d', '90d', 'all'];
const DEFAULT_BRANCHES = ['main', 'master', 'develop', 'development'];

function readPeriod(dir = DATA_DIR): PeriodValue {
  if (existsSync(PERIOD_FILE(dir))) {
    const val = JSON.parse(readFileSync(PERIOD_FILE(dir), 'utf8')).period;
    if (VALID_PERIODS.includes(val)) return val;
  }
  return '30d';
}

function writePeriod(val: string, dir = DATA_DIR): boolean {
  if (!(VALID_PERIODS as string[]).includes(val)) return false;
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(PERIOD_FILE(dir), JSON.stringify({ period: val }));
  return true;
}

function readArchive(dir = DATA_DIR): ItemMap {
  if (!existsSync(ARCHIVE_FILE(dir))) return {};
  const data = JSON.parse(readFileSync(ARCHIVE_FILE(dir), 'utf8'));
  // Migrate from old array format
  if (Array.isArray(data.archived)) {
    const map: ItemMap = {};
    data.archived.forEach((url: string) => { map[url] = { title: url, lastCommentAt: null }; });
    return map;
  }
  const raw = data.archived || {};
  // Migrate from old string-value format to { title, lastCommentAt }
  for (const url of Object.keys(raw)) {
    if (typeof raw[url] === 'string') raw[url] = { title: raw[url], lastCommentAt: null };
  }
  return raw;
}
function writeArchive(map: ItemMap, dir = DATA_DIR): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(ARCHIVE_FILE(dir), JSON.stringify({ archived: map }));
}

function readUnimportant(dir = DATA_DIR): ItemMap {
  if (!existsSync(UNIMPORTANT_FILE(dir))) return {};
  const data = JSON.parse(readFileSync(UNIMPORTANT_FILE(dir), 'utf8'));
  return data.items || {};
}
// Returns a new map; the caller decides whether to persist it. Pinning an item
// important wins.
function markUnimportantIn(
  map: ItemMap,
  markedImportant: string[],
  url: string,
  title: string | null,
  lastCommentAt: string | null,
  updatedAt: string | null,
): ItemMap {
  if (markedImportant.includes(url)) return map;
  return { ...map, [url]: { title: title || url, lastCommentAt: lastCommentAt || null, updatedAt: updatedAt || null } };
}

function writeUnimportant(map: ItemMap, dir = DATA_DIR): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(UNIMPORTANT_FILE(dir), JSON.stringify({ items: map }));
}

function readMarkedImportant(dir = DATA_DIR): string[] {
  if (!existsSync(MARKED_IMPORTANT_FILE(dir))) return [];
  return JSON.parse(readFileSync(MARKED_IMPORTANT_FILE(dir), 'utf8')).urls || [];
}
function writeMarkedImportant(urls: string[], dir = DATA_DIR): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(MARKED_IMPORTANT_FILE(dir), JSON.stringify({ urls }));
}

function readAutoUnarchived(dir = DATA_DIR): string[] {
  if (!existsSync(AUTO_UNARCHIVED_FILE(dir))) return [];
  return JSON.parse(readFileSync(AUTO_UNARCHIVED_FILE(dir), 'utf8')).urls || [];
}
function writeAutoUnarchived(urls: string[], dir = DATA_DIR): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(AUTO_UNARCHIVED_FILE(dir), JSON.stringify({ urls }));
}

function periodToSince(period: PeriodValue): string | null {
  if (period === 'all') return null;
  const days = { '7d': 7, '30d': 30, '90d': 90 }[period] ?? 30;
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

process.on('unhandledRejection', (reason) => console.error('Unhandled rejection:', reason));

const installedIDEs = await detectIDEs();
console.log(`Detected IDEs: ${installedIDEs.map(ide => ide.name).join(', ') || 'none'}`);

let ghVersion = 'unknown';
let claudeVersion = 'unknown';
runCmd('gh', ['--version']).then(version => { ghVersion = version.match(/\d+\.\d+\.\d+/)?.[0] || version.trim(); });
runCmd('claude', ['--version']).then(version => { claudeVersion = version.trim(); });

// A page renders against one service snapshot and quotes its id back, so `index`
// still names the row it rendered after a background refresh moved the list on.
function itemsForRequest(req: http.IncomingMessage): DashItem[] | null {
  const id = reqUrl(req).searchParams.get('sid');
  return id ? githubService.itemsForSnapshot(id) : null;
}

// For the POST routes, which run inside handlePost and so turn a throw into a
// 500 with { error } that the frontend banner already surfaces.
function requireItems(req: http.IncomingMessage): DashItem[] {
  const items = itemsForRequest(req);
  if (!items) {
    const id = reqUrl(req).searchParams.get('sid');
    throw new Error(`No PR data for sid=${id ?? '(none)'}. Reload the page.`);
  }
  return items;
}

let ghUsername: string | null = null;
// One entry per open /api/ai-stream connection, keyed by the stream id the page
// generates and sends as ?sid=. This was once a single module-level callback, so
// a second page opening a stream overwrote the first: that page's
// /api/ai-enqueue was routed into the second page's stream and it waited forever
// for ai-done events nobody would generate, and any page closing nulled it for
// everyone. Harmless with one browser tab; fatal for parallel tests.
const aiStreams = new Map<string, AiStreamCallback>();
/** What an open SSE connection hands back to the enqueue routes. */
type AiStreamCallback = (indices: number[]) => void;

/**
 * Rows that asked for their AI status before their stream finished registering.
 *
 * A row enqueues itself the moment it scrolls into view
 * (`data-on-intersect__once` in row-render.ts), and the page opens its stream in
 * a separate request, so the first few rows routinely arrive first. Holding the
 * indices HERE for the few ms until the stream registers is the whole fix.
 *
 * Keyed by sid and dropped when the stream opens or the snapshot is unknown, so
 * a bogus sid still fails loudly rather than filling this quietly.
 */
const pendingEnqueues = new Map<string, Set<number>>();

/**
 * Run the AI status for a row the server just un-hid.
 *
 * A hidden row never intersects, so it never enqueued itself; restoring it makes
 * it visible and the patched-in `data-on-intersect__once` would fire — but only
 * if Datastar re-applies the attribute, which depends on whether the morph
 * reused the node. Doing it here makes it certain. handleAIStream dedupes by
 * index, so the belt and the braces cost nothing.
 */
function enqueueByUrl(req: http.IncomingMessage, url: string): void {
  const items = itemsForRequest(req);
  if (!items) return;
  const index = items.findIndex((item) => item.html_url === url);
  if (index >= 0) enqueueFor(reqUrl(req).searchParams.get('sid') ?? '', [index]);
}

function enqueueFor(sid: string, indices: number[]): void {
  const enqueue = aiStreams.get(sid);
  if (enqueue) { enqueue(indices); return; }
  const waiting = pendingEnqueues.get(sid) ?? new Set<number>();
  for (const index of indices) waiting.add(index);
  pendingEnqueues.set(sid, waiting);
}
let repoColorMap = loadRepoColors();
const TWIN_SERVERS = process.env.TWIN_SERVERS === 'true';


// Correspondence: the server owns the list, so it owns the markup. Archiving a
// row changes four things on screen — the row, the section heading, the
// "Correspondence (N)" tab and the "N archived" line — and when the browser
// updated all four by hand the tab count was left behind and silently froze.

/** Serializes background repo scans; see the /api/repo-scan handler. */
let scanQueue: Promise<unknown> = Promise.resolve();
/**
 * How many row scans are queued or running.
 *
 * `#scan-status` is bound to `$_scanning`, and ab-tests/shared.ts settleAi waits
 * for that element to reach an inline `display:none` before it screenshots. So
 * the signal has to describe the whole BATCH, not one request: a per-request
 * indicator falls false in the gap between one row finishing and the next row's
 * trigger arriving, and a test sampling that window screenshots a half-decorated
 * page. Only the last scan out turns it off.
 */
let scansPending = 0;

const CORRESPONDENCE_SECTIONS: Section[] = ['mentioned', 'commented-pr', 'mentioned-issue', 'commented-issue'];
const WITH_AUTHOR: Section[] = ['mentioned', 'commented-pr'];

/**
 * A finished (non-streaming) Datastar response.
 *
 * An emit that draws NOTHING is still correct and still required: `@post`
 * expects text/event-stream back, so the default no-op is the honest answer for
 * a route whose work is all server-side.
 *
 * Returns the promise rather than firing and forgetting, so a handler inside
 * handlePost can `return` it and have its rejection reach the same catch.
 */
function sendPatches(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  emit: (patch: Patcher) => void | Promise<void> = () => {},
): Promise<void> {
  // One wrapper so none of the 15 call sites can omit onError, which is a
  // process exit and not a degraded message — see sseOnError.
  //
  // The SDK calls onError and THEN ends the response, so there is still an open
  // stream to write on. `streamError` is the signal the page already reads with
  // `data-effect="$_streamError && console.error($_streamError)"`, and
  // console.error is what raises the sticky banner.
  let patcher: Patcher | null = null;
  return ServerSentEventGenerator.stream(
    req,
    res,
    (patch) => { patcher = patch; return emit(patch); },
    { onError: sseOnError(() => patcher) },
  );
}


function correspondenceCtx(dir: string): CorrespondenceCtx {
  return {
    repoColor: (repoShort: string) => repoColorMap[repoShort] || '#8b949e',
    archived: new Set(Object.keys(readArchive(dir))),
    unimportant: new Set(Object.keys(readUnimportant(dir))),
    markedImportant: new Set(readMarkedImportant(dir)),
    autoUnarchived: new Set(readAutoUnarchived(dir)),
  };
}

/** Every correspondence row plus all three counts, rebuilt from current state. */
function correspondencePatches(patch: Patcher, req: http.IncomingMessage, dir: string): void {
  const items = itemsForRequest(req);
  if (!items) return;
  const query = requestQuery(req);
  const ctx = correspondenceCtx(dir);
  // SECTION at a time, not row at a time. A section's heading states how many
  // rows it has, so archiving one has to move the heading and the list
  // together; sending the rows alone left every heading frozen at its
  // first-paint number. Same fragment the page ships with, rebuilt from current
  // state — see correspondenceSection().
  const SECTION_OF: Record<string, string> = {
    mentioned: 'mentionedPrs',
    'commented-pr': 'commentedPrs',
    'mentioned-issue': 'mentionedIssues',
    'commented-issue': 'commentedIssues',
  };
  const LABEL_OF = (key: string, n: number): string => ({
    mentionedPrs: `@${escapeHtml(ghUsername ?? '')} mentioned in PRs (${n})`,
    commentedPrs: `@${escapeHtml(ghUsername ?? '')}'s comments in PRs (${n})`,
    mentionedIssues: `@${escapeHtml(ghUsername ?? '')} mentioned in Issues (${n})`,
    commentedIssues: `@${escapeHtml(ghUsername ?? '')}'s comments in Issues (${n})`,
  }[key] ?? '');

  const rows: Record<string, string[]> = {
    mentionedPrs: [], commentedPrs: [], mentionedIssues: [], commentedIssues: [],
  };
  const shown: Record<string, number> = {
    mentionedPrs: 0, commentedPrs: 0, mentionedIssues: 0, commentedIssues: 0,
  };
  let visible = 0;
  items.forEach((item, index) => {
    if (!CORRESPONDENCE_SECTIONS.includes(item.section)) return;
    const key = SECTION_OF[item.section];
    if (!key) return;
    const hidden = ctx.archived.has(item.html_url) || ctx.unimportant.has(item.html_url);
    if (!hidden) { visible++; shown[key]! += 1; }
    rows[key]!.push(correspondenceRow(item, index, {
      includeAuthor: WITH_AUTHOR.includes(item.section),
      includeState: WITH_AUTHOR.includes(item.section),
    }, ctx, query));
  });
  for (const key of Object.keys(rows)) {
    patch.patchElements(correspondenceSection(key, LABEL_OF(key, shown[key]!), rows[key]!.join('\n')));
  }
  patch.patchElements(correspondenceTab(visible));
  patch.patchElements(infoLine('archive', ctx.archived.size, '/api/correspondence-archive/popup', query));
  patch.patchElements(infoLine('unimportant', ctx.unimportant.size, '/api/correspondence-unimportant/popup', query));
}

function popupPatches(patch: Patcher, kind: ManagedKind, dir: string, query: string): void {
  const items = kind === 'archive' ? readArchive(dir) : readUnimportant(dir);
  patch.patchElements(managedPopup(kind, items, query));
  patch.patchSignals(JSON.stringify({ _popupOpen: true }));
}

function handlePost(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  handler: (body: any) => unknown,
): void {
  void (async () => {
    // eslint-disable-next-line no-restricted-syntax -- top-level POST handler: catches all errors and sends { error } as HTTP 500 to FE
    try {
      // The body of a Datastar `@post` IS the page's signal store, so the SDK's
      // reader is the right parser rather than a bare JSON.parse. It answers with
      // a result object instead of throwing; per CLAUDE.md a bad body is not
      // something to shrug at, so the failure is rethrown into the catch below.
      const read = await ServerSentEventGenerator.readSignals(req);
      if (!read.success) throw new Error(`could not read signals: ${read.error}`);
      await handler(read.signals);
    } catch (err) {
      console.error(`${req.url} failed:`, err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: (err as Error).message }));
      }
    }
  })();
}

/** Same contract as handlePost, for the routes that answer with HTML. */
function handleGet(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  handler: () => Promise<string>,
): void {
  handler().then(
    (html: string) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html); },
    (err: Error) => {
      console.error(`${req.url} failed:`, err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end(`${err.stack || err.message}\n\n[gh ${ghVersion}]`);
      }
    },
  );
}

// TWIN_SERVERS-only. `?test_update=behind|ahead` makes the version check return a
// FIXED synthetic result, so a test can capture the update overlay, the update
// popup, the UPDATE AVAILABLE button and the unpushed-commits button. None of
// those can otherwise render in a container: its ~/app has no .git and no
// upstream, so checkForUpdates() short-circuits to null (see below).
//
// Every value is a constant — no clock, no repo state — so both twins render
// identical pixels. Two commits, one with a body and one without, because
// dashboard-html.ts's `commitItems` renders those two shapes differently.
const TEST_UPDATE_INFO = {
  behind: {
    behind: 2,
    local: 'a1b2c3d',
    remote: 'e4f5a6b',
    commits: [
      'a1b2c3d Add correspondence triage popups\nArchive an item, or put one back from the manage list.',
      'e4f5a6b Speed up the Checkouts tab',
    ],
  },
  ahead: { ahead: 3, local: 'a1b2c3d', remote: 'e4f5a6b' },
};
function testUpdateInfo(req: http.IncomingMessage) {
  if (!TWIN_SERVERS) return undefined;
  const which = reqUrl(req).searchParams.get('test_update');
  return which === 'behind' || which === 'ahead' ? TEST_UPDATE_INFO[which] : undefined;
}

async function checkForUpdates() {
  // Under twin-servers the image has no .git and no upstream to compare
  // against, so this would throw and fatal the whole status stream. Skip it.
  if (process.env.TWIN_SERVERS === 'true') return null;
  const R = 'check for app updates';
  await runCmd('git', ['fetch', 'origin', '--quiet'], { reason: R });
  const local = await runCmd('git', ['rev-parse', 'HEAD'], { reason: R });
  const remote = await runCmd('git', ['rev-parse', 'origin/main'], { reason: R });
  if (local !== remote) {
    const behind = parseInt(await runCmd('git', ['rev-list', '--count', `${local}..${remote}`], { reason: R }));
    if (behind > 0) {
      const log = await runCmd('git', ['log', '--format=%h %s%n%b%n---', `${local}..${remote}`], { reason: R });
      const commits = log.split('\n---\n').map(line => line.trim()).filter(Boolean);
      return { behind, local: local.slice(0, 7), remote: remote.slice(0, 7), commits };
    }
    const ahead = parseInt(await runCmd('git', ['rev-list', '--count', `${remote}..${local}`], { reason: R }));
    if (ahead > 0) {
      return { ahead, local: local.slice(0, 7), remote: remote.slice(0, 7) };
    }
  }
  return null;
}


/**
 * Render the dashboard for one request.
 *
 * No CLI call happens here in the steady state: the GitHub side comes from the
 * service's prefetched snapshot, and the clone index is memoised. That is what
 * lets `/` answer with finished HTML instead of streaming progress at the user.
 */
async function renderDashboard(req: http.IncomingMessage): Promise<string> {
  const dataDir = runDataDir(req);
  const period = readPeriod(dataDir);
  const since = periodToSince(period) || '2000-01-01';
  const forcedUpdateInfo = testUpdateInfo(req);

  const [model, updateInfo] = await Promise.all([
    githubService.model(since),
    // The one failure the page deliberately survives instead of reporting: this
    // is a `git fetch` on the render path, and trading the whole dashboard for
    // the update chip whenever the network blinks is the worse deal. It still
    // reaches the server log.
    forcedUpdateInfo !== undefined ? forcedUpdateInfo
      : checkForUpdates().catch((err) => { console.error('update check failed:', err.message); return null; }),
  ]);
  // KNOWN STALE between full refreshes: only refreshFull and the repo picker's
  // explicit rescan walk the checkouts, so a branch switched locally shows the
  // old one until then. Scanning per render fixes that and I measured it: 1.1-1.9s
  // and 32 UNCOALESCED `git status` spawns on every page load, two tabs being 64.
  // It also made the A/B harness measure a `/` the real app never serves, since
  // the TWIN_SERVERS memo skipped the very work being timed. Tried, measured,
  // reverted.
  ghUsername = model.username;
  // Now that the period's item set is known, fold in the background pass's
  // auto-archive decisions for THOSE rows. Deliberately not inside runDataDir():
  // that resolver has no idea which items the page will show.
  applyAutoArchive(dataDir, new Set(
    [...model.correspondence].map((item: DashItem) => item.html_url),
  ));

  const checkouts = githubService.checkoutRows(homedir());
  const allItems = [...model.prs, ...model.issues, ...model.correspondence, ...checkouts];
  repoColorMap = updateRepoColors([...new Set(allItems.map((item) => item.repo.split('/').pop()!))]);

  const inSection = (items: DashItem[], section: Section) => items.filter((item) => item.section === section);
  const html = buildDashboardHtml(
    inSection(model.prs, 'mine'),
    inSection(model.prs, 'review'),
    inSection(model.issues, 'assigned-issue'),
    inSection(model.issues, 'created-issue'),
    inSection(model.correspondence, 'mentioned'),
    inSection(model.correspondence, 'commented-pr'),
    inSection(model.correspondence, 'mentioned-issue'),
    inSection(model.correspondence, 'commented-issue'),
    todayStr(model.fetchedAt),
    updateInfo,
    {
      repoColorMap,
      installedIDEs,
      period,
      ghUsername,
      archivedUrls: readArchive(dataDir),
      autoUnarchivedUrls: readAutoUnarchived(dataDir),
      unimportantUrls: readUnimportant(dataDir),
      markedImportantUrls: readMarkedImportant(dataDir),
      checkoutItems: checkouts,
      pageQuery: requestQuery(req, githubService.rememberSnapshot(allItems)),
    },
  );
  if (COVERAGE) assertNoInlineScripts(html);
  return html;
}

/**
 * Every route. It may throw freely — `server` below is the only catch, and per
 * CLAUDE.md a throw IS how a handler reports failure.
 */
function route(req: http.IncomingMessage, res: http.ServerResponse): void {
  const parsedUrl = reqUrl(req);
  const pathname = parsedUrl.pathname;

  if (pathname === '/' && req.method === 'GET') {
    handleGet(req, res, () => renderDashboard(req));
  } else if (pathname === '/api/ai-stream' && req.method === 'GET') {
    // The page picks its own id before opening the stream, so it can enqueue
    // immediately without a round-trip to learn one.
    const sid = parsedUrl.searchParams.get('sid');
    if (!sid) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end('{"error":"/api/ai-stream requires ?sid="}'); return; }
    const streamDir = runDataDir(req);
    const streamItems = itemsForRequest(req);
    if (!streamItems) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `No PR data for sid=${sid}. Reload the page.` }));
      return;
    }
    handleAIStream(req, res, {
      allItems: streamItems,
      ghUsername,
      ghVersion,
      claudeVersion,
      // Register under THIS stream's id, and on close (callback === null) drop
      // only this entry — never anyone else's.
      onEnqueueReady: (callback: AiStreamCallback | null) => {
        if (!callback) { aiStreams.delete(sid); pendingEnqueues.delete(sid); return; }
        aiStreams.set(sid, callback);
        const waiting = pendingEnqueues.get(sid);
        if (waiting) { pendingEnqueues.delete(sid); callback([...waiting]); }
      },
      archivedUrls: readArchive(streamDir),
      onAutoUnarchive: (url: string) => {
        const map = readArchive(streamDir);
        delete map[url];
        writeArchive(map, streamDir);
        const autoUnarchived = readAutoUnarchived(streamDir);
        if (!autoUnarchived.includes(url)) { autoUnarchived.push(url); writeAutoUnarchived(autoUnarchived, streamDir); }
      },
      clearAutoUnarchived: () => writeAutoUnarchived([], streamDir),
      onMarkUnimportant: (patch: Patcher, url: string, title: string | null, lastCommentAt: string | null, updatedAt: string | null) => {
        writeUnimportant(markUnimportantIn(readUnimportant(streamDir), readMarkedImportant(streamDir), url, title, lastCommentAt, updatedAt), streamDir);
        // Redraw every correspondence row and all three counts, onto the AI
        // stream's OWN patcher: the row that just became unimportant has to
        // disappear from the open page, not from a reply to some later request.
        correspondencePatches(patch, req, streamDir);
      },
      unimportantUrls: readUnimportant(streamDir),
      onResetUnimportant: (url: string) => {
        const map = readUnimportant(streamDir);
        delete map[url];
        writeUnimportant(map, streamDir);
        const markedImportant = readMarkedImportant(streamDir).filter((itemUrl) => itemUrl !== url);
        writeMarkedImportant(markedImportant, streamDir);
      },
    });
  } else if (pathname === '/api/ai-enqueue' && req.method === 'POST') {
    // Everything is in the query string: one `?index=` per row, repeated. A row
    // sends its own on intersect; ab-tests/shared.ts settleAi sends every visible
    // row's at once rather than scrolling for them. Same endpoint, same shape.
    const sid = parsedUrl.searchParams.get('sid') ?? '';
    // A sid with no snapshot is a real mistake — a stale page, or a restart under
    // an open one — and must not be buffered into silence.
    if (!itemsForRequest(req)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `No PR data for sid=${sid}. Reload the page.` }));
      return;
    }
    const indices = parsedUrl.searchParams.getAll('index').map(Number).filter((n) => !Number.isNaN(n));
    if (!indices.length) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: '/api/ai-enqueue requires at least one ?index=' }));
      return;
    }
    enqueueFor(sid, indices);
    // Nothing to draw: the rows are patched by the AI stream itself.
    sendPatches(req, res);
  } else if (pathname === '/api/chat' && req.method === 'POST') {
    handlePost(req, res, async () => {
      const index = Number(parsedUrl.searchParams.get('index'));
      const clonePath = parsedUrl.searchParams.get('clonePath') ?? '';
      const pr = requireItems(req)[index];
      if (!pr) { res.writeHead(404); res.end(JSON.stringify({ error: 'Item not found. Reload the page.' })); return; }
      if (pr.section === 'checkout') {
        const checkoutPath = clonePath || pr._checkoutPath;
        const branch = (await runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: checkoutPath })).trim();
        const existingRefs = new Set(
          (await runCmd('git', ['for-each-ref', '--format=%(refname:short)', ...DEFAULT_BRANCHES.map(n => `refs/heads/${n}`)], { cwd: checkoutPath }))
            .split('\n').filter(Boolean)
        );
        const defaultBranch = DEFAULT_BRANCHES.find(name => existingRefs.has(name)) || null;
        let diff = '';
        if (defaultBranch && branch !== defaultBranch) {
          const mergeBase = (await runCmd('git', ['merge-base', defaultBranch, 'HEAD'], { cwd: checkoutPath })).trim();
          diff = await runCmd('git', ['diff', mergeBase, 'HEAD'], { cwd: checkoutPath });
          if (diff.length > 20000) diff = diff.slice(0, 20000) + '\n... (truncated)';
        } else {
          diff = '(on default branch, no diff)';
        }
        const repo = pr.repo;
        await launchChat({
          prompt: `## Diff against ${defaultBranch || 'default branch'} (merge-base)\n\n\`\`\`diff\n${diff}\n\`\`\``,
          url: '',
          repo,
          number: 0,
          title: `${branch} in ${repo.split('/').pop()}`,
          isIssue: false,
          branch,
          aiStatus: '',
          action: 'chat-here',
          clonePath: checkoutPath,
        });
      } else {
        await launchChat({
          prompt: pr.chatContext || '',
          url: pr.html_url,
          repo: pr.repo,
          number: pr.number,
          title: pr.title,
          isIssue: pr.isIssue,
          branch: pr.details?.headRefName || '',
          aiStatus: pr.aiStatus || '',
          action: 'chat-here',
          clonePath,
        });
      }

      // Nothing to draw: the terminal opened on the host and the row's toast was
      // raised by the same click.
      sendPatches(req, res);
    });
  } else if (pathname === '/api/repo-picker' && req.method === 'GET') {
    void (async () => {
      // The dialog is rendered here, not in the browser. It streams twice: the
      // scanning state immediately (the scan can take seconds), then the result.
      const index = Number(reqUrl(req).searchParams.get('index'));
      const item = requireItems(req)[index];
      if (!item) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Item not found. Reload the page.' })); return; }
      // Two patches with a slow scan between them, so this is a real stream and
      // not a sendPatches one-shot. The item lookup above stays OUTSIDE it: the
      // SDK writes the 200 and the SSE headers the moment the generator is
      // built, so anything that still needs to answer 404 or 500 must run first.
      let patcher: Patcher | null = null;
      await ServerSentEventGenerator.stream(req, res, async (patch) => {
        patcher = patch;
        patch.patchSignals(JSON.stringify({ _dialogOpen: true, _newClone: false }));
        await githubService.refreshClones();
        const scan = await scanForClones(
          item.repo,
          item.isIssue ? null : (item.details?.headRefName || null),
          item.isIssue ? null : (item.details?.headRefOid || null),
          githubService.clones || new Map(),
        );
        patch.patchElements(repoPicker({
          index,
          isIssue: item.isIssue,
          number: item.number,
          title: item.title,
          repo: item.repo,
          branch: scan.branch ?? undefined,
          aiStatus: item.aiStatus || '',
          clones: (scan.clones ?? []) satisfies ScannedClone[],
          suggestedClonePath: scan.suggestedClonePath,
          query: requestQuery(req),
        }));
        patch.patchSignals(JSON.stringify({ clonePath: scan.suggestedClonePath ?? '' }));
      }, { onError: sseOnError(() => patcher) });
    })().catch((err: Error) => {
      // Same shape handlePost answers with, so the frontend banner sees it.
      // writableEnded, not just headersSent: once the stream has started, the
      // SDK has already ended the response, and end()-after-end emits an
      // 'error' on the ServerResponse that nothing catches — which exits the
      // process. onError above is what actually reports the failure by then.
      if (res.writableEnded) return;
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    });
  } else if (pathname === '/api/repo-clone' && req.method === 'POST') {
    handlePost(req, res, async (data) => {
      const index = Number(reqUrl(req).searchParams.get('index'));
      const item = requireItems(req)[index];
      const clonePath = String(data.clonePath ?? '').trim();
      if (!item || !clonePath) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Missing item or clone path' })); return; }
      await launchChat({
        prompt: item.chatContext || '',
        url: item.html_url,
        repo: item.repo,
        number: item.number,
        title: item.title,
        isIssue: item.isIssue,
        branch: item.details?.headRefName || '',
        aiStatus: item.aiStatus || '',
        action: 'clone',
        clonePath,
      });
      return sendPatches(req, res, (patch) => {
        patch.patchElements(inlineActionsCell(index, inlineActions(index, installedIDEs, clonePath, requestQuery(req))));
        patch.patchSignals(JSON.stringify({ _dialogOpen: false }));
      });
    });
  } else if (pathname === '/api/repo-scan' && req.method === 'POST') {
    handlePost(req, res, async () => {
      const index = Number(reqUrl(req).searchParams.get('index'));
      const pr = requireItems(req)[index];
      if (!pr) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Item not found. Reload the page.' })); return; }

      // Serialized. Every row fires its own scan trigger as soon as its
      // pr-details lands, so without this a page of 32 rows starts 32
      // concurrent git walks.
      scansPending++;
      const run = scanQueue.then(() => scanForClones(
        pr.repo,
        pr.isIssue ? null : (pr.details?.headRefName || null),
        pr.isIssue ? null : (pr.details?.headRefOid || null),
        githubService.clones || new Map(),
      ));
      scanQueue = run;
      const scan = await run;

      scansPending--;
      // Only the LAST scan out turns the indicator off; see scansPending.
      const done = (patch: Patcher): void => { patch.patchSignals(JSON.stringify({ _scanning: scansPending > 0 })); };

      // Only a clone actually on the PR's branch and not behind it can be used
      // directly; anything else needs the picker.
      const match = (scan.clones ?? []).find((c) =>
        c.onPRBranch && c.divergeStatus !== 'behind' && c.divergeStatus !== 'diverged');
      if (!match) return sendPatches(req, res, (patch) => { done(patch); });

      return sendPatches(req, res, (patch) => {
        patch.patchElements(cloneBadge(match.path, toHomePath(match.path)), { mode: 'append', selector: `#title-${index}` });
        patch.patchElements(cloneChips(match), { mode: 'append', selector: `#branch-${index}` });
        patch.patchElements(inlineActionsCell(index, inlineActions(index, installedIDEs, match.path, requestQuery(req))));
        done(patch);
      });
    });
  } else if (pathname === '/api/repo-sync' && req.method === 'POST') {
    handlePost(req, res, async () => {
      // Parameters ride on the query string: the button is a plain `@post(...)`
      // in the dialog markup, with no browser code to assemble a JSON body.
      const params = reqUrl(req).searchParams;
      const action = params.get('action');
      const clonePath = params.get('clone') ?? '';
      const branch = params.get('branch') ?? '';
      const index = Number(params.get('index'));
      if (!clonePath) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'No clone path.' })); return; }

      // TWIN_SERVERS-only: perform every step EXCEPT the two that move a real
      // working tree, then render the success exactly as usual.
      //
      // The A/B suite has always had to keep `git checkout` away from the user's
      // clones. On the pre-Datastar dashboard it does that in the browser: the
      // route is answered `{}` and its client draws the decorated row itself, so
      // the server is never asked. Here the row IS the server's answer, so an
      // intercepted request draws nothing at all and the test can only time out.
      // This is the same bargain on this side of the boundary — no tree is
      // touched, and the rendering under test is the real one.
      const skipGitMutations = process.env.TWIN_SERVERS === 'true' && params.get('disable_git_checkout_mutations_for_tests') === '1';

      if (action === 'checkout' && branch) {
        if (!skipGitMutations) {
          await runCmd('git', ['fetch', 'origin'], { cwd: clonePath });
          await runCmd('git', ['checkout', branch], { cwd: clonePath });
        }
      } else if (action === 'pull' && branch && !skipGitMutations) {
        await runCmd('git', ['fetch', 'origin', branch], { cwd: clonePath });
        // No catch on either. An empty SHA does not make checkDivergence report
        // trouble — its first line returns null when a head is missing, and null
        // is not 'diverged', so a swallowed failure here does not fail safe: it
        // DELETES the guard and the pull this branch exists to prevent goes
        // ahead, with no dialog. Let it throw; handlePost renders it.
        const localHead = (await runCmd('git', ['rev-parse', `refs/heads/${branch}`], { cwd: clonePath })).trim();
        const remoteHead = (await runCmd('git', ['rev-parse', `refs/remotes/origin/${branch}`], { cwd: clonePath })).trim();
        if (await checkDivergence(clonePath, localHead, remoteHead) === 'diverged') {
          // Re-open the picker on the refreshed scan: the row now reads
          // "diverged — resolve manually" and the dialog stays up.
          await githubService.refreshClones();
          return sendPatches(req, res, (patch) => { patch.patchSignals(JSON.stringify({ _dialogOpen: true })); });
        }
        await runCmd('git', ['pull', 'origin', branch], { cwd: clonePath });
      } else {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Unknown sync action: ${action}` }));
        return;
      }
      await githubService.refreshClones();
      // The clone as the refreshed scan now sees it, for its dirty state. Its
      // divergence is deliberately NOT read back: the sync just succeeded, so
      // this clone is on the branch and level with it, which is exactly the
      // "clean" the old dashboard draws here.
      const synced = [...(githubService.clones?.values() ?? [])].flat()
        .find((c) => c.path === clonePath);
      return sendPatches(req, res, (patch) => {
        // The BADGE as well as the buttons. A row you have just checked out now
        // has a clone, and the old dashboard rewrites the row with its path the
        // moment the sync returns. Patching only the actions cell left the row
        // with chat / IDE buttons and no path — the one thing that says WHERE
        // they will open. Same append the background scan uses.
        patch.patchElements(cloneBadge(clonePath, toHomePath(clonePath)), { mode: 'append', selector: `#title-${index}` });
        // Chips too, same three patches the background scan sends: without them
        // the row gained a path and buttons but kept no "clean" chip beside its
        // branch, which is the one the old dashboard draws on this very row.
        patch.patchElements(
          cloneChips({ dirty: synced?.dirty ?? false, changedFiles: synced?.changedFiles ?? [], divergeStatus: null }),
          { mode: 'append', selector: `#branch-${index}` },
        );
        patch.patchElements(inlineActionsCell(index, inlineActions(index, installedIDEs, clonePath, requestQuery(req))));
        patch.patchSignals(JSON.stringify({ _dialogOpen: false }));
      });
    });
  } else if (pathname === '/api/open-ide' && req.method === 'POST') {
    handlePost(req, res, () => {
      const cmd = parsedUrl.searchParams.get('cmd') ?? '';
      const clonePath = parsedUrl.searchParams.get('clonePath') ?? '';
      const ide = installedIDEs.find(entry => entry.cmd === cmd);
      if (!ide) { res.writeHead(400); res.end(JSON.stringify({ error: `IDE "${cmd}" not found.` })); return; }
      if (!clonePath) { res.writeHead(400); res.end(JSON.stringify({ error: 'No clone path provided.' })); return; }

      spawn(ide.cmd, [clonePath], { stdio: 'ignore', detached: true }).unref();
      sendPatches(req, res);
    });
  } else if (pathname === '/api/correspondence-archive/popup' && req.method === 'GET') {
    sendPatches(req, res, (patch) => popupPatches(patch, 'archive', runDataDir(req), requestQuery(req)));
  } else if (pathname === '/api/correspondence-unimportant/popup' && req.method === 'GET') {
    sendPatches(req, res, (patch) => popupPatches(patch, 'unimportant', runDataDir(req), requestQuery(req)));
  } else if (pathname === '/api/correspondence-archive/archive' && req.method === 'POST') {
    const dir = runDataDir(req);
    const index = Number(reqUrl(req).searchParams.get('index'));
    // itemsForRequest, NOT requireItems. This route does not run inside
    // handlePost (see the comment above requireItems), so it has no catch above
    // it and no promise around it — a throw here is a SYNCHRONOUS throw in the
    // http.createServer listener, and with no uncaughtException handler that
    // exits the whole process. A stale sid is routine: CLAUDE.md documents that
    // every restart empties the snapshot store while pages stay open, so one
    // ARCHIVE click on an old tab took the server down for everybody.
    // Guarded the same way /api/ai-enqueue guards the identical lookup.
    const items = itemsForRequest(req);
    if (!items) {
      const sid = reqUrl(req).searchParams.get('sid') ?? '';
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `No PR data for sid=${sid}. Reload the page.` }));
      return;
    }
    const item = items[index];
    if (!item) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Item not found. Reload the page.' })); return; }
    const map = readArchive(dir);
    // The RENDERED link text, not the raw title. Control archives from the DOM
    // (`link.textContent`), so its popup lists "#35384 Consumer - Highlight
    // Review Section - UI" where a raw title gives "Consumer - Highlight Review
    // Section - UI" — the same row, one number short.
    const archivedTitle = item.number ? `#${item.number} ${item.title}` : item.title;
    // The AI's lastCommentAt first: it is what the old dashboard posts back when
    // you archive (its row carries it as `data-last-comment`), and the manage
    // popup SORTS on it. item.details is only populated for a row this request
    // fetched, so a prefetched row would archive with null and sort by URL.
    map[item.html_url] = {
      title: archivedTitle || item.html_url,
      lastCommentAt: item.aiLastCommentAt ?? item.details?.lastCommentAt ?? null,
    };
    writeArchive(map, dir);
    writeAutoUnarchived(readAutoUnarchived(dir).filter(u => u !== item.html_url), dir);
    sendPatches(req, res, (patch) => correspondencePatches(patch, req, dir));
  } else if (pathname === '/api/correspondence-archive/restore' && req.method === 'POST') {
    const dir = runDataDir(req);
    const url = reqUrl(req).searchParams.get('url') ?? '';
    const map = readArchive(dir);
    delete map[url];
    writeArchive(map, dir);
    enqueueByUrl(req, url);
    sendPatches(req, res, (patch) => {
      correspondencePatches(patch, req, dir);
      popupPatches(patch, 'archive', dir, requestQuery(req));
    });
  } else if (pathname === '/api/correspondence-unimportant/restore' && req.method === 'POST') {
    const dir = runDataDir(req);
    const url = reqUrl(req).searchParams.get('url') ?? '';
    const map = readUnimportant(dir);
    delete map[url];
    writeUnimportant(map, dir);
    const marked = readMarkedImportant(dir);
    if (!marked.includes(url)) { marked.push(url); writeMarkedImportant(marked, dir); }
    enqueueByUrl(req, url);
    sendPatches(req, res, (patch) => {
      correspondencePatches(patch, req, dir);
      popupPatches(patch, 'unimportant', dir, requestQuery(req));
    });
  } else if (pathname === '/api/period' && req.method === 'POST') {
    const periodDir = runDataDir(req);
    handlePost(req, res, () => {
      if (!writePeriod(parsedUrl.searchParams.get('period') ?? '', periodDir)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid period' }));
        return;
      }
      // Nothing to patch: the period decides which rows EXIST, so the answer is
      // a whole new document. The `@post` expression reloads once this resolves.
      sendPatches(req, res);
    });
  } else if (pathname.startsWith('/public/') && req.method === 'GET') {
    const filePath = join(PROJECT_DIR, pathname);
    if (!filePath.startsWith(join(PROJECT_DIR, 'public'))) {
      res.writeHead(403); res.end('Forbidden'); return;
    }
    if (!existsSync(filePath)) {
      res.writeHead(404); res.end('Not found'); return;
    }
    const raw = readFileSync(filePath, 'utf8');
    const ext = filePath.split('.').pop() ?? '';
    const relKey = pathname.replace(/^\//, '');
    // Browser files may be TypeScript. Erase the types on the way out — the
    // project has no build step, so this IS the build step, and it is a
    // whitespace-preserving erase (see coverage.ts stripTypes) so line and
    // column numbers survive into both the browser and the coverage report.
    const script = ext === 'js' || ext === 'ts';
    const source = ext === 'ts' ? stripTypes(raw) : raw;
    // Instrument served browser code for coverage under `shaka-perf audit`.
    // Key by the repo-relative path (e.g. `public/error-banner.ts`) so host-side
    // nyc counts it and annotates the REAL source — see coverage.ts header.
    // Vendored libraries are served untouched: somebody else's statements.
    const content = COVERAGE && script && !isVendored(relKey)
      ? instrumentJs(source, relKey)
      : source;
    const mimeTypes: Record<string, string> = {
      js: 'application/javascript', ts: 'application/javascript',
      css: 'text/css', html: 'text/html',
    };
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'text/plain' });
    res.end(content);
  } else {
    res.writeHead(404);
    res.end('Not found');
  }
}

/**
 * The one catch for every synchronous throw in every route.
 *
 * Node's default for an uncaught throw in a request listener is to EXIT, and the
 * unhandledRejection handler above never sees one — it is not a promise. So a
 * stale sid, or a single corrupt state file, took the whole server down and
 * everybody on it with it.
 *
 * Guarding per-route was tried first and cost a day: of its four call sites,
 * THREE wrapped an empty arrow and so guarded nothing, while tsc, eslint, the
 * invariants and the changelog all reported those routes as protected. Wrapping
 * the dispatch once instead leaves nothing to forget.
 */
const server = http.createServer((req, res) => {
  // eslint-disable-next-line no-restricted-syntax -- THE top-level handler: a sync throw in a request listener exits the process, and nothing else can catch it
  try {
    route(req, res);
  } catch (err) {
    console.error(`${req.url} failed:`, err);
    // writableEnded FIRST: once a route has started streaming, the SDK has
    // already ended the response, and end()-after-end emits an 'error' on the
    // ServerResponse that nothing catches — exiting the process, the exact thing
    // this catch exists to prevent. An open stream reports through SSE onError.
    if (res.writableEnded) return;
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: (err as Error).message }));
  }
});

server.listen(PORT, () => {
  console.log(`GitHub Status server running at http://localhost:${PORT}`);
});

// Prefetch, but do NOT gate the port on it. `await`ing this before listen() made
// a broken `gh` reject during module evaluation, which exits the process before
// the unhandledRejection handler above can see it — the user got a refused
// connection instead of the error. Unawaited, the first request finds `full`
// still null, model() re-runs the pass on the request path, and handleGet renders
// the stack where the user will actually read it. The rejection is deliberately
// NOT caught here so it reaches the unhandledRejection handler, which logs the
// whole reason where a local `.catch` logged only `err.message`.
githubService.start(periodToSince(readPeriod()) || '2000-01-01');
