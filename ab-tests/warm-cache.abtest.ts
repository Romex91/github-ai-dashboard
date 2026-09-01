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
        // BOTH gates must be lifted, and this has now been lost to three
        // separate reverts. mismatchThreshold is a RATIO; maxNumDiffPixels is an
        // ABSOLUTE count (default 50, abtests.config.ts) checked INDEPENDENTLY.
        // Relax only the ratio and this test still fails — it did, at 181 and
        // again at 802s. bin/check-invariants.mjs asserts both are present so a
        // revert fails loudly instead of costing a 13-minute run.
        maxNumDiffPixels: Number.MAX_SAFE_INTEGER,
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

    // 2. Close the picker through its own Cancel button, NOT a reload. Two
    //    reasons, both paid for: `/?logs` no longer exists (the FE preparation
    //    logs were removed at the human's request), and a reload tears down a
    //    live EventSource whose onerror raises the banner — which fails the run
    //    on console.error. Cancel exercises the real close path instead.
    await annotate('closing the repo picker');
    await page.locator('.dlg-modal [data-action="cancel"]').first().click();
    await page.locator('.dlg-modal').waitFor({ state: 'hidden' });
    await switchTab(page, annotate, 'prs');
    await settleAi(page);
  });
}
