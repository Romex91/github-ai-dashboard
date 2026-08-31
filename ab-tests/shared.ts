// ───────────────────────────────────────────────────────────────────────────
// Shared helpers for the GitHub Status AB tests. The app is a single-page
// dashboard whose "pages" are client-side tabs (Pull Requests / Issues /
// Correspondence / Checkouts), so each tab gets one test file.
//
// DETERMINISM + SAFETY: the page renders server-side via /api/status, then an
// AI stream (/api/ai-stream) and repo scans (/api/repo-scan) asynchronously
// rewrite the status/branch/CI cells with real claude output and per-second
// "Running for Ns" timers. We do NOT block those — a snapshot of the
// placeholder state shows none of the UI under test. Instead every test drives
// them to completion (settleAi) and captures the finished page; both sides come
// out identical because the twin containers share one caching cmd-proxy.
// Only the state-MUTATING endpoints are stubbed (stubMutatingEndpoints), so no
// test can alter local files. Same treatment in every category — see settleAi.
//
// That stub list covers the POST endpoints and nothing else, so one writer sits
// outside it: the AI stream itself persists claude's verdicts (an item judged
// unimportant, an archived item auto-unarchived) into the container's data/.
// That is deliberate and unchanged — a warm-up run is a documented prerequisite
// here, and it is what seeds that state. A test that wants those writes ISOLATED
// asks for its own directory with ?test_run_id, which runDataDir() routes to
// data/test-runs/<id>/ (see buildUnimportantFixture in
// correspondence-manage.abtest.ts).
//
// Buttons we deliberately DO NOT click (they alter local files / spawn procs):
//   • "chat" / IDE buttons (inlineChat/inlineIDE → /api/chat, /api/open-ide):
//     git checkout/pull/clone, write prompt files, launch a terminal/IDE.
//   • Repo-picker "Checkout branch" / "Pull latest" / "Clone" (→ /api/repo-sync,
//     /api/chat): mutate a local clone's working tree/branch.
//   • "ARCHIVE" / unarchive / mark-important (→ /api/correspondence-*): write
//     JSON under data/.
//   • Period <select> (→ /api/period): writes period.json and reloads.
// We DO open the repo-picker dialog (its checkout button only runs a READ-ONLY
// /api/repo-scan) and snapshot it, without touching its inner action buttons.
//
// Three of those four writes have an OPT-IN escape hatch — allowCorrespondence
// Writes / allowPeriodWrites — for tests that want the real handler instead of
// the stub. Both refuse to install without a `?test_run_id=<8 hex>` on the URL,
// which server.js runDataDir() turns into data/test-runs/<id>/. See
// startOwnRunDirectory.
//
// ANNOTATIONS: only `switchTab` annotates, because clicking a tab is the one
// thing in this file a *user* does. Everything else here is test mechanics
// (waiting, freezing, pinning dates, enqueuing rows) and stays off the report
// timeline.
// ───────────────────────────────────────────────────────────────────────────

import { randomBytes } from 'node:crypto';
import type { BeforeNavigateContext, TestType } from 'shaka-shared';
import { installRequestBlocking, waitForStableElementSize } from 'shaka-shared';

/**
 * The freeze every test shares, WITHOUT the scan-indicator rule below.
 *
 * Split out for exactly one caller: the test whose subject IS that indicator
 * (`Background scan indicator`, repo-picker.abtest.ts). Everything else wants
 * FREEZE_CSS.
 */
export const FREEZE_CSS_SHOWING_SCAN_INDICATOR =
  '*,*::before,*::after{animation:none!important;transition:none!important}'
  // The dashboard's error banner must never diff a snapshot. As CSS this also
  // covers a banner that appears after the stylesheet is added.
  + '#_err{visibility:hidden!important}'
  // A focused text field (the repo-picker's clone-path input calls .focus()
  // and .select()) paints a caret that blinks on the browser's own clock, not
  // on a CSS animation — so freezing animations does not stop it and the two
  // sides can capture it in opposite phases.
  + '*{caret-color:transparent!important}'
  // Un-stick the page header so it cannot paint over an ELEMENT capture.
  //
  // shaka-perf captures a selector by scrolling it into view and clipping to its
  // box (runCompareScenario.ts): `scrollIntoViewIfNeeded()` then
  // `screenshot({clip: box})`. For an element taller than the viewport that puts
  // the element's TOP at y=0 — directly under `.sticky-header`
  // (dashboard-html.js: position:sticky, top:0, z-index:100, 82px tall), which
  // stays where it is and paints over the element's first 82px.
  //
  // Measured on a live container via `shaka-perf troubleshoot`, capturing
  // #tab-correspondence at desktop: the header's bottom edge is y=81 and it
  // covers h1.section-heading @y0, select.period-select @y13, #archive-info @y61
  // and #archive-count @y61. #archive-info is the stated subject of 'Archive a
  // correspondence row', so that test was passing on a screenshot with its own
  // subject painted over.
  //
  // `position:static`, not `display:none`: a sticky element already occupies its
  // normal-flow space, so this only stops it PAINTING over the capture — nothing
  // reflows, and the tests whose subject IS the header ('Update available
  // button', 'Unpushed commits button', 'Background scan indicator') still
  // capture it unchanged, because at scrollY=0 a static header renders exactly
  // where a sticky one does.
  //
  // This does not rescue content below the viewport cut — an element taller than
  // the viewport still loses everything past that. It only guarantees that what
  // IS captured starts at the element's real top edge.
  + '.sticky-header{position:static!important}';

