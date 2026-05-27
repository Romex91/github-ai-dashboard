import { abTest } from 'shaka-shared';
import { waitUntilPageSettled } from 'shaka-perf/visreg/helpers';

// ───────────────────────────────────────────────────────────────────────────
// GitHub Status dashboard — single-page app. All "pages" are client-side tabs
// (Pull Requests / Issues / Correspondence / Checkouts), so coverage is: a
// snapshot per tab + the safe client-side interactions (tab switch, fold).
//
// DETERMINISM + SAFETY: the dashboard renders server-side via /api/status, then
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

const FREEZE_CSS = '*,*::before,*::after{animation:none!important;transition:none!important}';

// Intercept the app's dynamic/mutating endpoints with benign mock responses;
// let everything else (the page, /api/status, /public assets, fonts) through.
// `allow` whitelists extra paths to hit the real server (e.g. the read-only
// repo scan the dialog needs). Mocking (vs aborting) means no fetch rejection
// noise AND a hard guarantee that no state-changing request ever reaches the
// server — so no test can mutate a local file even by accident.
function blockDynamic(page, allow: string[] = []) {
  return page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!path.startsWith('/api/') || path === '/api/status' || allow.includes(path)) {
      return route.continue();
    }
    if (path === '/api/ai-stream') {
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

// Wait for the server-rendered dashboard, then freeze it: the status cells get a
// pulsing `.loading` class on load — drop it (and kill animations) so the
// capture is static. The page is otherwise inert because the dynamic endpoints
// are blocked.
async function settleDashboard(page, annotate) {
  // /api/status is heavy (many gh calls + a git scan of every mounted checkout)
  // and renders the dashboard via document.write only on success, so give it
  // generous time; a transient gh failure leaves the loading screen up, which
  // the engine retries (its timing-dependent logs differ between the two sides).
  annotate('waiting for dashboard shell to render (/api/status runs gh calls)');
  await page.waitForSelector('.nav-tabs', { state: 'visible', timeout: 120_000 });
  annotate('waiting for full dashboard (footer present)');
  await page.waitForSelector('p.footer', { state: 'attached', timeout: 120_000 });
  annotate('freezing loading animations');
  await page.evaluate(() => document.querySelectorAll('.loading').forEach((el) => el.classList.remove('loading')));
  await page.addStyleTag({ content: FREEZE_CSS });
  annotate('waiting for network to idle');
  await page.waitForLoadState('networkidle');
}

async function switchTab(page, annotate, tab: string) {
  annotate(`switching to the ${tab} tab`);
  await page.locator(`.nav-tab[data-tab="${tab}"]`).click();
  await page.waitForSelector(`#tab-${tab}.active`, { state: 'visible', timeout: 10_000 });
}

const baseVisreg = { selectors: ['document'], misMatchThreshold: 0.05, hideSelectors: ['#_err'] };

// ── Tab snapshots ───────────────────────────────────────────────────────────

abTest('Dashboard — Pull Requests tab', {
  startingPath: '/',
  options: { visreg: { ...baseVisreg, onBefore: async ({ page }) => { await blockDynamic(page); } } },
}, async ({ page, annotate }) => {
  await settleDashboard(page, annotate);
});

abTest('Dashboard — Issues tab', {
  startingPath: '/',
  options: { visreg: { ...baseVisreg, onBefore: async ({ page }) => { await blockDynamic(page); } } },
}, async ({ page, annotate }) => {
  await settleDashboard(page, annotate);
  await switchTab(page, annotate, 'issues');
});

abTest('Dashboard — Correspondence tab', {
  startingPath: '/',
  options: { visreg: { ...baseVisreg, onBefore: async ({ page }) => { await blockDynamic(page); } } },
}, async ({ page, annotate }) => {
  await settleDashboard(page, annotate);
  await switchTab(page, annotate, 'correspondence');
});

abTest('Dashboard — Checkouts tab', {
  startingPath: '/',
  options: { visreg: { ...baseVisreg, onBefore: async ({ page }) => { await blockDynamic(page); } } },
}, async ({ page, annotate }) => {
  await settleDashboard(page, annotate);
  await switchTab(page, annotate, 'checkouts');
});

// ── Safe client-side interaction: fold all sections (no server call) ──────────

abTest('Dashboard — Fold all sections (PRs tab)', {
  startingPath: '/',
  options: { visreg: { ...baseVisreg, onBefore: async ({ page }) => { await blockDynamic(page); } } },
}, async ({ page, annotate }) => {
  await settleDashboard(page, annotate);
  annotate('clicking "Fold all" to collapse every section');
  await page.getByText('Fold all', { exact: true }).click();
  annotate('waiting for the first section to collapse');
  await page.waitForSelector('#tab-prs h2.folded', { state: 'attached', timeout: 10_000 });
});

// ── Repo-picker modal: opening it only runs a READ-ONLY /api/repo-scan, so it's
// safe to snapshot. We never click its inner Checkout/Pull/Clone buttons.
// Desktop only — the modal content is viewport-independent and the scan is heavy.

abTest('Dashboard — Repo picker dialog (read-only open)', {
  startingPath: '/',
  options: {
    visreg: {
      selectors: ['.dlg-modal'],
      misMatchThreshold: 0.05,
      hideSelectors: ['#_err'],
      viewports: [{ label: 'desktop', width: 1280, height: 800 }],
      // Allow the read-only scan this dialog needs; mutating endpoints stay blocked.
      onBefore: async ({ page }) => { await blockDynamic(page, ['/api/repo-scan']); },
    },
  },
}, async ({ page, annotate }) => {
  await settleDashboard(page, annotate);
  annotate('opening the repo-picker via the first PR\'s "checkout" button');
  await page.locator('#tab-prs .action-btn-accent').first().click();
  annotate('waiting for the scan to finish and the dialog to render its footer');
  await page.waitForSelector('.dlg-modal .dlg-footer', { state: 'visible', timeout: 60_000 });
  annotate('freezing the dialog spinner/animations');
  await page.addStyleTag({ content: FREEZE_CSS });
});
