import { abTest } from 'shaka-shared';
import type { TestType } from 'shaka-shared';
import { waitForStableElementSize } from 'shaka-shared';
import { FREEZE_CSS, UI_ROUNDTRIP_TIMEOUT_MS, UI_TIMEOUT_MS, allowCorrespondenceWrites, applyGlobalBeforeNavigate, desktopOnlyViewports, narrowViewports, requireScenario, settleAi, settleDashboard, startOwnRunDirectory, switchTab } from './shared';

// The Correspondence tab's triage UI — the ARCHIVE button on a row, the
// "N unimportant — manage" line, and the popup behind it — is a third of
// public/dashboard.js and no other test opens any of it. The plain
// "Correspondence tab" test only ever captures the list at rest.
//
// SAFETY: every write here (/api/correspondence-archive,
// /api/correspondence-unimportant) is a POST, and applyGlobalBeforeNavigate
// fulfills those with `{}` before they leave the browser. The server's data/
// files are never touched. What the page then renders is nonetheless exactly
// what a real user sees, because the app updates the DOM itself and only reads
// the response for an error.
//
// No 'perf': these are visual/coverage tests, and every perf test multiplies
// the run by numberOfMeasurements per viewport per side. (audit and
// code_coverage ride along regardless — see withMandatoryTestTypes.)
const TRIAGE_TEST_TYPES = ['visreg', 'accessibility'] satisfies TestType[];

const CORRESPONDENCE_PANEL = '#tab-correspondence';
// showManagedPopup() builds both the archived and the unimportant popup, under
// this one id.
const MANAGED_POPUP = '#archive-popup';
// The first correspondence section's table. `.archive-tooltip` is
// `position:absolute; bottom:100%`, so it floats ABOVE its button and out of
// a row-sized box — the table is the smallest capture that contains it.
// The row whose ARCHIVE button is under the cursor, resolved at CAPTURE time.
//
// This has to be the capture region, and `#tab-correspondence table` must not be
// — which is what it used to be. The tab renders one table PER SECTION — four of them in a recent audit map, at
// heights 712, 3055, 23 and 364 — and `visregSelectors` shoots the FIRST match.
// The hover, meanwhile, picks the first enabled ARCHIVE anywhere in the tab. The
// two coincide only when the first section happens to own that button; when it
// does not, the tooltip opens in a table nobody photographs, the `.first()`
// waitFor below is satisfied by it anyway, and BOTH twins capture the same
// tooltip-free first section — so the run reports "no difference" and goes
// green over a screenshot that proves nothing. Seen exactly that way on desktop.
//
// `:has()` and `:hover` are both plain CSS the browser evaluates when the shot
// is taken, and this test deliberately never parks the pointer, so the cursor is
// still on the button at that moment.
const HOVERED_ARCHIVE_ROW = `${CORRESPONDENCE_PANEL} tr:has(.action-btn-archive:hover)`;
// The row markImportant() puts back: it is the only one carrying the blue
// "marked as important" chip.
const RESTORED_ROW = `${CORRESPONDENCE_PANEL} tr:has(.important-badge)`;
// Headroom for one claude call for one row. Deliberately larger than the
// tab-wide warm settle cap: naming a single row makes the failure legible, and
// the extra budget costs nothing when the row settles in seconds.
const RESTORED_ROW_SETTLE_MS = 120_000;

// How many rows the test hook marks. Three is enough to show a plural count and
// a multi-row popup, and small enough to leave rows still visible in the panel.
// THE ARCHIVE-PATH TESTS ONLY. They build their own fixture by CLICKING ARCHIVE,
// instead of depending on whatever the container had accumulated.
//
// The two unimportant tests deliberately do NOT use this and stay on '/'. Nothing
// in the UI marks an item unimportant — /api/correspondence-unimportant accepts
// only 'mark-important', the restore direction, and onMarkUnimportant is reached
// only from the AI stream. So an empty run directory means
// `unimportantSet.size === 0`, dashboard-html.js:466 renders #unimportant-info
// with display:none, and the "manage" link those tests click never becomes
// clickable. They keep reading the accumulated data/ — a known limitation, not an
// oversight.
// That is only safe because every request carries ?test_run_id=<id>, which
// server.js runDataDir() turns into data/test-runs/<id>/. Nothing lands in the
// real data/, so no later run observes any of it — which is how this file meets
// writing-good-ab-tests.md's "never alter persistent state": by isolating the
// writes rather than forbidding them.
//
// The id is minted PER TEST INSTANCE, by startOwnRunDirectory() at the top of
// each body — not once per file. See that function for what one shared id cost.
// The server-rendered "N unimportant — manage" line.
const UNIMPORTANT_INFO = '#unimportant-info';

