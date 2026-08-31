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

// Two transient things on every PR row that no screenshot had ever contained:
// the prompt tooltip (CSS-hidden until `.copy-prompt` is hovered) and the
// "copied!" toast (created by showCopyToast, deleted 1500ms later).

/** The first table in the PRs tab; visreg shoots `page.$(selector)`, the FIRST match. */
const MY_PRS_TABLE = '#tab-prs table';

// The PANEL, not the table. A table-box clip loses both subjects: the toast is
// `bottom:100%` on its <td>, so it renders above the table's top edge, and the
// tooltip is wider than the table and spills past its right edge. The desktop
// artifact was verified to contain no toast at all.
const PRS_PANEL = '#tab-prs';

// One viewport, because the panel only fits at a tall one — at tablet and phone
// it runs to 5717px and 7009px and the clip comes back. 'Pull requests tab'
// still covers this panel's responsive rendering at all three sizes.
const TALL = ['desktop-tall'] satisfies [string, ...string[]];

abTest('Copy prompt tooltip and toast', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  visregSelectors: [PRS_PANEL],
  config: {
    ...narrowViewports(TALL),
    shared: {
      beforeNavigate: async (ctx: BeforeNavigateContext) => {
        await applyGlobalBeforeNavigate(ctx);
        // copyPrompt() ends in navigator.clipboard.writeText(). Without the
        // permission that promise rejects, no toast is ever built, and the
        // rejection reaches console.error — which fails the test.
        await ctx.context.grantPermissions(['clipboard-write']);
      },
    },
  },
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'prs');
  // The tooltip renders the streamed claude log, so the row has to have finished
  // or the two sides tooltip different halves of it.
  await settleAi(page);

  // showCopyToast() schedules `toast.remove()` 1500ms out — a race against the
  // capture that freezing animations does not touch, because the toast is
  // removed by script. The toast's PRESENCE is the UI under test; its
  // self-deletion is not.
  await page.evaluate(() => {
    const nativeRemove = Element.prototype.remove;
    // Anonymous on purpose: esbuild's keepNames rewrites a NAMED function here
    // to `__name(fn, …)`, and `__name` exists in node, not in the page.
    Element.prototype.remove = function (this: Element) {
      if (this.classList?.contains('copy-toast')) return;
      nativeRemove.call(this);
    };
  });

  // The SECOND row's prompt: for the first row the toast lands on the table's
  // header boundary and scored 0% visible even once the capture region contained
  // its coordinates. One row down it renders over ordinary body rows.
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
  // The tooltip's first line carries the ai-cache entry's timestamp, and each
  // side cached its answer at its own instant — 244 diff pixels every run, the
  // only thing separating the two shots. Pinned like settleDashboard pins dates.
  await page.evaluate((selector) => {
    const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g;
    const FIXED = '2026-01-01T00:00:00.000Z';
    for (const el of document.querySelectorAll(`${selector} .prompt-tooltip`)) {
      el.innerHTML = el.innerHTML.replace(ISO, FIXED);
    }
  }, MY_PRS_TABLE);
  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(page.locator(PRS_PANEL));

  // The assumption TALL rests on, checked rather than trusted.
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
