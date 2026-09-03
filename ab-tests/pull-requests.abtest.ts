import { abTest } from 'shaka-shared';
import { DOCUMENT_CAPTURE, perfTestSuite, settleAi, settleDashboard, switchTab } from './shared';

// The dashboard's landing tab. One of the four tab loads that measure perf by
// default (see perfTestSuite) — the pages a user actually waits for.
abTest('Pull requests tab', {
  startingPath: '/',
  testTypes: perfTestSuite('essential'),
  visregSelectors: DOCUMENT_CAPTURE,
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  // localStorage `activeTab` can leak in from a prior test (audit reuses the
  // chromium user-data-dir) — land on PRs explicitly.
  await switchTab(page, annotate, 'prs');
  await settleAi(page);
});
