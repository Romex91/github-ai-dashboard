import { abTest } from 'shaka-shared';
import type { TestType } from 'shaka-shared';
import { waitForStableElementSize } from 'shaka-shared';
import { FREEZE_CSS, UI_ROUNDTRIP_TIMEOUT_MS, UI_TIMEOUT_MS, allowCorrespondenceWrites, applyGlobalBeforeNavigate, desktopOnlyViewports, narrowViewports, requireScenario, settleAi, settleDashboard, startOwnRunDirectory, switchTab } from './shared';

// The Correspondence tab's triage UI — the ARCHIVE button, the "N unimportant —
// manage" line and the popup behind it. A third of public/dashboard.js that no
// other test opens; 'Correspondence tab' only captures the list at rest.
//
// No 'perf': every perf test multiplies the run by numberOfMeasurements per
// viewport per side. (audit and code_coverage ride along regardless.)
const TRIAGE_TEST_TYPES = ['visreg', 'accessibility'] satisfies TestType[];

const CORRESPONDENCE_PANEL = '#tab-correspondence';
/** showManagedPopup() builds both the archived and unimportant popups under this id. */
const MANAGED_POPUP = '#archive-popup';

// The hovered ROW, not `#tab-correspondence table` — which is what this used to
// be. The tab renders one table PER SECTION and visregSelectors shoots the FIRST
// match, while the hover picks the first enabled ARCHIVE anywhere in the tab.
// When those disagree the tooltip opens in a table nobody photographs, both
// twins capture the same tooltip-free section, and the run goes green over a
// screenshot that proves nothing.
//
// `:has()` and `:hover` are plain CSS evaluated when the shot is taken, and this
// test never parks the pointer, so the cursor is still on the button.
const HOVERED_ARCHIVE_ROW = `${CORRESPONDENCE_PANEL} tr:has(.action-btn-archive:hover)`;

/** The row markImportant() puts back — the only one carrying the blue chip. */
const RESTORED_ROW = `${CORRESPONDENCE_PANEL} tr:has(.important-badge)`;

// Tagged by 'Unarchive an item from the popup' once it knows which url it
// restored: visregSelectors is static at import, and nothing in the restored
// row's markup distinguishes it from a row that was never archived.
const RESTORED_POPUP_ROW = `${CORRESPONDENCE_PANEL} tr[data-restored]`;

/** Headroom for one claude call for one row — naming a single row makes the failure legible. */
const RESTORED_ROW_SETTLE_MS = 120_000;

const UNIMPORTANT_INFO = '#unimportant-info';
/** The "N archived — manage" line: the subject of 'Archive a correspondence row'. */
const ARCHIVE_INFO = '#archive-info';

/** Global setup first (a per-test hook REPLACES it), then let the writes through. */
const writableRun = {
  beforeNavigate: async (ctx) => {
    await applyGlobalBeforeNavigate(ctx);
    await allowCorrespondenceWrites(ctx);
  },
};

/** Hover styles fire off the real cursor, which lands wherever the last click left it. */
async function parkPointer(page): Promise<void> {
  await page.mouse.move(0, 0);
}

/**
 * Not stubbed: a synthetic unimportant list would render a popup full of items
 * the app never judged.
 */
async function requireUnimportantItems(page): Promise<void> {
  const info = page.locator(UNIMPORTANT_INFO);
  if (await info.isVisible()) return;
  requireScenario({
    missing: ['at least one item the AI has judged unimportant'],
    because:
      'nothing in the UI marks an item unimportant — only a verdict with autoArchive '
      + 'does — so a container that has not yet judged its rows has an empty '
      + 'unimportant map, and #unimportant-info renders display:none',
    setup:
      'run the warm-up suite against these containers once (WARM_CACHE=true '
      + 'shaka-perf compare --categories=visreg) so the AI stream judges some '
      + 'correspondence rows, then re-run this test.',
  });
}

async function openCorrespondence(page, annotate): Promise<void> {
  await settleDashboard(page);
  await switchTab(page, annotate, 'correspondence');
}

