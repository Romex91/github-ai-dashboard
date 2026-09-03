import { abTest } from 'shaka-shared';
import { DOCUMENT_CAPTURE, perfTestSuite, settleAi, settleDashboard, switchTab } from './shared';

abTest('Correspondence tab', {
  startingPath: '/',
  testTypes: perfTestSuite('essential'),
  visregSelectors: DOCUMENT_CAPTURE,
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'correspondence');
  await settleAi(page);
});