// Per-test hook: global setup first (the guide's "compose explicitly" rule), then
// let the two correspondence writes through to the run's own directory.
const writableRun = {
  beforeNavigate: async (ctx) => {
    await applyGlobalBeforeNavigate(ctx);
    await allowCorrespondenceWrites(ctx);
  },
};

// Hover styles (.archive-tooltip, .checkout-cmd::before) fire off the real
// cursor, which lands wherever the last click left it. Park it in the corner so
// a row under the pointer can't reveal a tooltip in one side's shot only.
async function parkPointer(page): Promise<void> {
  await page.mouse.move(0, 0);
}

// The unimportant popup's entry point only exists when the AI stream has already
// judged something unimportant — nothing in the UI marks an item, and
// /api/correspondence-unimportant accepts only 'mark-important'. On a container
// that has not served a run yet, dashboard-html.js:466 renders #unimportant-info
// with display:none and the "manage" link can never be clicked.
//
// Say so, instead of timing out on a hidden element. Not stubbed: a synthetic
// unimportant list would render a popup full of items the app never judged.
async function requireUnimportantItems(page): Promise<void> {
  const info = page.locator(UNIMPORTANT_INFO);
  if (await info.isVisible()) return;
  requireScenario({
    missing: ['at least one item the AI has judged unimportant'],
    because:
      'nothing in the UI marks an item unimportant — onMarkUnimportant is reached '
      + 'only from the AI stream — so a container that has not yet served a run has '
      + 'an empty unimportant map, and #unimportant-info renders display:none',
    setup:
      'run any suite against these containers once (the warm-up suite is enough) so '
      + 'the AI stream judges some correspondence rows, then re-run this test.',
  });
}

async function openCorrespondence(page, annotate): Promise<void> {
  await settleDashboard(page);
  await switchTab(page, annotate, 'correspondence');
}

/**
 * Click ARCHIVE on the first clickable row and wait for the write to COMMIT.
 *
 * Two traps, both of which have cost a run here.
 *
 * `tr:visible`: archiveItem() hides the row it acted on but leaves it in the
 * DOM, and 'ai-done' hides every row the AI judged unimportant
 * (public/dashboard.js:533). Both still match a plain button selector, so
 * `.first()` can resolve to a display:none button and the click sits out its
 * actionability timeout instead of acting on a real row.
 *
 * Waiting on the RESPONSE, not the DOM: archiveItem() hides the row and bumps
 * #archive-count optimistically (public/dashboard.js:311-315) and never waits
 * for its own fetch, so `#archive-info` becoming visible proves only that the
 * click was handled in the browser. Any dependent READ — the archived-items
 * popup's GET, a second archive — can and does overtake the uncommitted write.
 * The server writes before it responds, so the response is the first moment the
 * row really is archived.
 */
async function archiveFirstRow(page, annotate): Promise<void> {
  await annotate('clicking ARCHIVE on the first row');
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().includes('/api/correspondence-archive') && r.request().method() === 'POST',
      { timeout: UI_ROUNDTRIP_TIMEOUT_MS },
    ),
    page.locator(`${CORRESPONDENCE_PANEL} tr:visible .action-btn-archive:not(.action-btn-disabled)`)
      .first()
      .click(),
  ]);
  if (!response.ok()) {
    throw new Error(`archive POST failed: ${response.status()} ${await response.text()}`);
  }
  await page.locator('#archive-info').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
}