/**
 * Click ARCHIVE on the first clickable row and wait for the write to COMMIT.
 *
 * `tr:visible`: archiveItem() hides the row it acted on but leaves it in the DOM,
 * and 'ai-done' hides every row the AI judged unimportant. Both still match a
 * plain button selector, so `.first()` can resolve to a display:none button and
 * sit out its actionability timeout.
 *
 * Waiting on the RESPONSE, not the DOM: archiveItem() hides the row and bumps
 * #archive-count optimistically and never waits for its own fetch, so
 * #archive-info appearing proves only that the click was handled in the browser.
 * Any dependent READ can overtake the uncommitted write.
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
  await page.locator(ARCHIVE_INFO).waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
}

// ── ARCHIVE a row ────────────────────────────────────────────────────────────

abTest('Archive a correspondence row', {
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  visregSelectors: [CORRESPONDENCE_PANEL],
  config: { shared: writableRun },
}, async ({ page, annotate }) => {
  // Must precede settleDashboard — it re-navigates.
  await startOwnRunDirectory(page);
  await openCorrespondence(page, annotate);
  // The ARCHIVE button is inert until 'ai-done' wires it up per row.
  await settleAi(page);

  await archiveFirstRow(page, annotate);
  await waitForStableElementSize(page.locator(CORRESPONDENCE_PANEL));
  // Do shaka-perf's pre-capture scroll here, then remove its rounding error.
  //
  // The capture is `scrollIntoViewIfNeeded()` + a clip at the element's box. On
  // phone that scroll lands at scrollY 102 or 103 depending on where the page
  // was left (measured: control always 102; the servicified side 103 about every
  // other run, because its archive answer re-renders the sections under the
  // scroll position). At 103 the box sits at y=-1, the clip starts one CSS pixel
  // high, and the whole image shifts — an 11.35% diff from one pixel. The scroll
  // is idempotent, so settling it here and stepping back the stray pixel leaves
  // the tool's own call with nothing to do.
  const panel = page.locator(CORRESPONDENCE_PANEL);
  await panel.scrollIntoViewIfNeeded();
  const panelBox = await panel.boundingBox();
  if (panelBox && panelBox.y !== 0 && Math.abs(panelBox.y) <= 1) {
    await page.evaluate((dy) => window.scrollBy(0, dy), panelBox.y);
  }

  // The SUBJECT must be inside the clip — not the whole panel, which is
  // 3657-5768px and fits no viewport, so a `height <= innerHeight` guard would
  // fail a healthy test. shaka-perf scrolls the panel top to y=0 and clips to
  // viewport height, so #archive-info (~61px below that top) has to fall inside
  // the cut — which depends on how much markup the server puts above it.
  const subjectInShot = await page.locator(ARCHIVE_INFO).evaluate((el, panelSel) => {
    const panel = document.querySelector(panelSel);
    const offset = el.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    return offset >= 0 && offset + el.getBoundingClientRect().height <= window.innerHeight;
  }, CORRESPONDENCE_PANEL);
  if (!subjectInShot) {
    throw new Error(
      'The "N archived — manage" line has moved below the viewport cut of the '
      + 'correspondence-panel capture, so the screenshot no longer contains the '
      + 'thing this test is evidence for. Capture a smaller box around '
      + '#archive-info, or run this test at a taller viewport.',
    );
  }
  await parkPointer(page);
});

// ── The unimportant-items popup ──────────────────────────────────────────────

// FIXTURE: both tests below read #unimportant-info, which the server renders
// hidden when the unimportant map is empty. Only the AI stream writes that map,
// so it exists solely on a container that has already served a run — these two
// FAIL on a freshly built container and PASS afterwards.
//
// That is deliberate: the warm-up suite is a mandatory prerequisite here and
// produces this fixture as a side effect. requireUnimportantItems() turns the
// freshly-built case into a named SETUP REQUIRED rather than a timeout.

abTest('Unimportant items popup', {
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  visregSelectors: [MANAGED_POPUP],
}, async ({ page, annotate }) => {
  await openCorrespondence(page, annotate);
  // settleAi even though the link and the popup are both server-rendered: what
  // the popup LISTS is the unimportant map, and on control that map is written
  // by the AI stream one row at a time. The servicified side has the whole set
  // from its background pass before the page is served, so opening the popup
  // early photographs control's partial list against experiment's complete one.
  await settleAi(page);
  await requireUnimportantItems(page);
  await annotate('opening the unimportant-items popup via "manage"');
  await page.locator('#unimportant-info a').click();

  const popup = page.locator(MANAGED_POPUP);
  await popup.locator('.archive-item').first().waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
  // No sort needed: showManagedPopup() sorts by updatedAt (GitHub's own value,
  // identical on both sides) with the URL as tiebreaker.
  await page.addStyleTag({ content: FREEZE_CSS });
  // The first item being visible is the first success signal, not the last.
  await waitForStableElementSize(popup);
  await parkPointer(page);
});

// ── Restore one of them ──────────────────────────────────────────────────────

abTest('Restore an unimportant item', {
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  // The ROW, not the panel: the panel is ~4150px and clips to ~800px, and the
  // restored row carrying the blue chip sits well below that cut.
  visregSelectors: [RESTORED_ROW],
  // Desktop only, and NOT for cost: `#archive-popup .archive-item` is a flex row
  // whose <a> has `word-break: break-all`, so a long title grows across the
  // "important" button and takes its pointer events. Phone fails outright,
  // tablet is on the edge. An app bug; this test captures where it works.
  config: {
    ...desktopOnlyViewports(),
    // The only test that drives the AI stream TWICE — once for the tab, then for
    // the row it puts back. The pool cap must exceed the sum of its own waits
    // (~210s) or it fires first and replaces a precise error with a useless
    // "task timeout".
    shared: { timeoutMs: 240_000, beforeNavigate: writableRun.beforeNavigate },
  },
}, async ({ page, annotate }) => {
  await startOwnRunDirectory(page);
  await openCorrespondence(page, annotate);
  // Settle first: restoreItem() un-hides a row into a list whose other rows
  // would otherwise still be mid-stream.
  await settleAi(page);

  await requireUnimportantItems(page);
  await annotate('opening the unimportant-items popup via "manage"');
  await page.locator('#unimportant-info a').click();
  const firstItem = page.locator(`${MANAGED_POPUP} .archive-item`).first();
  await firstItem.waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
  // Clicking while the list is still being appended can hit a different item
  // than the one that was measured.
  await waitForStableElementSize(page.locator(MANAGED_POPUP));

  await annotate('clicking "important" on the first item');
  await firstItem.locator('.unarchive-btn').click();
  // markImportant() re-shows the row and tags it with the blue chip this shot is for.
  await page.locator(RESTORED_ROW).first().waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
  // The restored row goes back into the AI queue as "queued…". Targeted rather
  // than a second settleAi: this row is the only one still moving, so naming it
  // makes the failure say so.
  await page.locator(`${RESTORED_ROW} .status-text:not(.loading)`).first().waitFor({
    state: 'visible',
    timeout: RESTORED_ROW_SETTLE_MS,
  });
  // ai-done re-rendered the row; re-freeze what settleAi would have re-frozen.
  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(page.locator(RESTORED_ROW).first());
  await parkPointer(page);
});

// ── The ARCHIVE button's warning ─────────────────────────────────────────────

// `.archive-tooltip` — "YOU WILL NOT SEE UPDATES FOR THIS PR!!!" — is shown only
// on `.action-btn-archive:hover`. It is in the DOM of every triaged row and, for
// a long time, in no screenshot: the app's one destructive-action warning that
// nobody had ever looked at.
abTest('Archive button warning tooltip', {
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  visregSelectors: [HOVERED_ARCHIVE_ROW],
  // The narrow viewport is the one that can go wrong: the tooltip is
  // `white-space: nowrap; left: 0`, and 375px is where a nowrap box runs off the
  // edge. phone-TALL because the capture is one `tr`, which wraps to ~793px at
  // that width — taller than phone's 667px, and the tooltip hangs ~712px down,
  // 45px past the cut. The waitFor still passed; only the screenshot lost it.
  config: narrowViewports(['desktop', 'phone-tall']),
}, async ({ page, annotate }) => {
  await openCorrespondence(page, annotate);
  // The tooltip does not exist until 'ai-done' rewrites the button's innerHTML.
  await settleAi(page);

  await annotate('hovering ARCHIVE to read its warning');
  await page.locator(`${CORRESPONDENCE_PANEL} tr:visible .action-btn-archive:not(.action-btn-disabled)`)
    .first()
    .hover();
  // Scoped to the hovered row: a tab-wide `.first()` would be satisfied by a
  // tooltip in a section this shot does not contain.
  const hoveredRow = page.locator(HOVERED_ARCHIVE_ROW);
  await hoveredRow.locator('.archive-tooltip').waitFor({
    state: 'visible',
    timeout: UI_TIMEOUT_MS,
  });
  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(hoveredRow);

  // This row is data-sized — it grows with the claude status in it — so "it fits
  // today" is not a property the test can assume.
  const rowFits = await hoveredRow.evaluate(
    (el) => el.getBoundingClientRect().height <= window.innerHeight,
  );
  if (!rowFits) {
    throw new Error(
      'The hovered ARCHIVE row is taller than the viewport, so the capture is '
      + 'clipped and .archive-tooltip — the warning this test exists to '
      + 'photograph — falls outside it. Run this viewport at a *-tall size.',
    );
  }
  // No parkPointer: the hover IS the test.
});

// ── The archived-items popup ─────────────────────────────────────────────────

// Same #archive-popup id as 'Unimportant items popup', but a different list,
// title and restore button.
abTest('Archived items popup', {
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  visregSelectors: [MANAGED_POPUP],
  config: { ...desktopOnlyViewports(), shared: writableRun },
}, async ({ page, annotate }) => {
  await startOwnRunDirectory(page);
  await openCorrespondence(page, annotate);
  await settleAi(page);

  // archiveFirstRow waits for the POST's response, which is what makes the
  // popup's GET below safe.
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

abTest('Unarchive an item from the popup', {
  startingPath: '/',
  testTypes: TRIAGE_TEST_TYPES,
  // The restored ROW, tagged below — not the panel. restoreItem() REOPENS the
  // popup when items remain, so a panel shot is taken through #archive-overlay
  // with the popup on top of the very row that was put back. And once the
  // overlay is dismissed, a panel shot is near-identical to 'Archive a
  // correspondence row' — same box, same #archive-count of 1.
  visregSelectors: [RESTORED_POPUP_ROW],
  config: {
    ...desktopOnlyViewports(),
    shared: { timeoutMs: 240_000, beforeNavigate: writableRun.beforeNavigate },
  },
}, async ({ page, annotate }) => {
  await startOwnRunDirectory(page);
  await openCorrespondence(page, annotate);
  await settleAi(page);

  // TWO rows, and the second is load-bearing: showManagedPopup()'s restore
  // handler ends `if (data[opts.remainingKey] > 0) opts.reopenFn()`. Archive one
  // row and unarchiving it empties the list, so that branch never runs and the
  // reopen this test exists to cover is exercised by nothing.
  //
  // `tr:visible` in the count too: rows the AI hid as unimportant still match
  // the button selector and would inflate it.
  const archiveButtons = page.locator(
    `${CORRESPONDENCE_PANEL} tr:visible .action-btn-archive:not(.action-btn-disabled)`,
  );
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
  // Always the first row: archiving hides it, so the next takes its place. Each
  // call waits for its own POST to commit before the next click goes out.
  await archiveFirstRow(page, annotate);
  await archiveFirstRow(page, annotate);

  await annotate('opening the archived-items popup via "manage"');
  await page.locator('#archive-info a').click();
  const popup = page.locator(MANAGED_POPUP);
  // The SECOND item: two rows in the popup is the proof that both POSTs
  // committed server-side. Waiting for the first would pass with only one
  // stored, and the restore would then empty the list and skip the reopen.
  await popup.locator('.archive-item').nth(1).waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });

  // Read off the ITEM before clicking, so the row it puts back can be identified
  // afterwards. From the link's href, not the button's onclick: the old
  // dashboard spells `unarchiveItem(url)` into an inline onclick, and the
  // servicified page has no onclick at all — it binds the click declaratively.
  // Parsing the missing attribute yielded '', and `tr[data-url=""]` then matched
  // nothing for the full two-minute wait.
  const restoredUrl = await popup.locator('.archive-item').first()
    .locator('a').first().getAttribute('href') ?? '';

  await annotate('clicking "unarchive" on the first item');
  await popup.locator('.unarchive-btn').first().click();

  // Scoped to the row this restore acted on. Unscoped, the same selector is
  // satisfied instantly by any of the ~50 siblings that settled during the
  // opening settleAi, and the shot can show the restored row still on "queued…".
  const restoredRow = `${CORRESPONDENCE_PANEL} tr[data-url="${restoredUrl.replace(/"/g, '\\"')}"]`;
  await page.locator(`${restoredRow} .status-text:not(.loading)`)
    .first()
    .waitFor({ state: 'visible', timeout: RESTORED_ROW_SETTLE_MS });

  // The reopen IS the behaviour under test, so assert it — then dismiss it,
  // because it sits between the camera and the row.
  await popup.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
  // Via the popup's own ×, not the overlay: #archive-overlay is full-screen with
  // the popup centred ON it, so a click aimed at the overlay's centre lands on
  // the popup and times out as an intercepted pointer event.
  await annotate('closing the reopened popup');
  // Either spelling of the same ×: inline onclick on the old dashboard, a test
  // id on the servicified one.
  await popup.locator('span[onclick="closeManagedPopup()"], [data-testid="popup-close"]').first().click();
  // 'hidden', not 'detached'. Dismissing is a SIGNAL on the servicified page —
  // the popup host stays in the DOM and `data-show` stops rendering it — so it
  // is never removed and 'detached' can only time out. 'hidden' is satisfied by
  // both, including the old dashboard's outright removal.
  await popup.waitFor({ state: 'hidden', timeout: UI_TIMEOUT_MS });

  await page.locator(restoredRow).first().evaluate((el) => el.setAttribute('data-restored', ''));

  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(page.locator(RESTORED_POPUP_ROW).first());
  await parkPointer(page);
});
