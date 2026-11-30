import { abTest } from 'shaka-shared';
import { DOCUMENT_CAPTURE, narrowViewports, perfTestSuite, UI_TIMEOUT_MS } from './shared';

// The tray app (tray/main.mjs) draws nothing of its own: its window is the
// server's `/tray`, in a page exactly as large as the `tray` viewport — both
// read the size from tray/window.json. So this capture IS the tray window.
// A fresh container has seen no verdict change yet, so the feed is empty and
// the page carries no clock-dependent text ("5m ago").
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
