import { abTest } from 'shaka-shared';
import { baseVisreg, blockDynamic, settleDashboard, settleAi, switchTab } from './_shared';

abTest('Correspondence tab', {
  startingPath: '/',
  options: { visreg: { ...baseVisreg, onBefore: async ({ page }) => { await blockDynamic(page); } } },
}, async ({ page, annotate }) => {
  await settleDashboard(page, annotate);
  await switchTab(page, annotate, 'correspondence');
  await settleAi(page, annotate);
});
