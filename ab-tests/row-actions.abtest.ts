import { abTest } from 'shaka-shared';
import type { BeforeNavigateContext } from 'shaka-shared';
import { waitForStableElementSize } from 'shaka-shared';
import {
  FREEZE_CSS,
  applyGlobalBeforeNavigate,
  perfTestSuite,
  settleAi,
  settleDashboard,
  switchTab,
} from './shared';

// Two things live on every PR row that no screenshot has ever contained: the
// prompt tooltip (`.prompt-tooltip`, CSS-hidden until `.copy-prompt` is
// hovered) and the "copied!" toast (`.copy-toast`, created by showCopyToast and
// deleted 1500ms later). Both are transient by construction, which is exactly
// why they need a test that pins them open rather than a lucky capture.

// The first table in the PRs tab ("My Open PRs"). visreg screenshots
// `page.$(selector)` — the FIRST match — so this is one table, not all of them.
// It has to be the table rather than the row: `.prompt-tooltip` is
// `position:absolute; top:100%`, so it hangs BELOW its row and a row-sized
// capture would clip off the thing being captured.
const MY_PRS_TABLE = '#tab-prs table';

abTest('Copy prompt tooltip and toast', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  visregSelectors: [MY_PRS_TABLE],
  config: {
    shared: {
      // A per-test beforeNavigate REPLACES the file-level one, so compose it.
      beforeNavigate: async (ctx: BeforeNavigateContext) => {
        await applyGlobalBeforeNavigate(ctx);
        // copyPrompt() ends in navigator.clipboard.writeText(). Without the
        // permission that promise rejects, the .then never runs, no toast is
        // ever built, and the rejection reaches console.error — which
        // browserConsole.failOn turns into a failure. Granting it is what makes
        // the success path the one under test.
        await ctx.context.grantPermissions(['clipboard-write']);
      },
    },
  },
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'prs');
  // The tooltip renders the streamed claude log for the row, so the row has to
  // have finished streaming or the two sides tooltip different halves of it.
  await settleAi(page);

  // showCopyToast() schedules `toast.remove()` 1500ms out. That is a race
  // against the capture, and freezing CSS animations does not touch it — the
  // toast is removed by script, not by an animation. Neutralise the removal for
  // this one element class, the same way FREEZE_CSS neutralises a keyframe:
  // the toast's PRESENCE is the UI under test, its self-deletion is not.
  await page.evaluate(() => {
    const nativeRemove = Element.prototype.remove;
    // Anonymous on purpose: a NAMED function inside page.evaluate is what
    // esbuild's keepNames rewrites to `__name(fn, '…')`, and `__name` exists in
    // node, not in the page.
    Element.prototype.remove = function (this: Element) {
      if (this.classList?.contains('copy-toast')) return;
      nativeRemove.call(this);
    };
  });

  const copyPrompt = page.locator(`${MY_PRS_TABLE} .copy-prompt`).first();
  await annotate('hovering the prompt to read its tooltip');
  await copyPrompt.hover();
  await page.locator(`${MY_PRS_TABLE} .prompt-tooltip`).first().waitFor({
    state: 'visible',
    timeout: 10_000,
  });

  await annotate('clicking the prompt to copy it');
  await copyPrompt.click();
  await page.locator(`${MY_PRS_TABLE} .copy-toast`).first().waitFor({
    state: 'visible',
    timeout: 10_000,
  });
  // The tooltip's first line is
  //   [AI response was cached to save tokens — 2026-08-29T07:34:01.123Z]
  // built from the per-container ai-cache entry's timestamp (ai-status.js:452).
  // Each side has its own data/ volume and cached its answer at its own instant,
  // so the two differ in the sub-second digits. That is 244 diff pixels on every
  // run — the only thing separating these two screenshots. Pin it, exactly the
  // way settleDashboard pins the rendered date in the h1 and the footer.
  await page.evaluate((selector) => {
    const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g;
    const FIXED = '2026-01-01T00:00:00.000Z';
    for (const el of document.querySelectorAll(`${selector} .prompt-tooltip`)) {
      el.innerHTML = el.innerHTML.replace(ISO, FIXED);
    }
  }, MY_PRS_TABLE);
  await page.addStyleTag({ content: FREEZE_CSS });
  // The tooltip is a scrollable panel sized to its text; the toast changes the
  // table's height above it. Let both settle before the shot.
  // `#tab-prs table` matches both PR tables; visreg captures the first, so
  // measure the first. A bare locator here is a strict-mode violation.
  await waitForStableElementSize(page.locator(MY_PRS_TABLE).first());
});
