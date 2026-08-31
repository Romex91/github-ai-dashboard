import { abTest } from 'shaka-shared';
import type { BeforeNavigateContext } from 'shaka-shared';
import { waitForStableElementSize } from 'shaka-shared';
import {
  FREEZE_CSS,
  applyGlobalBeforeNavigate,
  narrowViewports,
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

// The PANEL, not the table — and a viewport the panel fits in.
//
// The table box loses BOTH of this test's subjects, confirmed from the desktop
// visibility map:
//   .copy-toast    => 628,260,64,20   0% visible
//   .prompt-tooltip => 835,338,618,654 70% visible (outside capture)
// The toast is `bottom:100%` on its <td> (public/dashboard.js showCopyToast), so
// for the FIRST row it renders ABOVE the table's top edge and falls outside a
// table-box clip. The tooltip is wider than the table and spills past its right
// edge. The desktop artifact was verified to contain no green toast at all.
//
// The panel is the smallest box containing both, and at desktop it measures
// ~2737px — under desktop-tall's 3000px, so the capture is not clipped at all
// and nothing depends on where in the table the acted-on row happens to sit.
const PRS_PANEL = '#tab-prs';

// Deliberately one viewport. At tablet and phone this panel is 5717px and
// 7009px, so it cannot fit any registered viewport and the clip would come back
// — with it, the same silent loss. 'Pull requests tab' still captures this
// panel's responsive rendering at all three sizes; what narrows here is only the
// tooltip/toast state, which is what this test is for.
const TALL = ['desktop-tall'] satisfies [string, ...string[]];

abTest('Copy prompt tooltip and toast', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  visregSelectors: [PRS_PANEL],
  config: {
    ...narrowViewports(TALL),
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

  // The SECOND row's prompt, not the first. showCopyToast places the toast at
  // `bottom:100%` of its <td>, so for the first row it lands on the table's
  // header boundary — the coverage map scored it `0% visible (obscured)` there
  // even once the capture region contained its coordinates. One row down, the
  // toast renders over ordinary body rows and is fully in the shot.
  const copyPrompt = page.locator(`${MY_PRS_TABLE} .copy-prompt`).nth(1);
  await annotate('hovering the prompt to read its tooltip');
  await copyPrompt.hover();
  await page.locator(`${MY_PRS_TABLE} .prompt-tooltip`).nth(1).waitFor({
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
  await waitForStableElementSize(page.locator(PRS_PANEL));

  // The assumption TALL rests on, checked rather than trusted: if the panel ever
  // outgrows the viewport, shaka-perf clips the capture and the toast and part
  // of the tooltip silently drop out again — a green test with no evidence.
  const panelFits = await page.locator(PRS_PANEL).evaluate(
    (el) => el.getBoundingClientRect().height <= window.innerHeight,
  );
  if (!panelFits) {
    throw new Error(
      'The PRs panel is taller than the desktop-tall viewport, so the capture '
      + 'will be clipped and .copy-toast / .prompt-tooltip will fall outside it. '
      + 'Raise DESKTOP_TALL_VIEWPORT, or capture a smaller box that still '
      + 'contains both.',
    );
  }
});
