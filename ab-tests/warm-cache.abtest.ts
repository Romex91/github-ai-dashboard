import { abTest } from 'shaka-shared';
import { LOGS_RENDER_TIMEOUT_MS, SCAN_TIMEOUT_MS, WARM_CACHE, desktopOnlyViewports, settleAi, settleDashboard, switchTab } from './shared';

// ───────────────────────────────────────────────────────────────────────────
// CACHE-WARMING SUITE — hidden behind `WARM_CACHE=true`.
//
// Why it exists. Every other test in this repo is budgeted for a WARM
// host-cmd-proxy cache: the twin containers forward every gh/claude call to one
// shared host proxy that caches by (bin, args, stdin), so once an answer is
// cached a tab settles in seconds. The first run after the cache is cold is a
// completely different animal — real claude calls, in CONCURRENCY-sized waves,
// behind the proxy's claude cap — and sizing every test for that made the whole
// suite pay a cold-run tax on every run.
//
// So the cold run is now its own suite. This one test walks all four tabs and
// waits for every queued row on each to be replaced by a real status, which is
// exactly the work that fills the proxy cache. Run it ONCE, then run everything
// else inside the tight budgets in shared.ts:
//
//   WARM_CACHE=true shaka-perf compare --categories=visreg
//   shaka-perf compare --categories=visreg --burn 3
//
// See .claude/skills/run-abtests/SKILL.md for the full agent-facing procedure.
//
// `WARM_CACHE=true` also makes abtests.config.ts narrow `testPathPattern` to
// this file, so the warm-up run is ONLY this test — nothing else races it while
// the cache is still cold. The `if` below is the second half of that fence: if
// someone runs a suite without the pattern, this test still does not register.
// ───────────────────────────────────────────────────────────────────────────

// Every client-side tab, in the order the nav renders them. Each one has its own
// rows and therefore its own set of uncached claude prompts.
const ALL_TABS = ['prs', 'issues', 'correspondence', 'checkouts'];

if (WARM_CACHE) {
  abTest('Warm the gh/claude proxy cache on every tab', {
    startingPath: '/',
    // visreg is the cheapest category that loads BOTH sides, which is all the
    // warm-up needs. perf would re-run the page 20x per viewport for numbers
    // nobody reads; audit/a11y/coverage add stages with nothing to warm.
    testTypes: ['visreg'],
    config: {
      // `withMandatoryTestTypes` force-adds audit + code_coverage to any
      // explicit list, so this test DOES get an audit stage whether it asks for
      // one or not — and audit would otherwise inherit desktop+phone while
      // visreg captures desktop alone. desktopOnlyViewports() pins every
      // category to the one viewport visreg captures.
      ...desktopOnlyViewports(),
      visreg: {
        // Desktop only — the cache is keyed on the gh/claude call, not on the
        // viewport, so warming a second viewport buys nothing.
        viewports: ['desktop'],
        // This test's screenshots are a by-product, not a subject. The two sides
        // are captured while the cache is still filling, so their rows can
        // legitimately differ; a threshold of 100% means the warm-up can never
        // fail on pixels. Its only real failure mode is "a tab never settled".
        mismatchThreshold: 100,
      },
      shared: {
        // The one test allowed a long leash — it is doing the cold work so that
        // nothing else has to. Honoured per-test since the shaka-perf fix that
        // threads a declaring test's cap through to the worker pool; before
        // that this field was accepted and silently ignored.
        timeoutMs: 900_000,
      },
    },
  }, async ({ page, annotate }) => {
    await settleDashboard(page);
    // "All queued rows gone on ALL tabs" has to be checked tab by tab, not once
    // globally: settleAi only counts rows whose `offsetParent` is non-null, and
    // an inactive tab's rows are display:none — so a document-wide check would
    // pass instantly while three tabs were still cold. Switching to each tab in
    // turn is what makes its rows visible, enqueued, and waited on.
    for (const tab of ALL_TABS) {
      await switchTab(page, annotate, tab);
      await settleAi(page);
    }

    // ── Warm the two costs the tab walk above does NOT cover ────────────────
    //
    // Both were found the hard way: the server-side clone-index memo made every
    // dashboard render cheap, and in doing so removed the incidental warming
    // that /api/status used to give these two for free. They then became the
    // only callers paying a cold ~20-repo git scan, and the first test to touch
    // each one started failing. Measured on control: 31.3s cold, 14.9s warm,
    // against a 30s cap — first-caller-pays, so the fix is to make the WARM-UP
    // the first caller rather than to widen everyone's budget.
    //
    // This is also what makes SCAN_TIMEOUT_MS's and LOGS_RENDER_TIMEOUT_MS's
    // WARM_CACHE branches reachable. They were dead until this ran; the right
    // response was to do the work they were sized for, not to delete them.

    // 1. /api/repo-scan. The picker sends `rescan: true` (public/repo-picker.js),
    //    which forces a full buildCloneIndex() every time — server.js's memo
    //    deliberately does not cover that path, because on a real machine a
    //    user-triggered rescan must stay live. Opening the dialog is READ-ONLY;
    //    no inner Checkout/Pull/Clone button is touched.
    await switchTab(page, annotate, 'prs');
    await annotate('opening the repo picker from a PR row');
    await page.locator('#tab-prs .action-btn-accent').first().click();
    await page.locator('.dlg-modal .dlg-footer').waitFor({ state: 'visible', timeout: SCAN_TIMEOUT_MS });

    // 2. /?logs. The one route the memo skips by design — it is a TRACE of what
    //    the server did, so serving it from cache would drop ~42 lines and, since
    //    the memo is per container PROCESS, make the two sides differ by whichever
    //    served a page first. It therefore pays the full scan every time.
    await annotate('opening the logs view');
    const dashboardUrl = page.url();
    await page.goto(dashboardUrl.replace(/\/?(\?.*)?$/, '/?logs'));
    await page.getByText('logs-only mode: page render skipped')
      .waitFor({ state: 'visible', timeout: LOGS_RENDER_TIMEOUT_MS });

    // Return to the dashboard before finishing. Leaving the page on /?logs made
    // that view the captured one, and its content is nondeterministic between the
    // two sides BY CONSTRUCTION: per-line elapsed stamps, per-syscall durations,
    // and an ordering that depends on which command resolved first. status-log
    // .abtest.ts exists to capture it and does a page.evaluate of pinning and
    // sorting to make it comparable; this test does none of that and should not
    // — its screenshots are a by-product, not a subject.
    await page.goto(dashboardUrl);
    await settleDashboard(page);
    // settleDashboard alone is NOT enough to capture. A fresh load puts every
    // status/branch/CI cell back to "queued…" and dashboard.js auto-enqueues
    // roughly two viewports of rows immediately (IntersectionObserver,
    // rootMargin 200%), so whether the two sides have filled the SAME rows at
    // the instant of capture is a race. That is the same defect that got
    // _coverage-smoke.abtest.ts deleted this morning — a document capture after
    // settleDashboard alone, passing on luck. Settle it properly.
    await switchTab(page, annotate, 'prs');
    await settleAi(page);
  });
}
