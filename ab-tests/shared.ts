// Shared helpers for the GitHub Status AB tests. The app is a single-page
// dashboard whose "pages" are client-side tabs, so each tab gets one test file.
//
// Tests drive the REAL AI stream and repo scans to completion (settleAi) rather
// than blocking them — a snapshot of the placeholder state shows none of the UI
// under test. Both twins match because they share one caching cmd-proxy.
//
// Only the state-mutating POSTs are stubbed. The AI stream itself still writes
// claude's verdicts into the container's data/; the warm-up run seeds that, and
// it is a documented prerequisite. Tests that want writes ISOLATED ask for
// `?test_run_id` — see startOwnRunDirectory.

import { randomBytes } from 'node:crypto';
import type { BeforeNavigateContext, TestType } from 'shaka-shared';
import { installRequestBlocking, waitForStableElementSize } from 'shaka-shared';

/** FREEZE_CSS without the scan-indicator rule, for the test whose subject IS it. */
export const FREEZE_CSS_SHOWING_SCAN_INDICATOR =
  '*,*::before,*::after{animation:none!important;transition:none!important}'
  + '#_err{visibility:hidden!important}'
  // A focused input's caret blinks on the browser's clock, not a CSS animation,
  // so the two sides can capture it in opposite phases.
  + '*{caret-color:transparent!important}'
  // shaka-perf captures a selector by scrolling it into view and clipping to its
  // box, which puts a tall element's TOP at y=0 — directly under .sticky-header
  // (sticky, z-index 100, 82px), which then paints over the first 82px of the
  // shot. `position:static` stops it painting there without reflowing anything,
  // so the tests whose subject IS the header still capture it unchanged.
  + '.sticky-header{position:static!important}';

export const FREEZE_CSS = FREEZE_CSS_SHOWING_SCAN_INDICATOR
  // #scan-status is global, not per-tab: PRS rows keep streaming behind a test
  // that switched tabs and re-light it after settleAi returned. Whether it is
  // lit at capture time is a race between the containers, and at narrow widths
  // it wraps the header and shifts the whole document.
  //
  // display:none, so both sides lay out as they do when the queue is idle. This
  // does not weaken settleAi's drain wait — that reads the inline style, which
  // CSS cannot touch.
  + '#scan-status{display:none!important}';

export const DOCUMENT_CAPTURE = ['document'];

const DESKTOP_ONLY = ['desktop'] satisfies [string, ...string[]];

const ALL_CATEGORIES = [
  'perf',
  'visreg',
  'accessibility',
  'audit',
  'code_coverage',
] satisfies TestType[];

/**
 * Declared by public/dashboard.js at the top level of a classic script, which
 * puts it in the realm's global LEXICAL scope — reachable by bare name from
 * page.evaluate, but NOT as window.AI_STREAM_ID. Do not "fix" it to a window
 * lookup.
 */
declare const AI_STREAM_ID: string | undefined;

// Every budget below is sized for a WARM proxy cache. The cold case has its own
// suite (warm-cache.abtest.ts), which also flips these to the generous values.
export const WARM_CACHE = process.env.WARM_CACHE === 'true';

/** Cap for the /api/status render. Exported because `/?logs` runs the same pipeline. */
export const RENDER_TIMEOUT_MS = WARM_CACHE ? 180_000 : 60_000;

/** `/?logs` is the one route the clone-index memo skips, so it pays a full git scan every time. */
export const LOGS_RENDER_TIMEOUT_MS = WARM_CACHE ? 240_000 : 120_000;

/** Cap for /api/repo-scan — a local git walk, so the proxy cache does nothing for it. */
export const SCAN_TIMEOUT_MS = WARM_CACHE ? 120_000 : 30_000;

/** Cap for a purely client-side DOM reaction. Slower than this is a broken page, not a slow one. */
export const UI_TIMEOUT_MS = 10_000;

/**
 * Cap for a UI transition waiting on ONE server round trip. Deliberately far
 * larger than UI_TIMEOUT_MS: these leave the browser, and the server is shared
 * with every other instance in the run. Nothing healthy pays this.
 */
export const UI_ROUNDTRIP_TIMEOUT_MS = 45_000;

// The scan queue drains one row at a time and only starts after the AI settles,
// so it gets its own budget rather than eating AI_SETTLE_TIMEOUT_MS.
const SCAN_DRAIN_TIMEOUT_MS = WARM_CACHE ? 300_000 : 120_000;

