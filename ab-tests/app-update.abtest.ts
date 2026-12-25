import { abTest } from 'shaka-shared';
import type { TestType } from 'shaka-shared';
import { waitForStableElementSize } from 'shaka-shared';
import { FREEZE_CSS, desktopOnlyViewports, settleDashboard } from './shared';

// The app's self-update UI. None of it can render in a container:
// checkForUpdates() compares HEAD against origin/main, and the image has no .git
// and no upstream, so it short-circuits to null and every element is omitted.
//
// `?test_update=behind|ahead|main` returns a FIXED synthetic result instead — all
// constants, no clock or repo state, so both twins render identical pixels. The
// two commit fixtures are different shapes because the popup renders title-only
// and title+body differently. Read-only: it changes what the server REPORTS,
// never what it stores.
const UPDATE_TEST_TYPES = ['visreg', 'accessibility'] satisfies TestType[];

const HEADER = '.sticky-header';
const UPDATE_POPUP = '#update-popup';

// ── The header button that offers the update ─────────────────────────────────

abTest('Update available button', {
  startingPath: '/?test_update=behind',
  testTypes: UPDATE_TEST_TYPES,
  visregSelectors: [HEADER],
  config: desktopOnlyViewports(),
}, async ({ page }) => {
  await settleDashboard(page);
  // Presence: the button only exists when updateInfo.behind is truthy, so
  // waiting for it IS the assertion that the hook reached the render.
  await page.locator('.update-btn').waitFor({ state: 'visible' });
  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(page.locator(HEADER));
  await page.mouse.move(0, 0);
});

// ── The popup behind it ──────────────────────────────────────────────────────

abTest('Update available popup', {
  startingPath: '/?test_update=behind',
  testTypes: UPDATE_TEST_TYPES,
  visregSelectors: [UPDATE_POPUP],
  config: desktopOnlyViewports(),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await annotate('opening the update popup');
  await page.locator('.update-btn').click();
  const popup = page.locator(UPDATE_POPUP);
  await popup.waitFor({ state: 'visible' });
  // The commit list is the content this shot is evidence for; wait for the last
  // item rather than for the popup box, which is sized before the list fills.
  await popup.locator('li').last().waitFor({ state: 'visible' });
  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(popup);
  await page.mouse.move(0, 0);
});

// ── The other direction: local commits not yet pushed ────────────────────────

abTest('Unpushed commits button', {
  startingPath: '/?test_update=ahead',
  testTypes: UPDATE_TEST_TYPES,
  visregSelectors: [HEADER],
  config: desktopOnlyViewports(),
}, async ({ page }) => {
  await settleDashboard(page);
  await page.locator('.push-btn').waitFor({ state: 'visible' });
  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(page.locator(HEADER));
  await page.mouse.move(0, 0);
});

// ── A dashboard on a branch of its own: what main has, and how to rebase on it ──

abTest('New on main popup', {
  startingPath: '/?test_update=main',
  testTypes: UPDATE_TEST_TYPES,
  visregSelectors: [UPDATE_POPUP],
  config: desktopOnlyViewports(),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await annotate('opening the update popup');
  await page.locator('.update-btn').click();
  const popup = page.locator(UPDATE_POPUP);
  await popup.getByTestId('update-main').waitFor({ state: 'visible' });
  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(popup);
  await page.mouse.move(0, 0);
});
