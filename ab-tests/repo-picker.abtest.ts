import { abTest } from 'shaka-shared';
import type { BeforeNavigateContext } from 'shaka-shared';
import { waitForStableElementSize } from 'shaka-shared';
import {
  FREEZE_CSS,
  SCAN_TIMEOUT_MS,
  UI_TIMEOUT_MS,
  applyGlobalBeforeNavigate,
  desktopOnlyViewports,
  perfTestSuite,
  settleAi,
  settleDashboard,
  switchTab,
} from './shared';

// The repo-picker modal. Opening it runs a READ-ONLY /api/repo-scan, so it is
// safe to snapshot; its inner Checkout / Pull / Clone buttons are never clicked
// (they mutate a local working tree).
//
// `.dlg-modal` is the complete dialog — title, clone list and footer — so the
// capture is the whole component, not a crop of it. The page behind it is the
// same one "Pull requests tab" already captures, and it is still mid-AI-stream
// here, so it stays out of the shot.
const REPO_PICKER_DIALOG = '.dlg-modal';

// One PR row — the first in the tab. Everything updateInlineActions() draws
// (clone-path badge, "clean" chip, chat / IDE buttons) lands inside this box,
// and a row-sized capture is immune to the background /api/repo-scan calls
// that keep decorating OTHER rows while the test runs.
const CAPTURED_PR_ROW = '#tab-prs tbody tr';

abTest('Repo picker dialog', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  visregSelectors: [REPO_PICKER_DIALOG],
  // The dialog is a fixed-width, centred modal — it renders identically at every
  // viewport, and the scan behind it is heavy. Narrowing visreg to desktop means
  // narrowing the measured categories with it, so no category measures a
  // viewport no screenshot covers.
  config: desktopOnlyViewports(),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  // The action button lives inside #tab-prs, so the PRs tab has to be the
  // active one for it to be visible and clickable.
  await switchTab(page, annotate, 'prs');

  await annotate('opening the repo picker from a PR row');
  await page.locator('#tab-prs .action-btn-accent').first().click();

  const dialog = page.locator(REPO_PICKER_DIALOG);
  // The dialog opens on a spinner and swaps in the clone list when the scan
  // returns; the footer is the last thing it renders. Wait for the footer AND
  // for the modal to stop resizing, or the capture lands mid-swap.
  await page.locator(`${REPO_PICKER_DIALOG} .dlg-footer`).waitFor({
    state: 'visible',
    timeout: SCAN_TIMEOUT_MS,
  });
  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(dialog);
});

// ── The "New clone…" destination-path field ──────────────────────────────────

// Clicking "New clone…" is pure client-side rendering: the button swaps itself
// for an input pre-filled with the server's suggested path. Nothing is fetched
// until "Clone" is pressed, which no test does — that would git-clone into a
// real directory. The input is focused and text-selected, hence the
// caret-color rule in FREEZE_CSS.
abTest('Repo picker new clone field', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  visregSelectors: [REPO_PICKER_DIALOG],
  config: desktopOnlyViewports(),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'prs');

  await annotate('opening the repo picker from a PR row');
  await page.locator('#tab-prs .action-btn-accent').first().click();
  const dialog = page.locator(REPO_PICKER_DIALOG);
  await page.locator(`${REPO_PICKER_DIALOG} .dlg-footer`).waitFor({
    state: 'visible',
    timeout: SCAN_TIMEOUT_MS,
  });

  await annotate('clicking "New clone…"');
  await page.locator('#dlg-new-clone-btn').click();
  await page.locator('#dlg-clone-path').waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
  await page.addStyleTag({ content: FREEZE_CSS });
  // Revealing the input grows the modal; capture only once it has stopped.
  await waitForStableElementSize(dialog);
});

// ── After a successful checkout ──────────────────────────────────────────────

