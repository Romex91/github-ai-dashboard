import { abTest } from 'shaka-shared';
import type { TestType } from 'shaka-shared';
import { waitForStableElementSize } from 'shaka-shared';
import {
  FREEZE_CSS,
  RENDER_TIMEOUT_MS,
  allowPeriodWrites,
  applyGlobalBeforeNavigate,
  narrowViewports,
  settleAi,
  settleDashboard,
  startOwnRunDirectory,
  switchTab,
} from './shared';

// The Correspondence tab's time-window <select>.
//
// It is the dashboard's only control that writes a setting and then RELOADS on
// the answer, which is why it needs its own test: every other write repaints a
// row from the response, so a broken POST degrades the page visibly. This one
// throws the document away and asks the server to render the next one, so a
// broken POST silently leaves the user on the old period.
//
// It therefore does NOT take the stub — it drives the real handler and asserts
// on what only the server can produce.

const CORRESPONDENCE_PANEL = '#tab-correspondence';
const PERIOD_SELECT = `${CORRESPONDENCE_PANEL} .period-select`;

const PERIOD_TEST_TYPES = ['visreg', 'accessibility'] satisfies TestType[];

/**
 * The option the SERVER marked selected — not the one the browser has selected.
 *
 * `selectOption` sets the `selected` PROPERTY; this matches the ATTRIBUTE, which
 * reflects `defaultSelected` and is only ever written by the server rendering
 * `period`. So it cannot match in the pre-reload document whatever the user
 * picked, which makes it both the reload barrier and the assertion.
 */
const serverSelected = (value: string) =>
  `${PERIOD_SELECT} option[value="${value}"][selected]`;

// A viewport the whole panel fits in. At desktop the panel is taller than the
// 800px viewport, so shaka-perf scrolls it to y=0 and .sticky-header paints over
// its first 82px — which is exactly where the <select> sits. The first version
// of this test passed three burn iterations with byte-identical screenshots that
// did not contain the <select> at all. The fit is asserted in the body.
const TALL = ['desktop-tall'] satisfies [string, ...string[]];

const writablePeriod = {
  beforeNavigate: async (ctx) => {
    await applyGlobalBeforeNavigate(ctx);
    await allowPeriodWrites(ctx);
  },
};

abTest('Correspondence period switch to 7 days', {
  startingPath: '/',
  testTypes: PERIOD_TEST_TYPES,
  // The panel, not the <select> alone: the period is a filter, and a shot of the
  // control without the rows it filters cannot show that it did anything.
  visregSelectors: [CORRESPONDENCE_PANEL],
  config: { ...narrowViewports(TALL), shared: writablePeriod },
}, async ({ page, annotate }) => {
  // REQUIRED, and it must precede settleDashboard — it re-navigates.
  // allowPeriodWrites refuses to install without the id, and without it the
  // server would repoint the real dashboard's time window. It also makes the
  // start state deterministic: a fresh directory has no period.json, so both
  // sides begin from readPeriod()'s '30d' default and the same gh queries.
  await startOwnRunDirectory(page);
  await settleDashboard(page);

  await page.locator(serverSelected('30d')).waitFor({ state: 'attached' });

  await switchTab(page, annotate, 'correspondence');
  // Settle the 30-day view BEFORE narrowing it. What the panel shows depends on
  // which rows the AI has judged unimportant, and the two sides arrive at that
  // set differently: the servicified side has it before the page is served, the
  // old dashboard marks rows one at a time as its stream reaches them. Switching
  // the period first photographs a finished set against a half-built one — it is
  // the "N unimportant — manage" line that gives it away, present on one side
  // and absent on the other.
  await settleAi(page);

  await annotate('choosing the 7-day window');
  await page.locator(PERIOD_SELECT).selectOption('7d');

  // The whole round trip in one wait: POST → period.json in this run's directory
  // → reload → re-render with readPeriod() === '7d'. If the POST fails this is
  // the wait that fails, and for the right reason.
  await page.locator(serverSelected('7d'))
    .waitFor({ state: 'attached', timeout: RENDER_TIMEOUT_MS });

  // The reload replaced the document, so everything settleDashboard pinned is
  // gone with it.
  await settleDashboard(page);
  await switchTab(page, annotate, 'correspondence');

  // 7 days is a subset of 30, so these rows' claude answers are already cached;
  // only the five gh searches that take a `since` are newly keyed.
  await settleAi(page);

  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(page.locator(CORRESPONDENCE_PANEL));

  // The assumption TALL rests on, checked rather than trusted.
  const panelFits = await page.locator(CORRESPONDENCE_PANEL).evaluate(
    (el) => el.getBoundingClientRect().height <= window.innerHeight,
  );
  if (!panelFits) {
    throw new Error(
      'The correspondence panel is taller than the desktop-tall viewport. '
      + 'shaka-perf will scroll it to capture it, and .sticky-header will cover '
      + 'the period <select> this test exists to photograph. Raise '
      + 'desktop-tall\'s height in abtests.config.ts, or narrow the period further.',
    );
  }
  // The cursor is still on the <select> after selectOption.
  await page.mouse.move(0, 0);
});
