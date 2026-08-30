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

// The Correspondence tab's time-window <select> (dashboard-html.js:462).
//
// It is the dashboard's only control that writes a setting and then RELOADS on
// the answer, and that shape is why it needs its own test. Every other write in
// this app repaints a row from the response; this one throws away the whole
// document and asks the server to render the next one — so a broken POST does
// not degrade the page, it silently leaves the user on the old period.
//
// That is not hypothetical. d06d0ab made the four correspondence files
// directory-scoped and swept writePeriod() into the same edit, giving it a `dir`
// it never had a parameter for. `POST /api/period` answered
// 500 {"error":"dir is not defined"} from that commit until this test was
// written: changePeriod() threw on the error payload, location.reload() never
// ran, and the only symptom was the red banner. Nothing caught it — the suite
// stubs /api/period with `{}` (shared.ts MUTATING_ENDPOINTS), so the real
// handler was never called, and eslint.config.js enables no `no-undef`.
//
// So this test deliberately does NOT take the stub. It drives the real handler
// and asserts on what only the server can produce.

const CORRESPONDENCE_PANEL = '#tab-correspondence';
const PERIOD_SELECT = `${CORRESPONDENCE_PANEL} .period-select`;

// Two categories, matching app-update.abtest.ts: the subject is a server round
// trip, not a number. `withMandatoryTestTypes` force-adds audit and
// code_coverage, which is why desktopOnlyViewports() below has to pin every
// category rather than just visreg.
const PERIOD_TEST_TYPES = ['visreg', 'accessibility'] satisfies TestType[];

/**
 * The option the SERVER marked selected, which is not the same thing as the
 * option the browser has selected.
 *
 * `selectOption` sets the option's `selected` PROPERTY; the `selected`
 * ATTRIBUTE this matches reflects `defaultSelected` and is only ever written by
 * dashboard-html.js:185 rendering `period`. So this selector cannot match in the
 * pre-reload document no matter what the user picked — it matches only once the
 * write has landed, been read back, and been rendered into a new document.
 *
 * That is what makes it both the reload barrier and the assertion.
 */
const serverSelected = (value: string) =>
  `${PERIOD_SELECT} option[value="${value}"][selected]`;

/**
 * A viewport the whole panel fits in — 1280x3000, registered in
 * abtests.config.ts.
 *
 * Not a style preference; the shot is wrong without it. At desktop (800px) the
 * panel is taller than the viewport, so shaka-perf scrolls it to y=0 to capture
 * it — and `.sticky-header` (position:sticky, top:0, z-index:100) stays put and
 * paints over its first 82px. Measured on a live container at 800px: header
 * y=0..82, and the Correspondence heading holding the <select> y=0..49.
 * Entirely underneath it. The first version of this test passed three burn
 * iterations with byte-identical screenshots that did not contain the <select>
 * at all.
 *
 * At 3000px the 7-day panel measures ~692px, so nothing scrolls (scrollY stays
 * 0), the header sits above the panel in normal flow, and the <select> lands at
 * y~171 in the clear. The capture is also the WHOLE panel rather than its top
 * 800px, which is the evidence this test is supposed to produce.
 *
 * The fit is asserted in the body, not assumed — see the guard there.
 */
const TALL = ['desktop-tall'] satisfies [string, ...string[]];

// Global setup first (the guide's "compose explicitly" rule), then let the one
// write this test is about through to the run's own directory.
const writablePeriod = {
  beforeNavigate: async (ctx) => {
    await applyGlobalBeforeNavigate(ctx);
    await allowPeriodWrites(ctx);
  },
};

abTest('Correspondence period switch to 7 days', {
  startingPath: '/',
  testTypes: PERIOD_TEST_TYPES,
  // The panel, not the <select> alone. The period is a filter: a shot of the
  // control without the rows it filters cannot show that it did anything.
  visregSelectors: [CORRESPONDENCE_PANEL],
  // One viewport, and a tall one — see TALL. The subject is a round trip, and
  // 'Correspondence tab' already captures this panel's responsive rendering at
  // the three normal sizes.
  config: { ...narrowViewports(TALL), shared: writablePeriod },
}, async ({ page, annotate }) => {
  // REQUIRED, not a precaution, and it must precede settleDashboard — it
  // re-navigates. Two things depend on it:
  //
  //   1. Safety. allowPeriodWrites refuses to install without the id, and
  //      without it the server would write the real data/period.json — silently
  //      repointing the dashboard's time window for every later run and for the
  //      human who owns the container.
  //   2. Determinism. control_volume and experiment_volume are separate, so
  //      each side's data/period.json is whatever that container accumulated.
  //      A fresh run directory has none, so both sides start from readPeriod()'s
  //      '30d' default and therefore from the same gh queries and the same rows.
  await startOwnRunDirectory(page);
  await settleDashboard(page);

  // The starting state, asserted rather than assumed: an empty run directory
  // must render 30 days as the server's choice.
  await page.locator(serverSelected('30d')).waitFor({ state: 'attached' });

  await switchTab(page, annotate, 'correspondence');

  await annotate('choosing the 7-day window');
  await page.locator(PERIOD_SELECT).selectOption('7d');

  // The whole round trip in one wait: POST /api/period → period.json in this
  // run's directory → location.reload() → /api/status re-renders with
  // readPeriod() === '7d'. Budgeted as a render because that is what it is.
  //
  // If the POST fails, this is the wait that fails, and it fails for the right
  // reason — the page is still the pre-reload document. (browserConsole.failOn
  // catches it too, via showError's console.error, but a stuck barrier names
  // the missing state.)
  await page.locator(serverSelected('7d'))
    .waitFor({ state: 'attached', timeout: RENDER_TIMEOUT_MS });

  // The reload replaced the document, so everything settleDashboard pins — the
  // freeze stylesheet, the to-the-minute dates in the h1 and footer — is gone
  // with it and has to be redone on the new one.
  await settleDashboard(page);
  await switchTab(page, annotate, 'correspondence');

  // 7 days is a subset of 30, so these rows' claude answers are already in the
  // shared proxy cache; only the five gh searches that take a `since`
  // (server.js periodToSince) are newly keyed, and both twins share one proxy.
  await settleAi(page);

  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(page.locator(CORRESPONDENCE_PANEL));

  // The one assumption TALL rests on, checked rather than trusted. If the panel
  // ever outgrows the viewport, shaka-perf scrolls it under the sticky header
  // and the capture silently loses the <select> — a green test with no evidence
  // in it, which is exactly how this test failed its first review. Fail loudly
  // instead, and say what to do about it.
  const panelFits = await page.locator(CORRESPONDENCE_PANEL).evaluate(
    (el) => el.getBoundingClientRect().height <= window.innerHeight,
  );
  if (!panelFits) {
    throw new Error(
      'The correspondence panel is taller than the desktop-tall viewport. '
      + 'shaka-perf will scroll it to capture it, and .sticky-header will cover '
      + 'the period <select> this test exists to photograph. Raise '
      + 'DESKTOP_TALL_VIEWPORT, or narrow the period further.',
    );
  }
  // Hover styles fire off the real cursor, which is still sitting on the
  // <select> after selectOption. Park it so one side cannot capture a hover.
  await page.mouse.move(0, 0);
});
