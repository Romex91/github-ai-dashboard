import { abTest } from 'shaka-shared';
import type { BeforeNavigateContext } from 'shaka-shared';
import { waitForStableElementSize } from 'shaka-shared';
import {
  FREEZE_CSS,
  FREEZE_CSS_SHOWING_SCAN_INDICATOR,
  SCAN_TIMEOUT_MS,
  UI_TIMEOUT_MS,
  applyGlobalBeforeNavigate,
  holdRepoScanOpen,
  desktopOnlyViewports,
  perfTestSuite,
  settleAi,
  settleDashboard,
  switchTab,
  requireScenario,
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

// The first PR row the background scan actually DECORATED, resolved at capture
// time. 'Background scan decorates a PR row' asserts that SOME row in the tab
// carries a .clone-badge — deliberately, because which PRs are open and which
// clones match is live data — but it used to capture CAPTURED_PR_ROW, the first
// row decorated or not. A badge on row 3 therefore satisfied the assertion while
// the screenshot showed row 0 with nothing on it: a pass whose evidence is
// blank. Pointing the capture at the same condition the assertion tests keeps
// the two from drifting apart.
const DECORATED_PR_ROW = '#tab-prs tbody tr:has(.clone-badge)';

// The header bar: title, header links and the background-scan light. Same box
// app-update.abtest.ts captures, in a different state — that file shows the
// update / push buttons, this one shows the scan indicator.
const DASHBOARD_HEADER = '.sticky-header';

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
        await holdRepoScanOpen(ctx);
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

// ── Every clone state the dialog can render ──────────────────────────────────

// renderCloneRow() (repo-picker.js:172) has four mutually exclusive endings:
//   diverged            "Local and remote branches are diverged"
//   dirty-blocked       "dirty — commit or stash first" + the changed-file list
//   needs-checkout      the "Checkout branch" / "Pull latest" button
//   ready               the green `ready` chip
//
// Plus one thing that is NOT an ending: the diverge CHIP each row carries above
// its action line, from renderCloneChips -> DIVERGE_LABELS (dashboard-html.js:25).
// "ahead of remote" is the only label there that no fixture used to produce, and
// it never will via the endings above — 'ahead' matches none of the three
// conditions, so such a clone falls through to the same green `ready` ending.
// The chip is the only place it is visible, which is why it is asserted here
// separately from the endings rather than as a fifth one.
//
// The staged checkouts once produced ONLY the third. This test asserts the rest
// exist and FAILS while they do not — deliberately.
//
// It is not stubbed, and must not be. A synthetic scan response would render all
// four rows and produce a green screenshot of data that never came from a repo:
// the shot would assert nothing about the app's behaviour against real git state,
// and the staging gap it is meant to expose would stay invisible. A failing test
// naming the missing states is worth more than a passing one showing fixtures.
//
// TO MAKE IT PASS: twin-servers/stage-checkouts.mjs must stage, for a repo that
// appears in the Pull Requests tab, one clone on the PR branch and clean, one
// dirty, one diverged from its remote, and one a commit AHEAD of it. The mount is
// read-only by design, so only staging can arrange this — no test can.
// The repo twin-servers/stage-checkouts.mjs teleports into those states. Kept
// in sync with TELEPORT_REPO there, which defaults to this project's own name.
const TELEPORTED_REPO = 'github-status';

abTest('Repo picker every clone state', {
  startingPath: '/',
  testTypes: perfTestSuite('all', ['visreg', 'accessibility']),
  visregSelectors: [REPO_PICKER_DIALOG],
  config: desktopOnlyViewports(),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'prs');

  // Open the picker on the PR for the TELEPORTED repo, not on whichever PR
  // happens to be first. buildCloneIndex matches clones to a PR by repo, so a
  // dialog opened on any other row lists that repo's clones and never sees these
  // fixtures — which is exactly why this test failed after the states existed.
  const row = page.locator(`#tab-prs tr:has(.repo-col:text-is("${TELEPORTED_REPO}"))`).first();
  if (await row.count() === 0) {
    requireScenario({
      missing: [`an open PR for ${TELEPORTED_REPO} in the Pull Requests tab`],
      because:
        'the clone fixtures are staged for that repo, and buildCloneIndex matches '
        + 'clones to a PR by repo — a dialog opened on any other PR cannot show them',
      setup:
        `open (or reopen) a PR on ${TELEPORTED_REPO}, then re-run twin-servers/`
        + 'stage-checkouts.mjs so the fixtures are rebuilt against its head commit.',
    });
  }

  await annotate('opening the repo picker from a PR row');
  await row.locator('.action-btn-accent').first().click();
  const dialog = page.locator(REPO_PICKER_DIALOG);
  await dialog.locator('.dlg-footer').waitFor({ state: 'visible', timeout: SCAN_TIMEOUT_MS });

  // Read what the real scan produced and name precisely which endings are
  // missing, so the failure says what to stage rather than just "not found".
  const text = (await dialog.innerText()) ?? '';
  const missing = [
    ['diverged', 'Local and remote branches are diverged'],
    ['dirty-blocked', 'commit or stash first'],
    ['ready', 'ready'],
    // The chip, not an ending — see the note above renderCloneRow's four endings.
    ['ahead of remote', 'ahead of remote'],
  ].filter(([, marker]) => !text.includes(marker)).map(([name]) => name);

  if (missing.length > 0) {
    requireScenario({
      missing: missing.map((name) => `a clone in the "${name}" state`),
      because:
        'the staged checkouts are mounted read-only and all sit in the same git '
        + 'state, so renderCloneRow() only ever reaches its "Checkout branch" ending',
      setup:
        'twin-servers/stage-checkouts.mjs — for a repo that appears in the Pull '
        + 'Requests tab, stage one clone on the PR branch and clean, one dirty, one '
        + 'diverged from its remote, and one a commit ahead of it. No test can '
        + 'arrange this itself.',
    });
  }

  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(dialog);
  await page.mouse.move(0, 0);
});