export const FREEZE_CSS = FREEZE_CSS_SHOWING_SCAN_INDICATOR
  // The background-scan indicator is a GLOBAL light, not a per-tab one: the scan
  // queue is fed from every `pr-details` event on the page, and the page's own
  // lazy loader enqueues the default (PRS) tab's rows at load. So a test that
  // switches to Issues/Correspondence/Checkouts leaves PRS rows streaming behind
  // it, and each one that lands re-lights #scan-status seconds after settleAi
  // proved the ACTIVE tab was finished. Whether it happens to be lit when the
  // shot is taken is a race between the two containers, and it is not a subtle
  // one: at tablet/phone width the text wraps the header to a second line and
  // shifts the whole document, turning a 219-pixel diff into a 1.5-million one.
  // Every visreg failure in the 2026-08-29 burn run that switched tabs was this.
  //
  // `display:none` (not `visibility:hidden`) so both sides lay out exactly as
  // they do when the queue is idle. This does NOT weaken the drain wait in
  // settleAi: that reads the app's own inline `style.display`, which this rule
  // cannot touch — so a scanner that never finishes still fails, as a timeout.
  //
  // Hiding it here would ordinarily cost the element its screenshot coverage, so
  // it gets a deliberate home instead of an accidental one: 'Background scan
  // indicator' holds /api/repo-scan open and captures the lit header on purpose.
  + '#scan-status{display:none!important}';

// The capture directive every tab test shares: one full-document screenshot.
export const DOCUMENT_CAPTURE = ['document'];

// A single-viewport list for tests whose subject is viewport-independent (a
// fixed-width modal). Kept as a non-empty tuple because that is what the
// config's `viewports` field requires.
const DESKTOP_ONLY = ['desktop'] satisfies [string, ...string[]];

// Every category this repo runs. `testTypes: undefined` would mean the same
// thing, but naming the list lets perfTestSuite subtract from it.
const ALL_CATEGORIES = [
  'perf',
  'visreg',
  'accessibility',
  'audit',
  'code_coverage',
] satisfies TestType[];

// ── Time budgets ────────────────────────────────────────────────────────────
//
// Every wait below is sized for a WARM host-cmd-proxy cache, where a tab's rows
// settle in seconds because the gh/claude answers are already cached. Cold-cache
// numbers used to be baked into these constants (240s per settle, 300s per test)
// and every run paid for them, including the 99% of runs that hit a warm cache.
//
// The cold case now has its own suite: `WARM_CACHE=true` runs ONLY
// warm-cache.abtest.ts, which walks all four tabs and drives the real claude
// stream to completion on each, filling the shared proxy cache. Run it once
// before any other suite (see .claude/skills/run-abtests/SKILL.md) and every
// later run settles inside these tight budgets.
//
// WARM_CACHE also flips these constants to the generous values, because the
// warm-up run is the one that legitimately waits on cold claude calls.
/**
 * Declared by public/dashboard.js at the top level of a classic script, which
 * puts it in the realm's global lexical scope. `declare` emits no runtime code,
 * so the reference inside page.evaluate stays a bare identifier — which is the
 * only way to reach it.
 */
declare const AI_STREAM_ID: string | undefined;

export const WARM_CACHE = process.env.WARM_CACHE === 'true';

/**
 * Cap for the server-side /api/status render (gh calls + a git scan).
 *
 * Exported because `/?logs` runs the SAME pipeline and must be budgeted with the
 * same number — see status-log.abtest.ts. Measured on this machine: ~6-13s once
 * the filesystem cache is warm, 20-36s on the first touch after an idle period.
 * The warm-up suite absorbs that first touch, so 25s is the warm-run figure.
 */
// Sized for the WARM figure above times the contention headroom every cap in
// this file now carries: the suite runs at parallelism > 1, so P test instances
// x 2 containers all render /api/status at once and each one takes longer than
// it does alone. A cap is not a sleep — a healthy page still returns in seconds
// and pays none of this — but under `--burn` there are no retries, so a cap set
// to the uncontended figure turns ordinary queueing into a hard failure.
export const RENDER_TIMEOUT_MS = WARM_CACHE ? 180_000 : 60_000;

/**
 * Cap for `/?logs`, the ONE route the server's clone-index memo deliberately
 * skips: that route is a TRACE of what the server did, so serving it from cache
 * would drop ~42 lines from its output — and because the memo is per container
 * PROCESS, the two A/B sides would differ by whichever served a page first,
 * producing a visreg false positive on identical branches.
 *
 * So it still pays the full ~20-repo git scan every time. Measured right after
 * the memo landed: 56.4s control, 35.7s experiment, against 1.6-2.6s for the
 * memoised dashboard path. One test uses this, and it declares a matching
 * per-test `timeoutMs` so the pool cap cannot fire before this wait does.
 */