const AI_SETTLE_TIMEOUT_MS = WARM_CACHE ? 600_000 : 75_000;

/**
 * Tag a test with the perf suite it belongs to. Perf costs 20 lighthouse samples
 * per viewport per twin, so every opt-in multiplies the run.
 *
 * 'essential' → always measures perf. 'all' → only when ALL_PERF_TESTS=true.
 */
export function perfTestSuite(
  suite: 'essential' | 'all',
  types: TestType[] = ALL_CATEGORIES,
): TestType[] {
  const measuresPerf = suite === 'essential' || process.env.ALL_PERF_TESTS === 'true';
  return measuresPerf ? types : types.filter((type) => type !== 'perf');
}

/**
 * Narrow EVERY category to the same viewports.
 *
 * perf/audit viewports must be a SUBSET of the visreg ones — a perf number from
 * a viewport no screenshot captured has no evidence behind it. Overriding
 * `visreg` alone is the easy mistake, because withMandatoryTestTypes force-adds
 * audit and code_coverage, which keep inheriting the file-level list.
 */
export function narrowViewports(viewports: [string, ...string[]]) {
  return {
    visreg: { viewports },
    perf: { viewports },
    audit: { viewports },
    accessibility: { viewports },
  };
}

export function desktopOnlyViewports() {
  return narrowViewports(DESKTOP_ONLY);
}

const MUTATING_ENDPOINTS = [
  '/api/chat',                       // git checkout/pull/clone, write prompt files, launch IDE
  '/api/open-ide',
  '/api/repo-sync',                  // mutate a local clone's working tree/branch
  '/api/correspondence-archive',
  '/api/correspondence-unimportant',
  '/api/period',
];

const MUTATING_ENDPOINT_ROUTE = new RegExp(
  `(${MUTATING_ENDPOINTS.map((path) => path.replace(/\//g, '\\/')).join('|')})(?:[?#]|$)`,
);

/**
 * Answer the write endpoints with `{}`. Keyed on METHOD: two of these paths also
 * answer GET, and that GET is the read-only list the popups render — stubbing it
 * fed them `{}` and they threw on the missing array.
 */