// The dialog's primary button ("Checkout branch" / "Pull latest") POSTs to
// /api/repo-sync, which applyGlobalBeforeNavigate fulfills with `{}` inside the
// browser — no working tree is touched. The response only decides which of two
// paths the dialog takes, and `{}` is the success path: repo-picker.js closes
// the dialog and calls updateInlineActions(), which rewrites the PR row with
// the clone path, a green "clean" chip and the chat / IDE buttons. That row is
// the subject; it is what a user sees the moment a checkout succeeds, and no
// other test has ever rendered it.
//
// The capture is the ROW, not the tab: background /api/repo-scan calls keep
// draining while this test runs and can decorate OTHER rows at times the two
// sides do not agree on. This row is immune once updateInlineActions() has set
// _clonePaths[index] — drainScanQueue() skips a row that already has one.
abTest('Repo picker checkout result', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  visregSelectors: [CAPTURED_PR_ROW],
  config: desktopOnlyViewports(),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'prs');
  // The row has to hold its real claude status before we add anything to it.
  await settleAi(page);

  // visreg screenshots `page.$(selector)` — the FIRST match — so the captured
  // row is this one. Take the checkout button from INSIDE it rather than the
  // first one on the tab: if the two ever disagree (an empty "My Open PRs"
  // section would do it) the test must fail, not quietly capture a row it did
  // not act on.
  const capturedRow = page.locator(CAPTURED_PR_ROW).first();
  const checkoutButton = capturedRow.locator('.action-btn-accent');
  // showRepoSelectionDialog(N) is spelled out in the button's onclick; N is the
  // row's global index, which every id on the row is suffixed with.
  const rowIndex = await checkoutButton.evaluate(
    (el) => (el.getAttribute('onclick') ?? '').replace(/\D+/g, ''),
  );

  await annotate('opening the repo picker from a PR row');
  await checkoutButton.click();
  await page.locator(`${REPO_PICKER_DIALOG} .dlg-footer`).waitFor({
    state: 'visible',
    timeout: SCAN_TIMEOUT_MS,
  });

  await annotate('clicking the checkout button for a clone');
  await page.locator(`${REPO_PICKER_DIALOG} [data-sync]`).first().click();
  // Success closes the dialog. The chat button is what updateInlineActions
  // leaves behind, so wait for it rather than for the dialog to vanish.
  await page.locator(`#inline-actions-${rowIndex} .inline-action`).first().waitFor({
    state: 'visible',
    // The POST that precedes this is stubbed in the browser, so this is a
    // client-side re-render with nothing to wait on but the DOM.
    timeout: UI_TIMEOUT_MS,
  });
  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(capturedRow);
  // The click leaves the cursor over the row; .archive-tooltip / .checkout-cmd
  // hover styles must not fire in one side's shot only.
  await page.mouse.move(0, 0);
});

// ── While the scan is still running ──────────────────────────────────────────

// The dialog opens on a spinner and a "Scanning local repositories…" title, and
// swaps in the clone list when /api/repo-scan returns. `.dlg-spinner` appears in
// no visibility map the suite has ever written: the scan takes about six
// seconds, and every other test waits it out before capturing.
//
// So hold the scan open. The route handler never settles the request, which
// leaves the dialog in the state a user looks at for those six seconds — a
// state the app genuinely passes through, not a fabricated one. Nothing is
// stubbed: no fake response is invented, the request simply never comes back.
// Blocking the endpoint also freezes drainScanQueue's background scans, so the
// rows behind the overlay hold still too.
abTest('Repo picker scanning state', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  visregSelectors: [REPO_PICKER_DIALOG],
  config: {
    ...desktopOnlyViewports(),
    shared: {
      beforeNavigate: async (ctx: BeforeNavigateContext) => {
        await applyGlobalBeforeNavigate(ctx);
        await ctx.context.route('**/api/repo-scan', () => {
          // Deliberately never continue/fulfill/abort. Aborting would reject the
          // fetch, and an unhandled rejection is a console error, which
          // browserConsole.failOn turns into a failure.
        });
      },
    },
  },
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'prs');

  await annotate('opening the repo picker from a PR row');
  await page.locator('#tab-prs .action-btn-accent').first().click();
  await page.locator(`${REPO_PICKER_DIALOG} .dlg-spinner`).waitFor({
    state: 'visible',
    timeout: UI_TIMEOUT_MS,
  });
  // The spinner is a 0.6s infinite rotation; FREEZE_CSS pins it at 0deg so the
  // two sides do not capture it at different angles.
  await page.addStyleTag({ content: FREEZE_CSS });
});
