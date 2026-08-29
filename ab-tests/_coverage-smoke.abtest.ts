import { abTest } from 'shaka-shared';
import { settleDashboard } from './_shared';

// Cheap coverage smoke test. Loads the dashboard and waits for the server-side
// render to complete — no settleAi, so it doesn't force every row through the
// real claude stream. Enough to validate the istanbul instrumentation pipeline
// end-to-end (window.__coverage__ → coverage.json → nyc report) without the
// cost of the full visreg suite. Run with `shaka-perf audit` against a server
// started with COVERAGE=true.
abTest('Coverage smoke: load dashboard', {
  startingPath: '/',
}, async ({ page, annotate }) => {
  await settleDashboard(page, annotate);
});
