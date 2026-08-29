import { abTest } from 'shaka-shared';
import { DOCUMENT_CAPTURE, perfTestSuite, settleAi, settleDashboard, switchTab } from './shared';

// The dashboard's landing tab, and the only test that measures perf by default
// (see perfTestSuite) — it is the page a user actually waits for.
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
