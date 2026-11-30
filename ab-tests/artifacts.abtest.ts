import { abTest } from 'shaka-shared';
import { desktopOnlyViewports, perfTestSuite, settleAi, settleDashboard, switchTab, UI_ROUNDTRIP_TIMEOUT_MS } from './shared';

// The dialog a row's `artifacts` button opens, in the state both containers
// can agree on: a checkout no agent has attached anything to. The staged
// checkouts are copies made for the run, and nothing in a container runs the
// skill's script, so every one of them is empty.
//
// It only READS: the click is a GET that lists a directory inside `.git`.
// Removing an artifact is a POST, and shared.ts answers it with `{}`.
//
// Against a control that predates the button this fails by design.
abTest('Empty artifacts dialog', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  visregSelectors: ['[data-testid="art-modal"]'],
  // A dialog over the page: one viewport says everything the others would.
  config: desktopOnlyViewports(),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  // Every row of the Checkouts tab IS a checkout, so each has the button
  // without waiting on a clone scan.
  await switchTab(page, annotate, 'checkouts');
  await settleAi(page);

  await annotate('opening the artifacts of the first checkout');
  await page.locator('#tab-checkouts [data-testid="artifacts-action"]').first().click();
  await page.locator('[data-testid="art-empty"]').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
});
