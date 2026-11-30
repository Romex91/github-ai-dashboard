import { abTest } from 'shaka-shared';
import { desktopOnlyViewports, perfTestSuite, settleAi, settleDashboard, switchTab, UI_ROUNDTRIP_TIMEOUT_MS } from './shared';

// The dialog a row's `tmux terminals` button opens, in the state both containers
// can agree on: a checkout with no terminal. A live terminal is a shell prompt —
// host name, clock, cursor blink — and no two machines draw the same.
//
// The button STARTS a terminal in a checkout that has none, so the empty state
// is reached the way a user reaches it: open, then kill the one that started.
// That kill has to be real. shared.ts answers every `/api/terminals` write with
// `{}`, which would leave the session alive in the container — the dialog would
// never empty, and the next run would open on two terminals. So this test lets
// that one route through; a page route is asked before the suite's context one.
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
  await page.route(/\/api\/terminals\/kill(?:[/?#]|$)/, (route) => route.continue());
  await settleDashboard(page);
  // Every row of the Checkouts tab IS a checkout, so each has the button
  // without waiting on a clone scan.
  await switchTab(page, annotate, 'checkouts');
  await settleAi(page);

  await annotate('opening the tmux terminals of the first checkout, which starts its first terminal');
  await page.locator('#tab-checkouts [data-testid="tmux-action"]').first().click();
  const cards = page.locator('[data-testid="term-card"]');
  await cards.first().waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });

  // Every one, not the first: a run that died between the start and the kill
  // left its terminal behind, and this is what cleans up after it.
  await annotate('killing every terminal of the checkout');
  for (let left = await cards.count(); left > 0; left = await cards.count()) {
    await page.locator('[data-testid="term-kill"]').first().click();
    await page.waitForFunction(
      (before) => document.querySelectorAll('[data-testid="term-card"]').length < before,
      left,
      { timeout: UI_ROUNDTRIP_TIMEOUT_MS },
    );
  }
  await page.locator('[data-testid="term-empty"]').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
});
