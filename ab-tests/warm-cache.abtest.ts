import { abTest } from 'shaka-shared';
import { LOGS_RENDER_TIMEOUT_MS, SCAN_TIMEOUT_MS, WARM_CACHE, desktopOnlyViewports, settleAi, settleDashboard, switchTab } from './shared';

// CACHE-WARMING SUITE — hidden behind `WARM_CACHE=true`, and a prerequisite for
// every other run. The rest of the suite is budgeted for a WARM proxy cache; a
// cold run is a different animal, so it gets its own suite instead of making
// every test carry a cold-run budget.
//
//   WARM_CACHE=true shaka-perf compare --categories=visreg
//   shaka-perf compare --categories=visreg --burn 3
//
// WARM_CACHE also narrows testPathPattern to this file, so nothing races it
// while the cache is cold. The `if` below is the second half of that fence.

// Each tab has its own rows and therefore its own uncached claude prompts.
const ALL_TABS = ['prs', 'issues', 'correspondence', 'checkouts'];

if (WARM_CACHE) {
  abTest('Warm the gh/claude proxy cache on every tab', {
    startingPath: '/',
    // visreg is the cheapest category that loads BOTH sides, which is all the
    // warm-up needs.
    testTypes: ['visreg'],
    config: {
      // withMandatoryTestTypes force-adds audit + code_coverage regardless, and
      // audit would otherwise inherit desktop+phone while visreg captures
      // desktop alone.
      ...desktopOnlyViewports(),
      visreg: {
        // The cache is keyed on the gh/claude call, not the viewport.
        viewports: ['desktop'],
        // The screenshots are a by-product: both sides are captured while the
        // cache is still filling, so their rows can legitimately differ. The
        // only real failure mode here is "a tab never settled".
        mismatchThreshold: 100,
      },
      shared: {
        // The one test allowed a long leash — it does the cold work so nothing
        // else has to.
        timeoutMs: 900_000,
      },
    },
  }, async ({ page, annotate }) => {
    await settleDashboard(page);
    // Tab by tab, not once globally: settleAi only counts rows whose
    // offsetParent is non-null, and an inactive tab's rows are display:none, so
    // a document-wide check would pass instantly while three tabs were cold.
    for (const tab of ALL_TABS) {
      await switchTab(page, annotate, tab);
      await settleAi(page);
    }

    // Two costs the tab walk does not cover. The clone-index memo removed the
    // incidental warming these used to get free, leaving them as the only
    // callers paying a cold ~20-repo git scan — so make the warm-up first.

    // 1. /api/repo-scan: `rescan: true` forces a full buildCloneIndex() past the
    //    memo. Opening the dialog is READ-ONLY.
    await switchTab(page, annotate, 'prs');
    await annotate('opening the repo picker from a PR row');
    await page.locator('#tab-prs .action-btn-accent').first().click();
    await page.locator('.dlg-modal .dlg-footer').waitFor({ state: 'visible', timeout: SCAN_TIMEOUT_MS });

    // 2. /?logs: the one route the memo skips by design — it is a TRACE, so a
    //    cached answer would drop lines and differ per container.
    await annotate('opening the logs view');
    const dashboardUrl = page.url();
    await page.goto(dashboardUrl.replace(/\/?(\?.*)?$/, '/?logs'));
    await page.getByText('logs-only mode: page render skipped')
      .waitFor({ state: 'visible', timeout: LOGS_RENDER_TIMEOUT_MS });

    // Return to the dashboard: leaving the page on /?logs made that the captured
    // view, and its content is nondeterministic by construction. status-log
    // .abtest.ts pins and sorts it; this test does not, and should not.
    await page.goto(dashboardUrl);
    await settleDashboard(page);
    // settleDashboard alone is not enough: a fresh load puts every cell back to
    // "queued…" and the page auto-enqueues ~two viewports of rows, so whether
    // the two sides have filled the SAME rows at capture is a race.
    await switchTab(page, annotate, 'prs');
    await settleAi(page);
  });
}