// ── ARCHIVE a row ────────────────────────────────────────────────────────────

abTest('Archive a correspondence row', {
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  visregSelectors: [CORRESPONDENCE_PANEL],
  // The click now reaches the real endpoint instead of a stubbed {}. It writes
  // into this instance's own data/test-runs/<id>/, so the row really is archived
  // server-side — which is what lets the popup test below have something to show.
  config: { shared: writableRun },
}, async ({ page, annotate }) => {
  // First: this instance's OWN run directory, so what it archives below is the
  // only thing in it. Must precede settleDashboard — it re-navigates.
  await startOwnRunDirectory(page);
  await openCorrespondence(page, annotate);
  // The ARCHIVE button is inert (.action-btn-disabled, no onclick) until
  // 'ai-done' wires it up per row, so the whole tab has to finish first.
  await settleAi(page);

  // archiveItem() hides the row, decrements its section heading and the tab
  // label, and reveals the "N archived — manage" line. That line is the new UI
  // this shot is evidence for; the panel reflows around it, so wait for the
  // reflow to stop before capturing.
  await archiveFirstRow(page, annotate);
  await waitForStableElementSize(page.locator(CORRESPONDENCE_PANEL));
  await parkPointer(page);
});

// ── The unimportant-items popup ──────────────────────────────────────────────

// Items claude judged unimportant are hidden from the list and counted in
// "N unimportant — manage". The popup behind that link is a GET
// (/api/correspondence-unimportant) — it reads the server's list and writes
// nothing, so this test needs no interception at all.
// FIXTURE DEPENDENCY — read this before moving or reordering these two tests.
//
// Both read `#unimportant-info`, which the server renders HIDDEN when
// data/correspondence-unimportant.json is absent (dashboard-html.js:466). That
// file is NOT seeded: the app writes it from inside the AI stream as claude
// judges rows unimportant (server.js onMarkUnimportant). So it exists only on a
// container that has already served a run — these two tests FAIL on a freshly
// built container, on an unclickable link, and PASS afterwards. That happened
// for real after the 12:33 rebuild.
//
// So a warm-up run is a PRECONDITION here, not just a speed optimisation.
//
// It is an order dependency across runs and it is not acceptable as a permanent
// state; COVERAGE_TODO.md items 1 and 8 are the fix — seed both files
// identically, AND stop the AI stream persisting to them under TWIN_SERVERS.
// Item 8 is what makes item 1 hold beyond the first run: seed without it and
// these writes mutate the fixture again immediately.
//
// The `.archive-item` sort below exists for the same root cause: each container
// accumulates its own order, so the two sides can list the same items
// differently. Seeded fixtures would let that sort be deleted.

abTest('Unimportant items popup', {
  // NOTE: this test still depends on what the container accumulated — see the
  // warm-up precondition above and requireUnimportantItems() below, which fails
  // with a named scenario rather than timing out when the set is empty.
  //
  // An earlier comment here described a `?test_mark_unimportant=N` render-only
  // hook that would have removed that dependency. No such hook exists: grep
  // server.js and the string appears nowhere. It was a plan, written as though
  // it had shipped, and it hid the fact that this test reads shared state.
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  visregSelectors: [MANAGED_POPUP],
}, async ({ page, annotate }) => {
  await openCorrespondence(page, annotate);
  // Deliberately no settleAi: the link is server-rendered and the popup's
  // contents come from that GET, so neither depends on the AI stream — and the
  // capture region is the popup alone.
  await requireUnimportantItems(page);
  await annotate('opening the unimportant-items popup via "manage"');
  await page.locator('#unimportant-info a').click();

  const popup = page.locator(MANAGED_POPUP);
  await popup.locator('.archive-item').first().waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
  // No sort here any more. showManagedPopup() sorts by updatedAt (GitHub's own
  // timestamp, so both sides read the same value) with the URL as tiebreaker, so
  // the list order is deterministic before it reaches the browser.
  await page.addStyleTag({ content: FREEZE_CSS });
  // The first item being visible is the first success signal: the rest of the
  // list is still being appended and the popup is still growing.
  await waitForStableElementSize(popup);
  await parkPointer(page);
});