async function stubMutatingEndpoints(context): Promise<void> {
  await context.route(MUTATING_ENDPOINT_ROUTE, (route) => {
    if (route.request().method() === 'GET') return route.continue();
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

/** The audit engine reuses chromium's user-data-dir, so a prior test's activeTab/foldState leaks in. */
async function clearPersistedUiState(context): Promise<void> {
  await context.addInitScript(() => {
    // Context init scripts also run on about:blank, where any storage access
    // throws SecurityError and fails the test as an uncaught page error.
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      localStorage.clear();
      sessionStorage.clear();
    }
  });
}

/**
 * The file-level `beforeNavigate`, as a callable function. A per-test
 * `config.shared.beforeNavigate` REPLACES this rather than running after it, so
 * any test with its own setup must call this first.
 */
export async function applyGlobalBeforeNavigate(ctx: BeforeNavigateContext): Promise<void> {
  await installRequestBlocking(ctx.context, ['/recaptcha/']);
  await clearPersistedUiState(ctx.context);
  await stubMutatingEndpoints(ctx.context);
}

/**
 * Wait for the server-rendered page, freeze it, and pin its clock-derived text.
 * Call this first in every test.
 *
 * @param freezeCss defaults to FREEZE_CSS; only the scan-indicator test differs.
 */
export async function settleDashboard(page, freezeCss: string = FREEZE_CSS): Promise<void> {
  await page.waitForSelector('.nav-tabs', { state: 'visible', timeout: RENDER_TIMEOUT_MS });
  await page.waitForSelector('p.footer', { state: 'attached', timeout: RENDER_TIMEOUT_MS });
  // /api/status renders via document.write, so p.footer is attached while
  // dashboard.js and repo-picker.js (emitted after it) are still pending.
  await page.waitForFunction(() => document.readyState === 'complete', null, { timeout: RENDER_TIMEOUT_MS });
  await page.addStyleTag({ content: freezeCss });
  // The page renders today's date to the minute; the two sides capture seconds
  // apart, so a minute rollover between them diffs.
  const DATE_RE = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/;
  const FIXED_DATE = '2026-01-01 00:00';
  await page.locator('h1').first().evaluate((el, [re, fixed]) => {
    el.innerHTML = el.innerHTML.replace(new RegExp(re), fixed);
  }, [DATE_RE.source, FIXED_DATE]);
  await page.locator('p.footer').evaluate((el, [re, fixed]) => {
    el.textContent = (el.textContent ?? '').replace(new RegExp(re), fixed);
  }, [DATE_RE.source, FIXED_DATE]);
}

const AI_POLL_MS = 500;

interface StuckRow {
  idx: string;
  text: string;
  /** Seconds from the row's own "Running … for Ns" timer, or null if absent. */
  elapsedS: number | null;
}

// Mirror of RUN_ONE_TIMEOUT in ai-status.js — used only for a hint, with the raw
// elapsed seconds always reported alongside it.
const SERVER_ITEM_CAP_S = 300;

interface AiProgress {
  /** Visible loading markers left in the active tab. 0 means settled. */
  pending: number;
  stuck: StuckRow[];
}

/** `pending` is the settle condition; `stuck` exists only for the failure message. */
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
 * Turn a settle timeout into something actionable. The three cases that matter:
 * rows past the server's per-item cap (an app bug no budget fixes), rows still
 * moving (a budget problem), and nothing moving at all (no events arriving).
 */
function describeStuckRows(first: AiProgress, latest: AiProgress, everChanged: Set<string>): string {
  const seconds = Math.round(AI_SETTLE_TIMEOUT_MS / 1000);
  const stillStuck = new Set(latest.stuck.map((row) => row.idx));
  const cleared = first.stuck.filter((row) => !stillStuck.has(row.idx)).length;
  // Checked FIRST — otherwise "lots of other rows finished" reads as a budget
  // problem and sends the reader at the wrong thing.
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
  // Summarised, not listed: what separates "queue backed up behind CONCURRENCY"
  // from "each row is slow" is how many never STARTED versus how many are
  // mid-flight, so lead with that and show only the oldest few.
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
 * Drive the REAL AI stream to completion for the ACTIVE tab, then wait until the
 * page has stopped resizing. Call it AFTER switching to the tab you're
 * capturing. Runs in every category — a test that behaves differently per
 * pipeline is measuring a different scenario in each.
 */
export async function settleAi(page): Promise<void> {
  // The page's lazy loader only enqueues rows near the viewport, so force every
  // VISIBLE row in. Hidden rows are skipped: they are not in the shot and would
  // never clear their loading marker.
  const enqueueError = await page.evaluate(() => {
    const active = document.querySelector('[id^="tab-"].active') || document;
    const idxs = [...active.querySelectorAll('tr[data-idx]')]
      .filter((r) => (r as HTMLElement).offsetParent !== null)
      .map((r) => parseInt(r.getAttribute('data-idx') as string))
      .filter((n) => !Number.isNaN(n));
    if (!idxs.length) return null;
    if (typeof AI_STREAM_ID !== 'string') {
      return 'public/dashboard.js defined no AI_STREAM_ID — the page never opened an AI stream';
    }
    const attempt = () => fetch('/api/ai-enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ indices: idxs, sid: AI_STREAM_ID }),
    }).then((resp) => (resp.ok ? null : resp.text().then((body) => `POST /api/ai-enqueue -> ${resp.status} ${body}`)));
    // Retry ONLY the stream-not-registered window: the page mints AI_STREAM_ID
    // and opens the EventSource synchronously, but the server records the sid
    // when it HANDLES that request, so briefly the id exists on the page and not
    // on the server. Every other failure throws on the first response — a retry
    // loop that swallowed a real mismatch would turn a one-line bug into a
    // full-budget hang.
    //
    // Anonymous on purpose: esbuild's keepNames rewrites a NAMED function here
    // to `__name(fn, …)`, and `__name` exists in node, not in the page.
    const retry = (left: number): Promise<string | null> => attempt().then((err) => {
      if (!err || !err.includes('No open AI stream') || left === 0) return err;
      return new Promise((r) => setTimeout(r, 100)).then(() => retry(left - 1));
    });
    return retry(20);
  });
  if (enqueueError) throw new Error(`settleAi: enqueue failed, so no row will ever finish. ${enqueueError}`);

  // Polled rather than handed to waitForFunction so a failure can say WHICH rows
  // never finished and whether they moved — see describeStuckRows.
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

  // The BACKGROUND SCAN outlives settleAi: it is fed from 'ai-done' and appends
  // clone badges, chips and the chat/IDE buttons one row at a time. None of that
  // has a loading placeholder, so "no loading markers left" is satisfied while
  // the page is still being decorated.
  //
  // Read the INLINE style, not the computed one: FREEZE_CSS hides this element,
  // so `waitFor({ state: 'hidden' })` would pass instantly and wait for nothing.
  await page.waitForFunction(
    () => document.getElementById('scan-status')?.style.display === 'none',
    null,
    { timeout: SCAN_DRAIN_TIMEOUT_MS },
  );

  await page.addStyleTag({ content: FREEZE_CSS });
  // Rows that just swapped placeholder text for a multi-line claude status are
  // still changing the page's height.
  await waitForStableElementSize(page.locator('body'));
}

/** Click a dashboard tab — a real user action, so it annotates. */
export async function switchTab(page, annotate, tab: string): Promise<void> {
  await annotate(`switching to the ${tab} tab`);
  await page.locator(`.nav-tab[data-tab="${tab}"]`).click();
  await page.waitForSelector(`#tab-${tab}.active`, { state: 'visible', timeout: 10_000 });
}

/** The first `.folded` appears while the rest are still animating, so wait for the exact count. */
export async function waitForFoldedSections(page, tab: string, expected: number): Promise<void> {
  await page.waitForFunction(
    ([selector, count]) => document.querySelectorAll(selector).length === count,
    [`#tab-${tab} h2.folded`, expected] as const,
    { timeout: 10_000 },
  );
  await waitForStableElementSize(page.locator(`#tab-${tab}`));
}

/**
 * Let the correspondence writes reach the real server, for tests that build
 * their own fixture by clicking.
 *
 * Registered AFTER stubMutatingEndpoints; Playwright matches the most recently
 * added route first, so this wins for these two paths only.
 */
export async function allowCorrespondenceWrites(ctx: BeforeNavigateContext): Promise<void> {
  await ctx.context.route(/\/api\/correspondence-(archive|unimportant)/, (route) => {
    const url = route.request().url();
    // Assert the SHAPE, not a value: runDataDir() routes an 8-hex id to
    // data/test-runs/<id>/ and anything else to the real data/, and
    // startOwnRunDirectory mints a different id per instance.
    if (!/[?&]test_run_id=[a-f0-9]{8}(?:[&#]|$)/.test(url)) {
      throw new Error(`correspondence write without an 8-hex test_run_id: ${url}`);
    }
    return route.continue();
  });
}

/**
 * Same contract, for the period <select>. The rest of the suite keeps the stub:
 * changing the period re-runs the five gh searches that take a `since`, so every
 * test that did this would pay for a second, differently-keyed set of answers.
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
 * Hold every /api/repo-scan open, so the page stays visibly "scanning".
 *
 * The handler never continues, fulfills or aborts: aborting would reject the
 * page's fetch, and the unhandled rejection is a console error that fails the
 * test. A REGEX, not a glob — both callers append `?sid=`, and a glob ending at
 * the path does not reliably match that. Missing looks like flake, not a broken
 * stub: the scan just completes and the indicator goes dark.
 */
export async function holdRepoScanOpen(ctx: BeforeNavigateContext): Promise<void> {
  await ctx.context.route(/\/api\/repo-scan(?:[?#]|$)/, () => {});
}

/**
 * Put THIS instance on its own server-side data directory, by re-navigating with
 * a fresh `?test_run_id`.
 *
 * Per INSTANCE, not per file — that is the whole point. One shared id meant every
 * unit archived another row into the same directory, which matched sequentially
 * but not at parallelism > 1. Costs one extra render (~2s warm), because the id
 * has to be on the document request and `startingPath` is static.
 */
export async function startOwnRunDirectory(page): Promise<void> {
  const url = new URL(page.url());
  url.searchParams.set('test_run_id', randomBytes(4).toString('hex'));
  await page.goto(url.toString());
}

/**
 * Fail because the ENVIRONMENT does not provide a scenario, instead of stubbing
 * the data. A stub produces a green screenshot of something that never came from
 * the app, and the setup gap stays invisible.
 */
export function requireScenario(opts: {
  missing: string[];
  /** Why it is absent — the mechanism, not the symptom. */
  because: string;
  /** The concrete change that would make this pass, and where. */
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