export const LOGS_RENDER_TIMEOUT_MS = WARM_CACHE ? 240_000 : 120_000;

/**
 * Cap for the repo-picker's /api/repo-scan.
 *
 * A local git walk, not a gh/claude call, so the proxy cache does nothing for
 * it — but under twin-servers it reads one frozen, read-only checkout snapshot
 * mounted identically into both containers, so it is bounded and repeatable.
 */
export const SCAN_TIMEOUT_MS = WARM_CACHE ? 120_000 : 30_000;

/**
 * Cap for a purely client-side DOM reaction — a class flip, a re-render after a
 * stubbed POST. Nothing crosses the network, so anything slower than this is a
 * broken page, not a slow one.
 */
export const UI_TIMEOUT_MS = 10_000;

/**
 * Cap for a UI transition that waits on ONE server round trip — the archived /
 * unimportant popups filling from their GET, `#archive-info` appearing after the
 * archive POST comes back, a row returning after an unarchive.
 *
 * Distinct from UI_TIMEOUT_MS on purpose. That one is for a class flip that
 * never leaves the browser, so 10s means "the page is broken". These leave the
 * browser, and the server they reach is shared with every other test instance in
 * the run: at parallelism 4 it is answering eight pages at once. A bare
 * `timeout: 15_000` on the popup wait was the single remaining flake at p=4 —
 * it fired in two of three runs, always as `.archive-item` never appearing,
 * never as anything wrong with the UI.
 *
 * Nothing healthy pays this; the popup fills in well under a second when the
 * server is idle.
 */
export const UI_ROUNDTRIP_TIMEOUT_MS = 45_000;

/** Cap for driving one tab's AI stream to completion. */
// The background scan queue drains one row at a time, each walking the clones
// that match that row's repo. It is the slowest thing on the page and starts
// only after the AI settles, so it gets its own budget rather than eating
// AI_SETTLE_TIMEOUT_MS.
const SCAN_DRAIN_TIMEOUT_MS = WARM_CACHE ? 300_000 : 120_000;

// 30s here cost three units in the 2026-08-29 p=2 burn run — all three reported
// rows still ARRIVING ("25 finished and 25 changed text while waiting"), i.e. a
// page that was working, not stuck. See RENDER_TIMEOUT_MS for why the caps carry
// contention headroom; the stuck-row diagnostic below is what distinguishes a
// slow page from a wedged one, so widening this does not hide a wedged one.
const AI_SETTLE_TIMEOUT_MS = WARM_CACHE ? 600_000 : 75_000;

/**
 * Tag a test with the perf suite it belongs to.
 *
 * Perf costs `numberOfMeasurements` (20) lighthouse samples per viewport per
 * twin, so every test that opts in multiplies the run. Visual, a11y, audit and
 * coverage coverage stays complete either way — only the perf numbers narrow.
 *
 * 'essential' → always measures perf.
 * 'all'       → measures perf only when ALL_PERF_TESTS=true.
 */
export function perfTestSuite(
  suite: 'essential' | 'all',
  types: TestType[] = ALL_CATEGORIES,
): TestType[] {
  const measuresPerf = suite === 'essential' || process.env.ALL_PERF_TESTS === 'true';
  return measuresPerf ? types : types.filter((type) => type !== 'perf');
}

/**
 * Narrow EVERY category to the same viewport list.
 *
 * perf and audit viewports must be a SUBSET of the visreg ones — a perf number
 * from a viewport no screenshot captured has no visual evidence behind it — so
 * narrowing visreg means narrowing the measured categories in the same step.
 * `withMandatoryTestTypes` force-adds `audit` and `code_coverage` to any test
 * that names its own `testTypes`, which makes overriding `visreg` alone the
 * easy mistake: those two keep inheriting the file-level list.
 */
export function narrowViewports(viewports: [string, ...string[]]) {
  return {
    visreg: { viewports },
    perf: { viewports },
    audit: { viewports },
    accessibility: { viewports },
  };
}

/** Pin every category of a viewport-independent test to `desktop`. */
export function desktopOnlyViewports() {
  return narrowViewports(DESKTOP_ONLY);
}

// Endpoints that mutate state (local files, working trees, spawned procs).
//
// Two of these paths ALSO answer GET, and that GET is the read-only list the
// archived / unimportant popups render (server.js routes them by method).
// Stubbing the GET fed those popups `{}` and they threw on the missing array —
// so the stub is keyed on the method that actually writes.
const MUTATING_ENDPOINTS = [
  '/api/chat',                       // POST: git checkout/pull/clone, write prompt files, launch IDE
  '/api/open-ide',                   // POST: launch a terminal/IDE
  '/api/repo-sync',                  // POST: mutate a local clone's working tree/branch
  '/api/correspondence-archive',     // POST: write archive JSON under data/
  '/api/correspondence-unimportant', // POST: write unimportant JSON under data/
  '/api/period',                     // POST: write period.json and reload
];

