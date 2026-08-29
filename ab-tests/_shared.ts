// ───────────────────────────────────────────────────────────────────────────
// Shared helpers for the GitHub Status visreg tests. The app is a single-page
// dashboard whose "pages" are client-side tabs (Pull Requests / Issues /
// Correspondence / Checkouts), so each test file covers one tab.
//
// DETERMINISM + SAFETY: the page renders server-side via /api/status, then an
// AI stream (/api/ai-stream) and repo scans (/api/repo-scan) asynchronously
// rewrite the status/branch/CI cells with real claude output and per-second
// "Running for Ns" timers. We do NOT block those — a snapshot of the
// placeholder state shows none of the UI under test. Instead every test drives
// them to completion (settleAi) and captures the finished page; both sides come
// out identical because the twin containers share one caching cmd-proxy.
// Only the state-MUTATING endpoints are mocked (blockDynamic), so no test can
// alter local files. Same treatment in every category — see settleAi.
//
// Buttons we deliberately DO NOT click (they alter local files / spawn procs):
//   • "chat" / IDE buttons (inlineChat/inlineIDE → /api/chat, /api/open-ide):
//     git checkout/pull/clone, write prompt files, launch a terminal/IDE.
//   • Repo-picker "Checkout branch" / "Pull latest" / "Clone" (→ /api/repo-sync,
//     /api/chat): mutate a local clone's working tree/branch.
//   • "ARCHIVE" / unarchive / mark-important (→ /api/correspondence-*): write
//     JSON under data/.
//   • Period <select> (→ /api/period): writes data/period.json and reloads.
// We DO open the repo-picker dialog (its checkout button only runs a READ-ONLY
// /api/repo-scan) and snapshot it, without touching its inner action buttons.
// ───────────────────────────────────────────────────────────────────────────

export const FREEZE_CSS = '*,*::before,*::after{animation:none!important;transition:none!important}'
  // Replaces the removed `hideSelectors: ['#_err']`: the dashboard's error
  // banner must never diff a snapshot. As CSS it also covers a banner that
  // appears after this stylesheet is added.
  + '#_err{visibility:hidden!important}';

// Endpoints that mutate state (local files, working trees, spawned procs). We
// intercept ONLY these — and only their NON-GET methods — with a benign mock so
// no test can change anything by accident. Everything else — the page, /api/status, the real AI stream
// (/api/ai-stream + /api/ai-enqueue) and the read-only /api/repo-scan — hits
// the real server, so screenshots capture genuine claude output.
const MUTATING_ENDPOINTS = new Set([
  '/api/chat',                       // POST: git checkout/pull/clone, write prompt files, launch IDE
  '/api/open-ide',                   // POST: launch a terminal/IDE
  '/api/repo-sync',                  // POST: mutate a local clone's working tree/branch
  '/api/correspondence-archive',     // POST: write archive JSON under data/
  '/api/correspondence-unimportant', // POST: write unimportant JSON under data/
  '/api/period',                     // POST: write data/period.json and reload
]);

// Two of those paths ALSO answer GET, and that GET is the read-only list the
// archived / unimportant popups render (server.js routes them separately by
// method). Mocking the GET fed those popups `{}` and they threw on the missing
// array — so the mock is keyed on the method that actually writes.

// Block the mutating endpoints (above) with a mock response; let the read-only
// + AI endpoints reach the real server so the dashboard fills with live claude
// statuses. `allow` un-blocks specific paths if a test ever needs one of the
// mutating endpoints to pass through (none currently do).
export async function blockDynamic(context, allow: string[] = []) {
  // The audit engine reuses chromium's user-data-dir across tests, so a prior
  // test's `activeTab` / `foldState-<tab>` can leak in and ride through
  // restoreFoldState() on render. Clear it BEFORE any page script runs, so the
  // page renders with no .folded classes and no surprising active-tab — and
  // settleDashboard doesn't have to loop through stale DOM to undo it.
  await context.addInitScript(() => {
    // Context-level init scripts also run on about:blank and other opaque-origin
    // documents, where ANY storage access throws SecurityError — which now
    // counts as an uncaught page error and fails the test. Storage only means
    // anything on the app's own http(s) document.
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      localStorage.clear();
      sessionStorage.clear();
    }
  });
  await context.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    const mutates = route.request().method() !== 'GET';
    if (mutates && MUTATING_ENDPOINTS.has(path) && !allow.includes(path)) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    return route.continue();
  });
}

