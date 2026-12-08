import { abTest } from 'shaka-shared';
import { DOCUMENT_CAPTURE, narrowViewports, perfTestSuite, UI_TIMEOUT_MS } from './shared';

// The tray app (tray/main.mjs) draws nothing of its own: its window is the
// server's `/tray`, at a share of the screen; the `tray` viewport is the
// default share (tray/window.json) of a laptop screen. So this capture IS the
// tray window, at its default size.
// The notifications list what the rows' verdicts date in the last 7 days, each
// with its age ("3h ago"): both sides read the same verdicts, so they match
// unless a capture straddles a change of an age.
//
// Against a control that predates the tray app this fails by design: there the
// path is a 404.
abTest('Tray window', {
  startingPath: '/tray',
  testTypes: perfTestSuite('all'),
  visregSelectors: DOCUMENT_CAPTURE,
  config: narrowViewports(['tray']),
}, async ({ page }) => {
  await page.locator('#tray').waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
});
