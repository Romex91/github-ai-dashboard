import { abTest } from 'shaka-shared';
import { FREEZE_CSS, DOCUMENT_CAPTURE, settleDashboard, settleAi, switchTab } from './_shared';

abTest('PRs tab', {
  startingPath: '/',
  visregSelectors: DOCUMENT_CAPTURE,
}, async ({ page, annotate }) => {
  await settleDashboard(page, annotate);
  // localStorage `activeTab` can leak in from a prior test (audit reuses the
  // chromium user-data-dir) — land on PRs explicitly.
  await switchTab(page, annotate, 'prs');
  await settleAi(page, annotate);
});

// ── Safe client-side interaction: fold all sections (no server call) ──────────

abTest('Fold all sections', {
  startingPath: '/',
  visregSelectors: DOCUMENT_CAPTURE,
}, async ({ page, annotate }) => {
  await settleDashboard(page, annotate);
  // The page remembers `activeTab` in localStorage. The audit engine reuses
  // chromium's user-data-dir across desktop tests, so a prior test that
  // switched tabs leaks here — explicitly land on PRs first.
  await switchTab(page, annotate, 'prs');
  // Settle real statuses BEFORE folding so the (briefly visible) rows hold
  // genuine claude output and no "Running for Ns" timer is mid-tick when we fold.
  await settleAi(page, annotate);
  annotate('clicking "Fold all" to collapse every section');
  await page.getByText('Fold all', { exact: true }).click();
  annotate('waiting for the first section to collapse');
  await page.waitForSelector('#tab-prs h2.folded', { state: 'attached', timeout: 10_000 });
});

// ── Repo-picker modal: opening it only runs a READ-ONLY /api/repo-scan, so it's
// safe to snapshot. We never click its inner Checkout/Pull/Clone buttons.
// Desktop only — the modal content is viewport-independent and the scan is heavy.

abTest('Repo picker dialog (read-only open)', {
  startingPath: '/',
  visregSelectors: ['.dlg-modal', 'body'],
  // Viewports are labels now, resolved against shared.viewportDefinitions
  // ('desktop' is the same 1280x800 this test used to define inline). Narrows
  // this test's code_coverage run too — that category reads `visreg.viewports`.
  config: { visreg: { viewports: ['desktop'] } },
}, async ({ page, annotate }) => {
  await settleDashboard(page, annotate);
  // Same localStorage caveat as the other PRs tests — must be on PRs tab
  // for the action-btn-accent inside #tab-prs to be visible/clickable.
  await switchTab(page, annotate, 'prs');
  annotate('opening the repo-picker via a "checkout" button');
  await page.locator('#tab-prs .action-btn-accent').first().click();
  annotate('waiting for scan to finish (dialog footer shown)');
  await page.waitForSelector('.dlg-modal .dlg-footer', { state: 'visible', timeout: 60_000 });
  annotate('freezing the dialog spinner/animations');
  await page.addStyleTag({ content: FREEZE_CSS });
});