// ── Restore one of them ──────────────────────────────────────────────────────

abTest('Restore an unimportant item', {
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  visregSelectors: [CORRESPONDENCE_PANEL],
  // Desktop only, and NOT for cost: narrower viewports cannot reliably perform
  // this interaction at all. `#archive-popup .archive-item` is a flex row whose
  // <a> has `word-break: break-all`, so a long PR title grows across the
  // "important" button and takes its pointer events — playwright reports
  // "<a …>Ticketed Events: scaffold ticket checkout page</a> intercepts pointer
  // events", and a human's thumb lands on the link the same way. Measured:
  // phone fails outright, tablet is on the edge (it failed once and passed on
  // the retry — the overlap depends on the title's length against the width).
  // That is an app bug, logged in COVERAGE_TODO.md B1; this test captures the
  // interaction where it works rather than faking a click past the overlap.
  // Narrow to desktop — but through desktopOnlyViewports(), so the audit stage
  // (force-added by withMandatoryTestTypes) narrows with it. Overriding visreg
  // alone left audit inheriting desktop+phone: a measured viewport with no
  // screenshot behind it.
  config: {
    ...desktopOnlyViewports(),
    // The only test in the suite that drives the AI stream TWICE: once for the
    // tab, then again for the row it puts back — which returns to the queue as
    // "queued...". Two settles plus the initial render do not fit the
    // file-level 90s budget, so it declares its own instead of raising
    // everyone else's (see the run-abtests skill).
    //
    // 240s, not 180s, because the pool cap MUST exceed the sum of this test's
    // own waits or it fires first and replaces a precise per-wait error with a
    // useless "task timeout after 180000ms":
    //   25 render + 10 switchTab + 30 settleAi + 15 popup + 10 row
    //   + 120 RESTORED_ROW_SETTLE_MS = 210s > 180s.
    // This is the most expensive test in the suite and the only one that earns
    // it; every other test stays on the file-level 90s.
    shared: { timeoutMs: 240_000 },
  },
}, async ({ page, annotate }) => {
  await openCorrespondence(page, annotate);
  // Settle first: restoreItem() un-hides a row into a list whose other rows
  // would otherwise still be mid-stream.
  await settleAi(page);

  await requireUnimportantItems(page);
  await annotate('opening the unimportant-items popup via "manage"');
  await page.locator('#unimportant-info a').click();
  const firstItem = page.locator(`${MANAGED_POPUP} .archive-item`).first();
  await firstItem.waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
  // The popup is still filling; clicking a row while the list is being appended
  // can hit a different item than the one that was measured.
  await waitForStableElementSize(page.locator(MANAGED_POPUP));

  await annotate('clicking "important" on the first item');
  await firstItem.locator('.unarchive-btn').click();
  // markImportant() closes the popup, re-shows the row and tags it with a blue
  // "marked as important" chip — the chip is what this screenshot is for.
  await page.locator(RESTORED_ROW).first().waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
  // The restored row goes back into the AI queue, so it returns as "queued..."
  // and must reach a real status before the capture.
  //
  // Waiting on this ONE row rather than calling settleAi again. Read the history
  // before changing it back: this wait originally WAS a second settleAi, it blew
  // the 30s cap twice, and I first blamed "a cold prompt for one row". That was
  // wrong — see COVERAGE_TODO.md B3. The real cause was the server's single
  // global enqueue slot being nulled by a sibling page closing, which makes
  // /api/ai-enqueue answer ok:true and enqueue nothing. A targeted wait does not
  // fix that (nothing does, above parallelism 1) and neither would a bigger
  // budget.
  //
  // It stays targeted for the reasons that survived: this row is the only one
  // still moving, so naming it makes the failure say so, and 120s is honest
  // headroom for a single claude call rather than the tab-wide warm-cache cap.
  await page.locator(`${RESTORED_ROW} .status-text:not(.loading)`).first().waitFor({
    state: 'visible',
    timeout: RESTORED_ROW_SETTLE_MS,
  });
  // ai-done re-rendered the row; re-freeze what settleAi would have re-frozen.
  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(page.locator(CORRESPONDENCE_PANEL));
  await parkPointer(page);
});