// ── A row decorated by the BACKGROUND scan ───────────────────────────────────

// drainScanQueue()'s success path (dashboard.js:361+) appends the clone-path
// badge, the diverge chips and the chat/IDE buttons to a PR row — but only for a
// row whose PR branch is checked out in a mounted clone that is neither behind
// nor diverged. The teleported `-ready` fixture is exactly that, and the scan
// confirms it: scanForClones returns MATCH=true for it.
//
// Assert that SOME row gets decorated, not that a NAMED repo's row does. Which
// rows qualify depends on live GitHub data — whose PRs are open today, and
// whether the server had fetched that row's `details` (and therefore its branch)
// when the scan ran. Pinning the assertion to one repo made this fail while the
// mechanism was working, which is a test defect, not a finding.
//
// Distinct from 'Repo picker checkout result', which reaches the same
// decorations through an explicit checkout in the dialog. Here nobody clicks
// anything — they arrive from the queue on their own.
abTest('Background scan decorates a PR row', {
  startingPath: '/',
  testTypes: perfTestSuite('all', ['visreg', 'accessibility']),
  visregSelectors: [DECORATED_PR_ROW],
  config: desktopOnlyViewports(),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'prs');
  // settleAi waits for #scan-status to clear, so the queue has drained by the
  // time it returns — no timing guess needed here.
  await settleAi(page);

  const badges = page.locator('#tab-prs .clone-badge');
  if (await badges.count() === 0) {
    // 'Pull requests tab' has captured 3 visible .clone-badge in the same run
    // while this counted 0, so report what THIS page actually holds rather than
    // asserting a cause. Everything below is read off the live DOM.
    const seen = await page.evaluate(() => ({
      anywhere: document.querySelectorAll('.clone-badge').length,
      inPrs: document.querySelectorAll('#tab-prs .clone-badge').length,
      activePanel: document.querySelector('.tab-panel.active')?.id ?? '(none)',
      prRows: document.querySelectorAll('#tab-prs tbody tr').length,
      // The INLINE style, for the same reason settleAi reads it: FREEZE_CSS
      // hides this element for the capture, so the COMPUTED display would read
      // 'none' whatever the scan queue is doing and this diagnostic would lie.
      scanStatus: document.getElementById('scan-status')?.style.display || '(shown)',
    }));
    requireScenario({
      missing: [
        'a PR whose branch is checked out in one of the mounted clones',
        `[observed: ${seen.anywhere} .clone-badge in the document, ${seen.inPrs} in #tab-prs, `
        + `active panel ${seen.activePanel}, ${seen.prRows} PR rows, scan-status display=${seen.scanStatus}]`,
      ],
      because:
        "drainScanQueue only decorates a row when scanForClones returns a clone "
        + 'that is onPRBranch and neither behind nor diverged — no staged clone '
        + 'matches any PR currently in the tab',
      setup:
        'run twin-servers/stage-checkouts.mjs, which teleports copies onto an open '
        + "PR's branch. If it reports no open PR, open one and re-stage.",
    });
  }

  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(page.locator(DECORATED_PR_ROW).first());
  await page.mouse.move(0, 0);
});

