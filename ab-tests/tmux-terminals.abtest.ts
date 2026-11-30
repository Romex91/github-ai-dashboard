import { abTest } from 'shaka-shared';
import { desktopOnlyViewports, perfTestSuite, settleAi, settleDashboard, switchTab, UI_ROUNDTRIP_TIMEOUT_MS } from './shared';

// The dialog a row's `tmux terminal` button opens, in the state both containers
// can agree on: a checkout with no terminal yet. A live terminal is a shell
// prompt — host name, clock, cursor blink — and no two machines draw the same.
//
// It only READS: the click is a GET that lists sessions. Creating one is a
// POST, and shared.ts answers every `/api/terminals` write with `{}`.
//
// Against a control that predates the button this fails by design: there the
// row says `chat`.
abTest('Empty tmux terminals dialog', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  visregSelectors: ['[data-testid="term-modal"]'],
  // A dialog over the page: one viewport says everything the others would.
  config: desktopOnlyViewports(),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  // Every row of the Checkouts tab IS a checkout, so each has the button
  // without waiting on a clone scan.
  await switchTab(page, annotate, 'checkouts');
  await settleAi(page);

  await annotate('opening the tmux terminals of the first checkout');
  await page.locator('#tab-checkouts [data-testid="tmux-action"]').first().click();
  await page.locator('[data-testid="term-empty"]').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
});