// ── The ARCHIVE button's warning ─────────────────────────────────────────────

// `.archive-tooltip` — "YOU WILL NOT SEE UPDATES FOR THIS PR!!!" — is written
// into the ARCHIVE button by the 'ai-done' handler and shown only on
// `.action-btn-archive:hover`. The visibility maps put it at 0% in every test
// that has ever run: it is in the DOM of every triaged correspondence row and
// in no screenshot. It is also the app's one destructive-action warning, which
// makes "nobody has ever looked at it" the wrong state for it to be in.
abTest('Archive button warning tooltip', {
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  visregSelectors: [HOVERED_ARCHIVE_ROW],
  // Desktop and phone, not all three. Desktop is the ordinary rendering; phone
  // is the one that can go wrong, because the tooltip is `white-space: nowrap;
  // left: 0` and a 375px viewport is where a nowrap box runs off the edge.
  // Tablet would buy a third settleAi and nothing else.
  config: narrowViewports(['desktop', 'phone']),
}, async ({ page, annotate }) => {
  await openCorrespondence(page, annotate);
  // The tooltip does not exist until 'ai-done' rewrites the button's innerHTML,
  // which is also what takes .action-btn-disabled off it.
  await settleAi(page);

  await annotate('hovering ARCHIVE to read its warning');
  // `tr:visible` for the same reason archiveFirstRow() needs it: a row the AI
  // judged unimportant is display:none but still matches the button selector,
  // and hovering one waits out its actionability timeout.
  await page.locator(`${CORRESPONDENCE_PANEL} tr:visible .action-btn-archive:not(.action-btn-disabled)`)
    .first()
    .hover();
  // Scoped to the hovered row, not to the tab. A tab-wide `.first()` would be
  // satisfied by a tooltip in a section this shot does not contain — which is
  // how this test used to pass while photographing no tooltip at all.
  const hoveredRow = page.locator(HOVERED_ARCHIVE_ROW);
  await hoveredRow.locator('.archive-tooltip').waitFor({
    state: 'visible',
    timeout: UI_TIMEOUT_MS,
  });
  await page.addStyleTag({ content: FREEZE_CSS });
  // Every interaction test in this suite ends by waiting for its own capture
  // region to stop moving. Uniform ending, so the next person who copies one of
  // these as a template copies the whole shape.
  await waitForStableElementSize(hoveredRow);
  // No parkPointer here: the hover IS the test.
});

// ── The archived-items popup ─────────────────────────────────────────────────

// COVERAGE_TODO listed showArchived() and unarchiveItem() as unreachable: the
// popup only renders when correspondence-archive.json is non-empty, and no test
// could safely make it so. With ?test_run_id isolating the write, the test can
// simply archive a row and then open the popup it just populated — a fixture it
// builds itself, in a directory nothing else reads.
//
// Distinct from 'Unimportant items popup': same #archive-popup id (both come
// from showManagedPopup) but a different list, a different title, and a
// different restore button.
abTest('Archived items popup', {
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  visregSelectors: [MANAGED_POPUP],
  config: { ...desktopOnlyViewports(), shared: writableRun },
}, async ({ page, annotate }) => {
  // First: this instance's OWN run directory, so what it archives below is the
  // only thing in it. Must precede settleDashboard — it re-navigates.
  await startOwnRunDirectory(page);
  await openCorrespondence(page, annotate);
  await settleAi(page);

  // archiveFirstRow waits for the POST's response, which is what makes the
  // popup's GET below safe: the row is committed before anything reads it.
  await archiveFirstRow(page, annotate);

  await annotate('opening the archived-items popup via "manage"');
  await page.locator('#archive-info a').click();
  const popup = page.locator(MANAGED_POPUP);
  await popup.locator('.archive-item').first().waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(popup);
  await parkPointer(page);
});

// ── Putting an archived item back ────────────────────────────────────────────