// ── The header's background-scan indicator ───────────────────────────────────

// #scan-status is the "⟳ scanning local repos…" light in the header. It is the
// one piece of UI FREEZE_CSS hides from every other shot (see shared.ts for the
// race that forces that), so without this test it would appear in no screenshot
// at all — covered code drawing nothing, the exact hole the coverage skill is
// about.
//
// Hold the scan open rather than racing it. drainScanQueue() flips the light on
// before it issues /api/repo-scan and off again in the fetch's .finally(), so a
// request that never comes back leaves the page in the state a user watches for
// the several seconds a real scan takes. Nothing is stubbed and no response is
// invented — same technique, and same reasoning, as 'Repo picker scanning state'
// above.
abTest('Background scan indicator', {
  startingPath: '/',
  testTypes: perfTestSuite('all', ['visreg', 'accessibility']),
  visregSelectors: [DASHBOARD_HEADER],
  config: {
    ...desktopOnlyViewports(),
    shared: {
      beforeNavigate: async (ctx: BeforeNavigateContext) => {
        await applyGlobalBeforeNavigate(ctx);
        await holdRepoScanOpen(ctx);
      },
    },
  },
}, async ({ page, annotate }) => {
  // The ONE caller that keeps the indicator paintable; every other test freezes
  // it out of the shot.
  await settleDashboard(page, FREEZE_CSS_SHOWING_SCAN_INDICATOR);
  await switchTab(page, annotate, 'prs');

  // The light comes on when the first row's 'pr-details' pushes a scan job, so
  // wait for the app's own inline style rather than guessing at the AI stream's
  // pace. Once lit it STAYS lit: the request it is waiting on never returns.
  await page.waitForFunction(
    () => document.getElementById('scan-status')?.style.display === '',
    null,
    { timeout: SCAN_TIMEOUT_MS },
  );
  await waitForStableElementSize(page.locator(DASHBOARD_HEADER));

  // The light must still be on at capture time, and it is worth asserting rather
  // than trusting: if the hold above ever stops matching, the scan completes, the
  // light goes dark, and the only symptom is a 219-pixel diff against whichever
  // side was slower — a stub failure wearing a flake's clothes. Say so instead.
  const stillScanning = await page.evaluate(
    () => document.getElementById('scan-status')?.style.display === '',
  );
  if (!stillScanning) {
    throw new Error(
      'the background-scan indicator went dark before capture: the /api/repo-scan '
      + 'hold did not hold, so this shot would race the real scan. Check that '
      + 'holdRepoScanOpen still matches the URL public/dashboard.js requests.',
    );
  }
});