// Wait for the server-rendered page, then freeze it. The page is otherwise
// inert because the dynamic endpoints are blocked.
export async function settleDashboard(page, annotate) {
  // /api/status is heavy (many gh calls + a git scan of every mounted checkout)
  // and renders the page via document.write only on success, so give it
  // generous time; a transient gh failure leaves the loading screen up, which
  // the engine retries (its timing-dependent logs differ between the two sides).
  annotate('waiting for shell render (/api/status gh calls)');
  await page.waitForSelector('.nav-tabs', { state: 'visible', timeout: 120_000 });
  annotate('waiting for full render (footer present)');
  await page.waitForSelector('p.footer', { state: 'attached', timeout: 120_000 });
  // /api/status renders the page with document.write, which reopens the
  // document — so `p.footer` is attached while /public/dashboard.js and
  // /public/repo-picker.js (emitted AFTER it) are still pending. Wait for the
  // reopened document to finish loading, or the body can end before the app's
  // JS has run at all: code_coverage then drains only the inline scripts.
  annotate('waiting for rewritten document to load');
  await page.waitForFunction(() => document.readyState === 'complete', null, { timeout: 120_000 });
  annotate('freezing animations site-wide (.loading too)');
  await page.addStyleTag({ content: FREEZE_CSS });
  // The page renders "today's date" down to the minute in the h1 and footer.
  // Control and experiment capture a few seconds apart, so if the minute rolls
  // over between them those strings diff. Pin them to a fixed value here (per
  // the rules: "overwrite the rendered text in testFn before capture" — don't
  // guard it; if the element is gone, let it throw).
  annotate('pinning date strings in title h1 and footer');
  const DATE_RE = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/;
  const FIXED_DATE = '2026-01-01 00:00';
  await page.locator('h1').first().evaluate((el, [re, fixed]) => {
    el.innerHTML = el.innerHTML.replace(new RegExp(re), fixed);
  }, [DATE_RE.source, FIXED_DATE]);
  await page.locator('p.footer').evaluate((el, [re, fixed]) => {
    el.textContent = (el.textContent ?? '').replace(new RegExp(re), fixed);
  }, [DATE_RE.source, FIXED_DATE]);
}

// Drive the REAL AI stream to completion for the currently-active tab, then
// wait for the host cmd-proxy to drain, so the screenshot captures genuine
// claude statuses on every visible row (not the "queued..." placeholder).
//
// Determinism: the control and experiment containers forward every gh/claude
// call to one shared host-cmd-proxy that caches by (bin, args, stdin). Both
// sides issue identical prompts (same GitHub data), so whichever runs a prompt
// first caches it and the other side gets the identical text — the two
// screenshots match. Call this AFTER switching to the tab you're capturing.
// Runs in EVERY category, like the rest of the body: visreg, audit, perf and
// code_coverage all wait for the same finished page. Nothing here branches on
// which pipeline is driving — a test that behaves differently per category is
// measuring a different scenario in each.
export async function settleAi(page, annotate) {
  // The lazy-loader only enqueues rows near the viewport. Force every VISIBLE
  // row in the active tab into the AI queue so the full-document screenshot
  // shows a real status on each one. Hidden rows (archived / auto-unimportant)
  // are skipped — they're not in the shot and would never clear their loading
  // marker.
  annotate('enqueuing visible rows for real AI processing');
  await page.evaluate(() => {
    const active = document.querySelector('[id^="tab-"].active') || document;
    const idxs = [...active.querySelectorAll('tr[data-idx]')]
      .filter((r) => (r as HTMLElement).offsetParent !== null)
      .map((r) => parseInt(r.getAttribute('data-idx') as string))
      .filter((n) => !Number.isNaN(n));
    if (idxs.length) {
      return fetch('/api/ai-enqueue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ indices: idxs }),
      });
    }
  });
  // ai-done replaces the "queued..." text and drops the .loading / .status-loading
  // classes per row. Wait until no VISIBLE row in the active tab is still
  // loading — i.e. every shown status/branch/CI cell holds its real result.
  annotate('waiting for real statuses to replace "queued..."');
  await page.waitForFunction(
    () => {
      const active = document.querySelector('[id^="tab-"].active') || document;
      const loaders = [...active.querySelectorAll('.status-text.loading, .status-loading')];
      return loaders.every((el) => (el as HTMLElement).offsetParent === null);
    },
    null,
    // On a warm proxy cache rows settle in seconds; this only needs to cover a
    // cold run, where a large tab makes real claude calls in CONCURRENCY-sized
    // waves behind the proxy's claude cap. Sits above the app's per-item
    // RUN_ONE_TIMEOUT; the per-test timeoutMs is the outer bound and one config
    // retry covers a cold first attempt that warms the cache.
    { timeout: 240_000 },
  );
  // Deliberately NO cross-side barrier here. /inflight is one global counter for
  // the whole proxy (both containers, every test in the run), so at parallelism > 1
  // it waits on unrelated tests and fails on their work, while a quiet gap before
  // the sibling side starts satisfies it without proving anything. What makes the
  // two sides agree is the proxy cache — identical prompt, identical text.
  //
  // ai-phase ran a per-second "Running for Ns" timer and ai-done may have
  // re-shown rows; re-freeze so nothing animates during the capture.
  annotate('re-freezing animations after the AI render');
  await page.addStyleTag({ content: FREEZE_CSS });
}

export async function switchTab(page, annotate, tab: string) {
  annotate(`switching to the ${tab} tab`);
  await page.locator(`.nav-tab[data-tab="${tab}"]`).click();
  await page.waitForSelector(`#tab-${tab}.active`, { state: 'visible', timeout: 10_000 });
}

// The capture directive every tab test shares: one full-document screenshot.
// (Was `baseVisreg` — `misMatchThreshold` now lives in abtests.config.ts as
// `visreg.mismatchThreshold`, `hideSelectors` in FREEZE_CSS.)
export const DOCUMENT_CAPTURE = ['document'];
