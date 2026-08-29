import { abTest } from 'shaka-shared';
import type { TestType } from 'shaka-shared';
import { waitForStableElementSize } from 'shaka-shared';
import { FREEZE_CSS, desktopOnlyViewports, narrowViewports, settleAi, settleDashboard, switchTab } from './shared';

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
const CORRESPONDENCE_TABLE = `${CORRESPONDENCE_PANEL} table`;
// The row markImportant() puts back: it is the only one carrying the blue
// "marked as important" chip.
const RESTORED_ROW = `${CORRESPONDENCE_PANEL} tr:has(.important-badge)`;
// Headroom for one claude call for one row. Deliberately larger than the
// tab-wide warm settle cap: naming a single row makes the failure legible, and
// the extra budget costs nothing when the row settles in seconds.
const RESTORED_ROW_SETTLE_MS = 120_000;

// Hover styles (.archive-tooltip, .checkout-cmd::before) fire off the real
// cursor, which lands wherever the last click left it. Park it in the corner so
// a row under the pointer can't reveal a tooltip in one side's shot only.
async function parkPointer(page): Promise<void> {
  await page.mouse.move(0, 0);
}

async function openCorrespondence(page, annotate): Promise<void> {
  await settleDashboard(page);
  await switchTab(page, annotate, 'correspondence');
}

// ── ARCHIVE a row ────────────────────────────────────────────────────────────

abTest('Archive a correspondence row', {
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  visregSelectors: [CORRESPONDENCE_PANEL],
}, async ({ page, annotate }) => {
  await openCorrespondence(page, annotate);
  // The ARCHIVE button is inert (.action-btn-disabled, no onclick) until
  // 'ai-done' wires it up per row, so the whole tab has to finish first.
  await settleAi(page);

  await annotate('clicking ARCHIVE on the first row');
  await page.locator(`${CORRESPONDENCE_PANEL} .action-btn-archive:not(.action-btn-disabled)`)
    .first()
    .click();
  // archiveItem() hides the row, decrements its section heading and the tab
  // label, and reveals the "N archived — manage" line. That line is the new UI
  // this shot is evidence for; the panel reflows around it, so wait for the
  // reflow to stop before capturing.
  await page.locator('#archive-info').waitFor({ state: 'visible', timeout: 10_000 });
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
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  visregSelectors: [MANAGED_POPUP],
}, async ({ page, annotate }) => {
  await openCorrespondence(page, annotate);
  // Deliberately no settleAi: the link is server-rendered and the popup's
  // contents come from that GET, so neither depends on the AI stream — and the
  // capture region is the popup alone.
  await annotate('opening the unimportant-items popup via "manage"');
  await page.locator('#unimportant-info a').click();

  const popup = page.locator(MANAGED_POPUP);
  await popup.locator('.archive-item').first().waitFor({ state: 'visible', timeout: 15_000 });
  // The ORDER of this list is nondeterministic across the two sides, and no wait
  // can fix it. The server builds it from data/unimportant.json, which the AI
  // stream appends to as each row is judged (server.js onMarkUnimportant), and
  // each container has its own data/ volume — so the two sides accumulate the
  // same entries in whatever order their rows happened to finish. Sort by text
  // so the shot compares the SET of unimportant items, which is the
  // deterministic part and the part this screenshot is evidence for. Same
  // treatment, and the same reason, as the syscall lines in status-log.abtest.ts.
  await page.evaluate((selector) => {
    const items = [...document.querySelectorAll(`${selector} .archive-item`)] as HTMLElement[];
    const parent = items[0].parentElement as HTMLElement;
    // Code-unit order, not localeCompare. Both sides only have to agree with
    // EACH OTHER, and this runs in page.evaluate — i.e. in the measurement
    // browser on the HOST, one per run, not in either container — so the two
    // sides already share a collation and localeCompare would have been correct
    // here. `<` is just one fewer unstated premise: it cannot be changed by a
    // locale, and nothing reads this order for human consumption. Do not
    // "restore" localeCompare on the grounds that it reads better.
    items.sort((a, b) => {
      const x = a.textContent ?? '';
      const y = b.textContent ?? '';
      return x < y ? -1 : x > y ? 1 : 0;
    });
    for (const item of items) parent.appendChild(item);
  }, MANAGED_POPUP);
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

  await annotate('opening the unimportant-items popup via "manage"');
  await page.locator('#unimportant-info a').click();
  const firstItem = page.locator(`${MANAGED_POPUP} .archive-item`).first();
  await firstItem.waitFor({ state: 'visible', timeout: 15_000 });
  // The popup is still filling; clicking a row while the list is being appended
  // can hit a different item than the one that was measured.
  await waitForStableElementSize(page.locator(MANAGED_POPUP));

  await annotate('clicking "important" on the first item');
  await firstItem.locator('.unarchive-btn').click();
  // markImportant() closes the popup, re-shows the row and tags it with a blue
  // "marked as important" chip — the chip is what this screenshot is for.
  await page.locator(RESTORED_ROW).first().waitFor({ state: 'visible', timeout: 10_000 });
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
  visregSelectors: [CORRESPONDENCE_TABLE],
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
  await page.locator(`${CORRESPONDENCE_TABLE} .action-btn-archive:not(.action-btn-disabled)`)
    .first()
    .hover();
  await page.locator(`${CORRESPONDENCE_TABLE} .archive-tooltip`).first().waitFor({
    state: 'visible',
    timeout: 10_000,
  });
  await page.addStyleTag({ content: FREEZE_CSS });
  // Every interaction test in this suite ends by waiting for its own capture
  // region to stop moving. Uniform ending, so the next person who copies one of
  // these as a template copies the whole shape.
  await waitForStableElementSize(page.locator(CORRESPONDENCE_TABLE).first());
  // No parkPointer here: the hover IS the test.
});