// unarchiveItem() -> restoreItem() was never called by any test: the archived
// popup could not be populated, so its "unarchive" button had nothing to act on.
// The run-directory isolation changes that — this test archives a row for real,
// then puts it back through the popup, exercising the whole restore path
// (row un-hidden, heading count incremented, the item re-queued for the AI).
abTest('Unarchive an item from the popup', {
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  visregSelectors: [CORRESPONDENCE_PANEL],
  config: {
    ...desktopOnlyViewports(),
    // Archive + settle + restore + settle again. Same shape as 'Restore an
    // unimportant item', which needs 240s for the same reason.
    shared: { timeoutMs: 240_000, beforeNavigate: writableRun.beforeNavigate },
  },
}, async ({ page, annotate }) => {
  // First: this instance's OWN run directory, so what it archives below is the
  // only thing in it. Must precede settleDashboard — it re-navigates.
  await startOwnRunDirectory(page);
  await openCorrespondence(page, annotate);
  await settleAi(page);

  // TWO rows, and the second one is load-bearing. showManagedPopup()'s restore
  // handler ends `if (data[opts.remainingKey] > 0) opts.reopenFn()`
  // (public/dashboard.js:265) — the popup reopens onto what is LEFT. Archive one
  // row and unarchiving it empties the list, that branch never runs, and the
  // behaviour a user sees when they restore one of several is covered by
  // nothing. It used to run only because every archive test shared one server
  // directory and this popup happened to inherit their rows; per-instance
  // isolation removed that accident, and this restores it on purpose.
  // The same locator archiveFirstRow() clicks through, used here only to COUNT
  // what is available before committing to a two-row fixture. `tr:visible` is
  // load-bearing in that count too: rows the AI hid as unimportant still match
  // the button selector and would inflate it.
  const archiveButtons = page.locator(
    `${CORRESPONDENCE_PANEL} tr:visible .action-btn-archive:not(.action-btn-disabled)`,
  );
  // Two archivable rows are the fixture. How many survive depends on how many
  // the AI auto-hid as unimportant, which no test can arrange — so say that,
  // rather than time out on a click with nothing to click.
  const archivable = await archiveButtons.count();
  if (archivable < 2) {
    requireScenario({
      missing: [`two archivable correspondence rows (found ${archivable})`],
      because:
        "'ai-done' hides every row the AI judged unimportant, so how many rows "
        + 'stay visible with an enabled ARCHIVE button depends on live GitHub '
        + 'data and on what claude said about it',
      setup:
        'this needs a period with at least two correspondence items the AI keeps '
        + 'as important — widen the period, or wait for more open threads.',
    });
  }
  // Always the first row: archiving hides it, so the next one takes its place.
  // Each call waits for its own POST to commit before the next click goes out —
  // the guide's "settle one mutation before starting a dependent mutation".
  await archiveFirstRow(page, annotate);
  await archiveFirstRow(page, annotate);

  await annotate('opening the archived-items popup via "manage"');
  await page.locator('#archive-info a').click();
  const popup = page.locator(MANAGED_POPUP);
  // The SECOND item, not the first: the popup renders from a GET of the run's
  // directory, so two rows in it is the proof that both archive POSTs committed
  // server-side. Waiting for the first would pass with only one of them stored,
  // and then the restore below would empty the list and quietly skip the reopen
  // branch this test exists to cover.
  await popup.locator('.archive-item').nth(1).waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });

  await annotate('clicking "unarchive" on the first item');
  await popup.locator('.unarchive-btn').first().click();

  // restoreItem un-hides the row and re-enqueues it, so it returns to the list
  // as "queued..." and then settles again. Wait for the row to hold a real
  // status, not for the popup to vanish — that is the first success signal, not
  // the durable one.
  await page.locator(`${CORRESPONDENCE_PANEL} tr:not([data-archived]) .status-text:not(.loading)`)
    .first()
    .waitFor({ state: 'visible', timeout: RESTORED_ROW_SETTLE_MS });
  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(page.locator(CORRESPONDENCE_PANEL));
  await parkPointer(page);
});
