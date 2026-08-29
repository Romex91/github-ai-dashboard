import { abTest } from 'shaka-shared';
import { DOCUMENT_CAPTURE, settleDashboard, settleAi, switchTab } from './_shared';

abTest('Checkouts tab', {
  startingPath: '/',
  visregSelectors: DOCUMENT_CAPTURE,
}, async ({ page, annotate }) => {
  await settleDashboard(page, annotate);
  await switchTab(page, annotate, 'checkouts');
  await settleAi(page, annotate);
});
