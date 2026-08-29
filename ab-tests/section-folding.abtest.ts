import { abTest } from 'shaka-shared';
import {
  DOCUMENT_CAPTURE,
  perfTestSuite,
  settleAi,
  settleDashboard,
  switchTab,
  waitForFoldedSections,
} from './shared';

// Section folding is client-side only: the state lives in localStorage and no
// request is made. Three entry points reach it — foldAll, unfoldAll, and the
// per-heading toggleFold — and they end on two genuinely different pages, so
// they get one test each.
//
// Both settle the AI stream BEFORE folding: a collapsed section hides its rows,
// so a row still ticking "Running for Ns" would be frozen mid-count inside the
// fold and differ between the two sides.

// ── Every section collapsed: the compact index of headings ───────────────────

abTest('Fold all sections', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  visregSelectors: DOCUMENT_CAPTURE,
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'prs');
  await settleAi(page);

  const sectionCount = await page.locator('#tab-prs h2').count();
  await annotate('clicking "Fold all" to collapse every section');
  await page.getByText('Fold all', { exact: true }).click();
  await waitForFoldedSections(page, 'prs', sectionCount);
});

// ── One collapsed, siblings open: the state neither foldAll nor unfoldAll can
// produce. Runs on Issues so the shot can't be confused with the PRs one above.

abTest('Collapse a single section', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  visregSelectors: DOCUMENT_CAPTURE,
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'issues');
  await settleAi(page);

  const sectionCount = await page.locator('#tab-issues h2').count();
  await annotate('clicking "Fold all" to collapse every section');
  await page.getByText('Fold all', { exact: true }).click();
  await waitForFoldedSections(page, 'issues', sectionCount);

  await annotate('clicking "Unfold all" to expand them again');
  await page.getByText('Unfold all', { exact: true }).click();
  await waitForFoldedSections(page, 'issues', 0);

  await annotate('collapsing one section heading');
  await page.locator('#tab-issues h2').first().click();
  await waitForFoldedSections(page, 'issues', 1);
});
