import { abTest } from 'shaka-shared';
import { DOCUMENT_CAPTURE, settleDashboard, settleAi, switchTab } from './_shared';

abTest('Correspondence tab', {
  startingPath: '/',
  visregSelectors: DOCUMENT_CAPTURE,
}, async ({ page, annotate }) => {
  await settleDashboard(page, annotate);
  await switchTab(page, annotate, 'correspondence');
  await settleAi(page, annotate);
});
