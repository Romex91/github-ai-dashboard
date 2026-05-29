// ───────────────────────────────────────────────────────────────────────────
// Shared helpers for the GitHub Status visreg tests. The app is a single-page
// dashboard whose "pages" are client-side tabs (Pull Requests / Issues /
// Correspondence / Checkouts), so each test file covers one tab.
//
// DETERMINISM + SAFETY: the page renders server-side via /api/status, then
// an AI stream (/api/ai-stream) and repo scans (/api/repo-scan) asynchronously
// rewrite the status/branch/CI cells with NON-deterministic claude output and
// per-second "Running for Ns" timers. We block those endpoints in onBefore so
// the page stays in its pristine, server-rendered state — identical on both
// sides and stable to screenshot. Blocking also guarantees no test can fire a
// state-mutating call. Only /api/status (which builds the page) is allowed.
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

export const FREEZE_CSS = '*,*::before,*::after{animation:none!important;transition:none!important}';

// Endpoints that mutate state (local files, working trees, spawned procs). We
// intercept ONLY these with a benign mock so no test can change anything by
// accident. Everything else — the page, /api/status, the real AI stream
// (/api/ai-stream + /api/ai-enqueue) and the read-only /api/repo-scan — hits
// the real server, so screenshots capture genuine claude output.
const MUTATING_ENDPOINTS = new Set([
  '/api/chat',                       // git checkout/pull/clone, write prompt files, launch IDE
  '/api/open-ide',                   // launch a terminal/IDE
  '/api/repo-sync',                  // mutate a local clone's working tree/branch
  '/api/correspondence-archive',     // write archive JSON under data/
  '/api/correspondence-unimportant', // write unimportant JSON under data/
  '/api/period',                     // write data/period.json and reload
]);

// Block the mutating endpoints (above) with a mock response; let the read-only
// + AI endpoints reach the real server so the dashboard fills with live claude
// statuses. `allow` un-blocks specific paths if a test ever needs one of the
// mutating endpoints to pass through (none currently do).
export async function blockDynamic(page, allow: string[] = []) {
  // The audit engine reuses chromium's user-data-dir across tests, so a prior
  // test's `activeTab` / `foldState-<tab>` can leak in and ride through
  // restoreFoldState() on render. Clear it BEFORE any page script runs, so the
  // page renders with no .folded classes and no surprising active-tab — and
  // settleDashboard doesn't have to loop through stale DOM to undo it.
  await page.addInitScript(() => {
    localStorage.clear();
    sessionStorage.clear();
    // Mark this as a visreg run (mutating endpoints blocked). settleAi reads
    // this to decide whether to drive the AI stream to completion: in visreg we
    // wait for every visible status cell to land its real claude result before
    // capturing; in audit (no blockDynamic) the harness measures the page as-is.
    (window as any).__blockDynamicActive = true;
  });
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (MUTATING_ENDPOINTS.has(path) && !allow.includes(path)) {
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
  annotate('waiting for shell to render (/api/status runs gh calls)');
  await page.waitForSelector('.nav-tabs', { state: 'visible', timeout: 120_000 });
  annotate('waiting for full render (footer present)');
  await page.waitForSelector('p.footer', { state: 'attached', timeout: 120_000 });
  annotate('freezing animations site-wide (kills the `.loading` pulse too)');
  await page.addStyleTag({ content: FREEZE_CSS });
  // The page renders "today's date" down to the minute in the h1 and footer.
  // Control and experiment capture a few seconds apart, so if the minute rolls
  // over between them those strings diff. Pin them to a fixed value here (per
  // the rules: "overwrite the rendered text in testFn before capture" — don't
  // guard it; if the element is gone, let it throw).
  annotate('pinning the date strings in the title h1 and the footer');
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
export async function settleAi(page, annotate) {
  // Only meaningful in visreg, where blockDynamic ran and the mutating
  // endpoints are mocked. In audit the harness measures the live page as-is.
  const isVisreg = await page.evaluate(() => (window as any).__blockDynamicActive === true);
  if (!isVisreg) return;
  // The lazy-loader only enqueues rows near the viewport. Force every VISIBLE
  // row in the active tab into the AI queue so the full-document screenshot
  // shows a real status on each one. Hidden rows (archived / auto-unimportant)
  // are skipped — they're not in the shot and would never clear their loading
  // marker.
  annotate('enqueuing every visible row in the active tab for real AI processing');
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
  annotate('waiting for real claude statuses to replace every "queued..." placeholder');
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
  // No CLI work in flight on either side → safe to capture (kills "done on one
  // container, still running on the other" diffs).
  await waitForCmdProxyIdle(annotate);
  // ai-phase ran a per-second "Running for Ns" timer and ai-done may have
  // re-shown rows; re-freeze so nothing animates during the capture.
  annotate('re-freezing animations after the AI render');
  await page.addStyleTag({ content: FREEZE_CSS });
}

// Poll the host-cmd-proxy (twin-servers) until no gh/claude child is running.
// The visreg config targets the twin-servers ports, so the proxy is always
// expected to be up — if it isn't, we WANT the test to fail loudly rather
// than silently skip and capture a half-loaded screenshot.
async function waitForCmdProxyIdle(annotate, timeoutMs = 30_000) {
  const url = process.env.TWIN_CMD_PROXY_URL
    || `http://localhost:${process.env.TWIN_CMD_PROXY_PORT || 7799}/inflight`;
  let last = await fetchJson(url, 1000);
  annotate(`waiting for host cmd-proxy to drain (inFlight=${last.inFlight})`);
  const deadline = Date.now() + timeoutMs;
  while (last.inFlight > 0) {
    if (Date.now() > deadline) {
      throw new Error(`cmd-proxy still has ${last.inFlight} in-flight call(s) after ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 100));
    last = await fetchJson(url, 1000);
  }
}

// Plain fetch+JSON with a timeout. No error swallowing — connect/parse failures
// throw and bubble up, which is what rule 1 wants.
async function fetchJson(url: string, timeoutMs: number) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const r = await fetch(url, { signal: ctrl.signal });
  clearTimeout(timer);
  if (!r.ok) throw new Error(`fetchJson ${url}: HTTP ${r.status}`);
  return await r.json();
}

export async function switchTab(page, annotate, tab: string) {
  annotate(`switching to the ${tab} tab`);
  await page.locator(`.nav-tab[data-tab="${tab}"]`).click();
  await page.waitForSelector(`#tab-${tab}.active`, { state: 'visible', timeout: 10_000 });
}

export const baseVisreg = { selectors: ['document'], misMatchThreshold: 0.05, hideSelectors: ['#_err'] };