// One route matching exactly those six paths (and nothing else), so the stub
// stays as narrow as the guide's `stubLikeMutation` example. A catch-all
// `'**/*'` route was the previous shape; it paused every request in the run,
// including the app's own assets.
const MUTATING_ENDPOINT_ROUTE = new RegExp(
  `(${MUTATING_ENDPOINTS.map((path) => path.replace(/\//g, '\\/')).join('|')})(?:[?#]|$)`,
);

/**
 * Answer the write endpoints with a benign `{}` so no test can change anything
 * on the host by accident. GET reaches the real server — the read-only lists
 * the archived / unimportant popups render live on two of these paths.
 *
 * Everything else — the page, /api/status, the real AI stream
 * (/api/ai-stream + /api/ai-enqueue) and the read-only /api/repo-scan — hits
 * the real server, so screenshots capture genuine claude output.
 */
async function stubMutatingEndpoints(context): Promise<void> {
  await context.route(MUTATING_ENDPOINT_ROUTE, (route) => {
    if (route.request().method() === 'GET') return route.continue();
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

/**
 * Clear the dashboard's persisted UI state before any page script runs.
 *
 * The audit engine reuses chromium's user-data-dir across tests, so a prior
 * test's `activeTab` / `foldState-<tab>` leaks in and rides through
 * restoreFoldState() on render. Clearing it here means the page renders with no
 * .folded classes and no surprising active tab.
 */
async function clearPersistedUiState(context): Promise<void> {
  await context.addInitScript(() => {
    // Context-level init scripts also run on about:blank and other
    // opaque-origin documents, where ANY storage access throws SecurityError —
    // which counts as an uncaught page error and fails the test. Storage only
    // means anything on the app's own http(s) document.
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      localStorage.clear();
      sessionStorage.clear();
    }
  });
}

/**
 * The file-level `beforeNavigate`, as a callable function.
 *
 * A per-test `config.shared.beforeNavigate` REPLACES this hook rather than
 * running after it, so any test that needs its own pre-navigation setup must
 * call this first:
 *
 *   config: {
 *     shared: {
 *       beforeNavigate: async (ctx) => {
 *         await applyGlobalBeforeNavigate(ctx);
 *         await myOwnSetup(ctx.context);
 *       },
 *     },
 *   }
 */
export async function applyGlobalBeforeNavigate(ctx: BeforeNavigateContext): Promise<void> {
  await installRequestBlocking(ctx.context, ['/recaptcha/']);
  await clearPersistedUiState(ctx.context);
  await stubMutatingEndpoints(ctx.context);
}

/**
 * Wait for the server-rendered page, then freeze it and pin its clock-derived
 * text. Call this first in every test.
 */
/**
 * @param freezeCss the stylesheet pinned onto the page once it has rendered.
 *   Defaults to FREEZE_CSS; only the test whose subject is the background-scan
 *   indicator passes FREEZE_CSS_SHOWING_SCAN_INDICATOR instead.
 */
export async function settleDashboard(page, freezeCss: string = FREEZE_CSS): Promise<void> {
  // /api/status is heavy (many gh calls + a git scan of every mounted checkout)
  // and renders the page via document.write only on success. On a warm proxy
  // cache that is seconds; RENDER_TIMEOUT_MS is sized for that, and the
  // WARM_CACHE run is what absorbs a cold one.
  await page.waitForSelector('.nav-tabs', { state: 'visible', timeout: RENDER_TIMEOUT_MS });
  await page.waitForSelector('p.footer', { state: 'attached', timeout: RENDER_TIMEOUT_MS });
  // /api/status renders the page with document.write, which reopens the
  // document — so `p.footer` is attached while /public/dashboard.js and
  // /public/repo-picker.js (emitted AFTER it) are still pending. Wait for the
  // reopened document to finish loading, or the body can end before the app's
  // JS has run at all: code_coverage then drains only the inline scripts.
  await page.waitForFunction(() => document.readyState === 'complete', null, { timeout: RENDER_TIMEOUT_MS });
  await page.addStyleTag({ content: freezeCss });
  // The page renders "today's date" down to the minute in the h1 and footer.
  // Control and experiment capture a few seconds apart, so if the minute rolls
  // over between them those strings diff. Pin them to a fixed value — don't
  // guard it; if the element is gone, let it throw.
  const DATE_RE = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/;
  const FIXED_DATE = '2026-01-01 00:00';
  await page.locator('h1').first().evaluate((el, [re, fixed]) => {
    el.innerHTML = el.innerHTML.replace(new RegExp(re), fixed);
  }, [DATE_RE.source, FIXED_DATE]);
  await page.locator('p.footer').evaluate((el, [re, fixed]) => {
    el.textContent = (el.textContent ?? '').replace(new RegExp(re), fixed);
  }, [DATE_RE.source, FIXED_DATE]);
}

// How often settleAi re-reads the page while waiting. Fine-grained enough to
// notice a row's text changing, coarse enough to cost nothing over 10 minutes.
const AI_POLL_MS = 500;

interface StuckRow {
  idx: string;
  text: string;
  /** Seconds from the row's own "Running … for Ns" timer, or null if absent. */
  elapsedS: number | null;
}

// public/dashboard.js renders a running row as `Running "<phase>" for <N>s`.
const ROW_ELAPSED_RE = /\bfor (\d+)s\b/;

// ai-status.js:339 — `RUN_ONE_TIMEOUT = TWIN ? 300000 : CMD_TIMEOUT * 3`. This
// is a MIRROR of a server constant the browser cannot read, so it is used only
// to add a hint; the raw elapsed seconds are always reported alongside it and
// the message names the source, so a reader can check rather than trust it.
const SERVER_ITEM_CAP_S = 300;
interface AiProgress {
  /** Visible loading markers left in the active tab. 0 means settled. */
  pending: number;
  /** One entry per visible row that still carries a loading marker. */
  stuck: StuckRow[];
}

/**
 * Read how far the active tab's AI stream has got.
 *
 * `pending` is the settle condition itself; `stuck` is only for the failure
 * message, so a timeout can name the rows instead of just the selector.
 */
async function readAiProgress(page): Promise<AiProgress> {
  return page.evaluate(() => {
    const active = document.querySelector('[id^="tab-"].active') || document;
    const pending = [...active.querySelectorAll('.status-text.loading, .status-loading')]
      .filter((el) => (el as HTMLElement).offsetParent !== null).length;
    const stuck = ([...active.querySelectorAll('tr[data-idx]')] as HTMLElement[])
      .filter((row) => row.offsetParent !== null)
      .filter((row) => row.querySelector('.status-text.loading, .status-loading'))
      .map((row) => {
        const text = (row.querySelector('.status-text')?.textContent ?? '')
          .replace(/\s+/g, ' ').trim();
        const elapsed = /\bfor (\d+)s\b/.exec(text);
        return {
          idx: row.getAttribute('data-idx') ?? '?',
          text: text.slice(0, 80),
          elapsedS: elapsed ? Number(elapsed[1]) : null,
        };
      });
    return { pending, stuck };
  });
}

/**
 * Turn a settle timeout into something a person can act on: which rows never
 * finished, what they still say, and whether anything moved while we waited.
 *
 * "Some rows moved" means the stream is alive and the budget is the problem.
 * "Nothing moved" means no ai-done/ai-error is arriving at all, which is a
 * server or baseline bug that a bigger budget will never fix.
 */
function describeStuckRows(first: AiProgress, latest: AiProgress, everChanged: Set<string>): string {
  const seconds = Math.round(AI_SETTLE_TIMEOUT_MS / 1000);
  const stillStuck = new Set(latest.stuck.map((row) => row.idx));
  const cleared = first.stuck.filter((row) => !stillStuck.has(row.idx)).length;
  // A row whose own timer has run past the server's per-item cap is the one case
  // a bigger budget cannot help: the server already gave up on it and emitted
  // 'ai-error', so the row is still counting only because the page ignored that
  // event. Checked FIRST — otherwise "lots of other rows finished" reads as a
  // budget problem and sends the reader at the wrong thing.
  const abandoned = latest.stuck.filter(
    (row) => row.elapsedS !== null && row.elapsedS > SERVER_ITEM_CAP_S,
  );
  const verdict = abandoned.length
    ? `${abandoned.length} row(s) are past the server's per-item cap `
      + `(~${SERVER_ITEM_CAP_S}s, RUN_ONE_TIMEOUT in ai-status.js) and still counting `
      + '— the server already emitted ai-error for them and the page did not release '
      + 'the row. An app bug, not a budget: raising the budget cannot fix it'
    : everChanged.size || cleared
      ? `${cleared} row(s) finished and ${everChanged.size} changed text while waiting `
        + '— the stream is alive, so this is a budget or cold-cache problem'
      : 'nothing finished and no row changed text — no ai-done/ai-error is arriving, '
        + 'which a longer budget will not fix';
  // Summarise rather than list. A real failure had 37 stuck rows, which listed in
  // full is several thousand characters of mostly-identical "queued…" — and at
  // that size the per-row list is the least useful part. What separates "the
  // queue is backed up behind CONCURRENCY (ai-status.js)" from "each row is slow"
  // is how many rows never STARTED versus how many are mid-flight, so lead with
  // that and show only the oldest few, which are the ones holding the wait open.
  const running = latest.stuck.filter((row) => row.elapsedS !== null);
  const queued = latest.stuck.length - running.length;
  const oldestS = running.reduce((max, row) => Math.max(max, row.elapsedS ?? 0), 0);
  const shape = [
    queued ? `${queued} never started ("queued…")` : '',
    running.length ? `${running.length} mid-flight (oldest ${oldestS}s)` : '',
  ].filter(Boolean).join(', ');
  const EXAMPLES = 4;
  const shown = [...latest.stuck]
    .sort((a, b) => (b.elapsedS ?? -1) - (a.elapsedS ?? -1))
    .slice(0, EXAMPLES)
    .map((row) => `#${row.idx}${row.elapsedS === null ? '' : ` @${row.elapsedS}s`} ${JSON.stringify(row.text)}`)
    .join(', ');
  const more = latest.stuck.length > EXAMPLES ? `, and ${latest.stuck.length - EXAMPLES} more` : '';
  return `settleAi: ${latest.stuck.length} row(s) still loading after ${seconds}s. ${verdict}. `
    + `${shape}. Oldest: ${shown}${more}`;
}

/**
 * Drive the REAL AI stream to completion for the currently-active tab, then
 * wait until the finished page has stopped resizing, so the screenshot captures
 * genuine claude statuses on every visible row (not the "queued..." placeholder)
 * at a geometry that has stopped moving.
 *
 * Determinism: the control and experiment containers forward every gh/claude
 * call to one shared host-cmd-proxy that caches by (bin, args, stdin). Both
 * sides issue identical prompts (same GitHub data), so whichever runs a prompt
 * first caches it and the other side gets the identical text — the two
 * screenshots match. Call this AFTER switching to the tab you're capturing.
 *
 * Runs in EVERY category, like the rest of the body: visreg, audit, perf and
 * code_coverage all wait for the same finished page. Nothing here branches on
 * which pipeline is driving — a test that behaves differently per category is
 * measuring a different scenario in each.
 */
export async function settleAi(page): Promise<void> {
  // The lazy-loader only enqueues rows near the viewport. Force every VISIBLE
  // row in the active tab into the AI queue so the full-document screenshot
  // shows a real status on each one. Hidden rows (archived / auto-unimportant)
  // are skipped — they're not in the shot and would never clear their loading
  // marker.
  //
  // The POST carries `sid`, and the response IS checked. Both matter now:
  // /api/ai-enqueue used to answer {"ok":true} whether or not it enqueued
  // anything, so this fetch could be ignored. It no longer does — it 500s with
  // "No open AI stream for sid=…" — and a dropped enqueue that we do not notice
  // becomes a full-budget hang reported as "nothing finished", which is the
  // slowest possible way to learn about a one-line mismatch.
  const enqueueError = await page.evaluate(() => {
    const active = document.querySelector('[id^="tab-"].active') || document;
    const idxs = [...active.querySelectorAll('tr[data-idx]')]
      .filter((r) => (r as HTMLElement).offsetParent !== null)
      .map((r) => parseInt(r.getAttribute('data-idx') as string))
      .filter((n) => !Number.isNaN(n));
    if (!idxs.length) return null;
    // AI_STREAM_ID is a top-level `const` in public/dashboard.js. Classic
    // scripts put those in the realm's global LEXICAL scope: reachable by bare
    // name from another script in the same realm, but NOT as
    // window.AI_STREAM_ID — so do not "fix" this to a window lookup.
    if (typeof AI_STREAM_ID !== 'string') {
      return 'public/dashboard.js defined no AI_STREAM_ID — the page never opened an AI stream';
    }
    // Retry ONLY the stream-not-registered window, and only briefly.
    // dashboard.js:319-320 generates AI_STREAM_ID synchronously and then opens
    // the EventSource, but the server records the sid in `aiStreams` when it
    // HANDLES that request — so for a short moment the id exists on the page and
    // not on the server, and an enqueue against it 500s with "No open AI stream".
    // The page's own lazy flush hits the same window (dashboard.js:604 fires
    // 50ms after load) and that is an APP bug for whoever owns the sid change;
    // this only covers the harness's own POST, which is a second, independent
    // caller and would still race even after the page is fixed.
    // Every other failure still throws on the first response: a retry loop that
    // swallowed a real mismatch would put us back to diagnosing a one-line bug
    // as a full-budget hang.
    const attempt = () => fetch('/api/ai-enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ indices: idxs, sid: AI_STREAM_ID }),
    }).then((resp) => (resp.ok ? null : resp.text().then((body) => `POST /api/ai-enqueue -> ${resp.status} ${body}`)));
    // Anonymous on purpose: esbuild's keepNames rewrites a NAMED function in
    // here to `__name(fn, '…')`, and `__name` exists in node, not in the page.
    const retry = (left: number): Promise<string | null> => attempt().then((err) => {
      if (!err || !err.includes('No open AI stream') || left === 0) return err;
      return new Promise((r) => setTimeout(r, 100)).then(() => retry(left - 1));
    });
    return retry(20);
  });
  if (enqueueError) throw new Error(`settleAi: enqueue failed, so no row will ever finish. ${enqueueError}`);
  // ai-done replaces the "queued..." text and drops the .loading / .status-loading
  // classes per row. Wait until no VISIBLE row in the active tab is still
  // loading — i.e. every shown status/branch/CI cell holds its real result.
  //
  // Polled here rather than handed to page.waitForFunction so that a failure can
  // say WHICH rows never finished and whether they moved. A bare waitForFunction
  // timeout cannot distinguish the three cases that actually matter:
  //   budget too tight  -> rows are progressing, just not done yet
  //   cold cache        -> rows stuck, but text still changing as claude answers
  //   app bug           -> rows stuck and nothing changing, no events arriving
  // The last one is real: an 'ai-error' on the control baseline leaves the row's
  // .status-loading class on forever, so this wait can be unreachable rather
  // than slow, and no budget fixes that. See the run-abtests skill.
  //
  // Warm cache: every row's claude answer is already cached, so this is a
  // handful of seconds. A COLD tab does not belong in a normal run — that is
  // what the WARM_CACHE suite is for, and it raises this constant for itself.
  const first = await readAiProgress(page);
  let latest = first;
  let previous = new Map(first.stuck.map((row) => [row.idx, row.text]));
  const everChanged = new Set<string>();
  const deadline = Date.now() + AI_SETTLE_TIMEOUT_MS;

  while (latest.pending > 0 && Date.now() < deadline) {
    await page.waitForTimeout(AI_POLL_MS);
    latest = await readAiProgress(page);
    for (const row of latest.stuck) {
      if (previous.has(row.idx) && previous.get(row.idx) !== row.text) everChanged.add(row.idx);
    }
    previous = new Map(latest.stuck.map((row) => [row.idx, row.text]));
  }

  if (latest.pending > 0) {
    throw new Error(describeStuckRows(first, latest, everChanged));
  }
  // Deliberately NO cross-side barrier here. /inflight is one global counter for
  // the whole proxy (both containers, every test in the run), so at parallelism > 1
  // it waits on unrelated tests and fails on their work, while a quiet gap before
  // the sibling side starts satisfies it without proving anything. What makes the
  // two sides agree is the proxy cache — identical prompt, identical text.
  //
  // The BACKGROUND SCAN outlives settleAi. drainScanQueue is fed from the
  // 'ai-done' handler, so it only starts as rows finish, and it then appends a
  // clone badge, diverge chips and the chat/IDE buttons to rows one at a time.
  // None of that has a loading placeholder — a row whose scan has not run yet
  // looks identical to a row with no clone — so "no loading markers left" is
  // satisfied while the page is still being decorated.
  //
  // That is measurable: 'Pull requests tab' captured 1 clone badge at desktop and
  // 3 at tablet/phone in the same run, with identical row counts. The shot was
  // taken mid-decoration.
  //
  // #scan-status is the page's own answer — shown while the queue is draining,
  // hidden when it is empty. Waiting for it here means every test inherits a
  // fully-decorated page instead of racing the queue.
  //
  // Read the INLINE style, not the computed one: FREEZE_CSS hides this element
  // for the capture (see there for why), so `waitFor({ state: 'hidden' })` would
  // pass instantly and this wait would silently stop waiting for anything.
  // `setScanStatus()` in public/dashboard.js writes el.style.display directly,
  // and no stylesheet can overwrite that attribute — so it stays a true readout
  // of the queue whatever we paint on top.
  await page.waitForFunction(
    () => document.getElementById('scan-status')?.style.display === 'none',
    null,
    { timeout: SCAN_DRAIN_TIMEOUT_MS },
  );

  // ai-phase ran a per-second "Running for Ns" timer and ai-done may have
  // re-shown rows; re-freeze so nothing animates during the capture.
  await page.addStyleTag({ content: FREEZE_CSS });
  // "No loading marker left" is the first success signal, not the last: rows
  // that just swapped placeholder text for a multi-line claude status are still
  // changing the page's height. Wait for that to stop before capturing.
  await waitForStableElementSize(page.locator('body'));
}

/** Click a dashboard tab — a real user action, so it annotates. */
export async function switchTab(page, annotate, tab: string): Promise<void> {
  await annotate(`switching to the ${tab} tab`);
  await page.locator(`.nav-tab[data-tab="${tab}"]`).click();
  await page.waitForSelector(`#tab-${tab}.active`, { state: 'visible', timeout: 10_000 });
}

/**
 * Wait until a tab's section headings have settled on exactly `expected`
 * collapsed sections and the tab has stopped resizing.
 *
 * Folding is a class flip plus a height collapse per section; the first `.folded`
 * element appears while the rest are still animating, so waiting on "one exists"
 * captures a half-folded page.
 */
export async function waitForFoldedSections(page, tab: string, expected: number): Promise<void> {
  await page.waitForFunction(
    ([selector, count]) => document.querySelectorAll(selector).length === count,
    [`#tab-${tab} h2.folded`, expected] as const,
    { timeout: 10_000 },
  );
  await waitForStableElementSize(page.locator(`#tab-${tab}`));
}

/**
 * Let the two correspondence write endpoints reach the real server, for tests
 * that build their own fixture by clicking.
 *
 * Safe ONLY with a `?test_run_id=<8 hex>` on the page URL: server.js `runDataDir()`
 * then routes those writes into `data/test-runs/<id>/`, so they cannot be seen by
 * another run, by the other twin, or by a retry (which passes a fresh id). Without
 * the id the server writes to the real `data/` — so this refuses to install.
 *
 * Registered AFTER `stubMutatingEndpoints`, and Playwright matches the most
 * recently added route first, so this wins for these two paths only. The other
 * four mutating endpoints stay stubbed.
 */
export async function allowCorrespondenceWrites(ctx: BeforeNavigateContext): Promise<void> {
  await ctx.context.route(/\/api\/correspondence-(archive|unimportant)/, (route) => {
    const url = route.request().url();
    // The safety property is "this write cannot land in the real data/", and
    // server.js runDataDir() decides that purely on the shape of the id: an
    // 8-hex value routes to data/test-runs/<id>/, anything else falls back to
    // data/. So assert the shape, not a particular value — startOwnRunDirectory
    // mints a different one per test instance and nothing here could know it.
    if (!/[?&]test_run_id=[a-f0-9]{8}(?:[&#]|$)/.test(url)) {
      throw new Error(`correspondence write without an 8-hex test_run_id: ${url}`);
    }
    return route.continue();
  });
}

/**
 * Let the period <select> reach the real server, for the one test whose subject
 * is the period round trip.
 *
 * Same contract as allowCorrespondenceWrites above, and same reason for the
 * guard: `?test_run_id=<8 hex>` routes the write to `data/test-runs/<id>/period
 * .json`, so it cannot repoint the real dashboard's time window, the other
 * twin's, or a later run's. Without the id the server writes the real
 * data/period.json — so this refuses to install.
 *
 * Registered AFTER `stubMutatingEndpoints`; Playwright matches the most
 * recently added route first, so this wins for /api/period only.
 *
 * The rest of the suite keeps the stub. Changing the period re-runs the five gh
 * searches that take a `since` (server.js `periodToSince`), so every test that
 * did this would be paying for a second, differently-keyed set of gh answers.
 */
export async function allowPeriodWrites(ctx: BeforeNavigateContext): Promise<void> {
  await ctx.context.route(/\/api\/period(?:[?#]|$)/, (route) => {
    const url = route.request().url();
    if (!/[?&]test_run_id=[a-f0-9]{8}(?:[&#]|$)/.test(url)) {
      throw new Error(`period write without an 8-hex test_run_id: ${url}`);
    }
    return route.continue();
  });
}

/**
 * Hold every /api/repo-scan open for this side, so the page stays visibly
 * "scanning" instead of racing the six seconds a real scan takes.
 *
 * The handler deliberately never continues, fulfills or aborts. Aborting would
 * reject the page's fetch, and an unhandled rejection is a console error, which
 * browserConsole.failOn turns into a failure.
 *
 * A REGEX, not the glob `**\/api\/repo-scan` this used to be. Both callers of
 * this endpoint append a query string — `/api/repo-scan?sid=…`
 * (public/dashboard.js:368, public/repo-picker.js:63) — and a glob that ends at
 * the path does not reliably match a URL that continues into `?sid=`. The
 * effect of missing is silent and looks like flake, not like a broken stub: the
 * scan simply completes as usual, the indicator goes dark a few seconds later,
 * and whether the screenshot caught it lit comes down to which container was
 * busier. That is exactly how 'Background scan indicator' failed — 219 diff
 * pixels, lit on one side only, in a suite where it had passed in isolation.
 */
export async function holdRepoScanOpen(ctx: BeforeNavigateContext): Promise<void> {
  await ctx.context.route(/\/api\/repo-scan(?:[?#]|$)/, () => {});
}

/**
 * Put THIS test instance on its own server-side correspondence directory.
 *
 * Call it first in the body of any test that archives for real. It re-navigates
 * the page with a fresh `?test_run_id=<8 hex>`, which server.js runDataDir()
 * turns into `data/test-runs/<id>/` for the document GET, the writes, and the
 * popup's list alike.
 *
 * Per INSTANCE, not per file, and that distinction is the whole point. The id
 * used to be one module-level constant, so all ten archive-path units (three
 * tests x their viewports x --burn) shared one directory and each one archived
 * another row into it. Sequentially that still matched, because both twins
 * replayed the same order; at parallelism > 1 the interleaving differs per side
 * and it stops matching — observed directly as 'Archived items popup' capturing
 * "Archived items (6)" against "Archived items (7)" on identical code.
 *
 * A fresh directory is also EMPTY, so each of these tests now captures exactly
 * the rows it archived itself rather than those plus whatever ran before it.
 *
 * Cost is one extra dashboard render (~2s warm): the id has to be on the
 * document request, and `startingPath` is a static string decided at import.
 */
export async function startOwnRunDirectory(page): Promise<void> {
  const url = new URL(page.url());
  url.searchParams.set('test_run_id', randomBytes(4).toString('hex'));
  await page.goto(url.toString());
}

/**
 * Fail a test because the ENVIRONMENT does not provide a scenario it needs.
 *
 * Use this instead of stubbing the data. A stub renders the missing state and
 * produces a green screenshot of something that never came from the app, so the
 * shot asserts nothing and the setup gap stays invisible. A failure that names
 * the missing scenario and says how to create it is worth more than a pass.
 *
 * The message is addressed to the human who owns the environment, because these
 * gaps are things no test can arrange for itself — read-only mounts, git state,
 * live GitHub data.
 */
export function requireScenario(opts: {
  /** What the test looked for and did not find. */
  missing: string[];
  /** Why it is absent — the mechanism, not the symptom. */
  because: string;
  /** The concrete change that would make this pass, and where to make it. */
  setup: string;
}): never {
  throw new Error(
    [
      `SETUP REQUIRED — this test cannot pass until the environment provides it.`,
      ``,
      `  missing: ${opts.missing.join(', ')}`,
      `  because: ${opts.because}`,
      `  to fix:  ${opts.setup}`,
      ``,
      `This is deliberately not stubbed: fabricated data would turn this into a`,
      `green screenshot of something the app never produced.`,
    ].join('\n'),
  );
}
