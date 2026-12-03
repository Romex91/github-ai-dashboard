import { abTest } from 'shaka-shared';
import type { BeforeNavigateContext } from 'shaka-shared';
import { waitForStableElementSize } from 'shaka-shared';
import {
  FREEZE_CSS,
  FREEZE_CSS_SHOWING_SCAN_INDICATOR,
  SCAN_TIMEOUT_MS,
  UI_TIMEOUT_MS,
  allowDryRunRepoSync,
  applyGlobalBeforeNavigate,
  holdRepoScanOpen,
  narrowViewports,
  desktopOnlyViewports,
  perfTestSuite,
  settleAi,
  settleDashboard,
  switchTab,
  requireScenario,
} from './shared';

// The repo-picker modal. Opening it runs a READ-ONLY /api/repo-scan, so it is
// safe to snapshot; its inner Checkout / Pull / Clone buttons are never clicked.
//
// `.dlg-modal` is the complete dialog — title, clone list and footer — so the
// capture is the whole component, not a crop.
const REPO_PICKER_DIALOG = '.dlg-modal';

// The row 'Repo picker checkout result' acts on, tagged by that test once it has
// chosen one: visregSelectors is static at import, so it cannot name the row up
// front. The attribute carries no styling.
const CHECKOUT_TARGET_ROW = '#tab-prs tbody tr[data-checkout-target]';

// A row the background scan did NOT decorate. After settleAi the scan queue has
// drained, so this set is stable: any badge appearing on one of these rows
// afterwards can only have come from an explicit checkout.
const UNDECORATED_PR_ROW = '#tab-prs tbody tr:not(:has(.clone-badge))';

// The capture points at the same condition the assertion tests. It used to be
// the tab's FIRST row: a badge on row 3 satisfied the assertion while the shot
// showed row 0 with nothing on it — a pass whose evidence is blank.
const DECORATED_PR_ROW = '#tab-prs tbody tr:has(.clone-badge)';

/** Same box app-update.abtest.ts captures, in a different state. */
const DASHBOARD_HEADER = '.sticky-header';

// Every test that opens the picker calls settleAi FIRST. /api/repo-scan answers
// with `aiStatus` and `branch: pr.details?.headRefName`, both a function of how
// far THIS container's stream has got — open the dialog early and the scan
// matches clones against a branch the server does not know yet, rendering a thin
// dialog with no "New clone…" button, differently on the two sides.

abTest('Repo picker dialog', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  visregSelectors: [REPO_PICKER_DIALOG],
  // A fixed-width centred modal renders identically at every viewport, and the
  // scan behind it is heavy. Narrowing visreg narrows the measured categories
  // with it, so none measures a viewport no screenshot covers.
  config: desktopOnlyViewports(),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'prs');
  await settleAi(page);

  await annotate('opening the repo picker from a PR row');
  await page.locator('#tab-prs .action-btn-accent').first().click();

  const dialog = page.locator(REPO_PICKER_DIALOG);
  // A CLONE ROW, not the footer. The footer is part of the dialog's shell, and
  // the servicified side renders that shell immediately and patches the scan
  // result in afterwards — so waiting on the footer returns while the dialog
  // still reads "Scanning local repositories…", and photographs the spinner
  // against control's finished list. A clone row only exists once the scan has
  // landed, which is the state both architectures agree on.
  await page.locator(`${REPO_PICKER_DIALOG} .dlg-clone-row`).first().waitFor({
    state: 'visible',
    timeout: SCAN_TIMEOUT_MS,
  });
  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(dialog);
});

// ── The "New clone…" destination-path field ──────────────────────────────────

// Pure client-side rendering: the button swaps itself for an input pre-filled
// with the server's suggested path. Nothing is fetched until "Clone", which no
// test presses. The input is focused and text-selected, hence FREEZE_CSS's
// caret-color rule.
abTest('Repo picker new clone field', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  visregSelectors: [REPO_PICKER_DIALOG],
  config: desktopOnlyViewports(),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'prs');
  await settleAi(page);

  await annotate('opening the repo picker from a PR row');
  await page.locator('#tab-prs .action-btn-accent').first().click();
  const dialog = page.locator(REPO_PICKER_DIALOG);
  // A clone row, not the footer — see 'Repo picker dialog' above.
  await page.locator(`${REPO_PICKER_DIALOG} .dlg-clone-row`).first().waitFor({
    state: 'visible',
    timeout: SCAN_TIMEOUT_MS,
  });

  await annotate('clicking "New clone…"');
  await page.locator('#dlg-new-clone-btn').click();
  await page.locator('#dlg-clone-path').waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
  await page.addStyleTag({ content: FREEZE_CSS });
  // Revealing the input grows the modal.
  await waitForStableElementSize(dialog);
});

// ── After a successful checkout ──────────────────────────────────────────────

// No working tree is touched on either side — see allowDryRunRepoSync, which
// answers the body-based write `{}` (the pre-Datastar client then draws the
// decorated row itself) and lets the query-string write through with
// `disable_git_checkout_mutations_for_tests=1` (the server skips git and renders the same success). Both end on
// the row rewritten with the clone path, a green "clean" chip and the tmux /
// VS Code button, which is what this shot is of.
abTest('Repo picker checkout result', {
  startingPath: '/',
  testTypes: perfTestSuite('all'),
  // An UNDECORATED row, tagged below. It used to capture the tab's first row and
  // wait for `.inline-action`, both of which the background scan had already
  // produced — and updateInlineActions is a NO-OP on a row that already has a
  // badge and chips. So the wait was satisfied by the scan, the test passed
  // whether or not the checkout did anything, and its screenshot came out
  // byte-identical to 'Background scan decorates a PR row'.
  visregSelectors: [CHECKOUT_TARGET_ROW],
  config: {
    ...desktopOnlyViewports(),
    shared: {
      beforeNavigate: async (ctx: BeforeNavigateContext) => {
        await applyGlobalBeforeNavigate(ctx);
        await allowDryRunRepoSync(ctx);
      },
    },
  },
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'prs');
  // settleAi also waits for #scan-status to clear, so the scan has finished
  // deciding which rows it decorates before the next line reads them.
  await settleAi(page);

  // Tag it, because after the checkout decorates it, it no longer matches
  // UNDECORATED_PR_ROW.
  const capturedRow = page.locator(UNDECORATED_PR_ROW).first();
  await capturedRow.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
  await capturedRow.evaluate((el) => el.setAttribute('data-checkout-target', ''));
  const checkoutButton = capturedRow.locator('.action-btn-accent');
  // From the row's own `id="title-N"`, not from the button's onclick. The old
  // dashboard spells showRepoSelectionDialog(N) into an inline onclick; the
  // servicified page binds the click declaratively and has no onclick to read,
  // so that parse returned '' and every `#inline-actions-` wait below was aimed
  // at an element id that cannot exist.
  const rowIndex = await capturedRow.evaluate(
    (el) => el.querySelector('[id^="title-"]')?.id.replace(/\D+/g, '') ?? '',
  );

  await annotate('opening the repo picker from a PR row');
  await checkoutButton.click();
  // A clone row, not the footer — see 'Repo picker dialog' above.
  await page.locator(`${REPO_PICKER_DIALOG} .dlg-clone-row`).first().waitFor({
    state: 'visible',
    timeout: SCAN_TIMEOUT_MS,
  });

  await annotate('clicking the checkout button for a clone');
  await page.locator(`${REPO_PICKER_DIALOG} [data-sync]`).first().click();
  // The CLONE BADGE, not `.inline-action`: the queue drained before we chose the
  // row, so this badge can only have been drawn by the checkout.
  //
  // SCAN_TIMEOUT_MS, not UI_TIMEOUT_MS: on the servicified side the badge is
  // the answer to /api/repo-sync, which re-walks every clone before it replies
  // — about 8s on an idle machine, so 10s timed out whenever the suite's other
  // workers were busy.
  await page.locator(`${CHECKOUT_TARGET_ROW} .clone-badge`).first().waitFor({
    state: 'visible',
    timeout: SCAN_TIMEOUT_MS,
  });
  await page.locator(`#inline-actions-${rowIndex} .inline-action`).first().waitFor({
    state: 'visible',
    timeout: UI_TIMEOUT_MS,
  });
  await page.addStyleTag({ content: FREEZE_CSS });
  // By the tag, not `capturedRow` — that locator stopped matching the moment the
  // checkout drew the badge.
  await waitForStableElementSize(page.locator(CHECKOUT_TARGET_ROW).first());
  await page.mouse.move(0, 0);
});

// ── While the scan is still running ──────────────────────────────────────────

// `.dlg-spinner` appeared in no visibility map the suite ever wrote: the scan
// takes about six seconds and every other test waits it out.
//
// So hold the scan open. The route never settles, leaving the dialog in a state
// the app genuinely passes through. Nothing is stubbed — no fake response is
// invented, the request simply never comes back. That also freezes
// drainScanQueue, so the rows behind the overlay hold still too.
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
  // The spinner is a 0.6s infinite rotation; FREEZE_CSS pins it at 0deg.
  await page.addStyleTag({ content: FREEZE_CSS });
});

// ── Every clone state the dialog can render ──────────────────────────────────

// renderCloneRow() has four mutually exclusive endings — diverged,
// dirty-blocked, needs-checkout, ready — plus one thing that is NOT an ending:
// the "ahead of remote" diverge CHIP. An 'ahead' clone matches none of the three
// conditions and falls through to the same green `ready` ending, so the chip is
// the only place it is visible.
//
// Not stubbed, and must not be: a synthetic scan response would render all four
// rows and produce a green screenshot of data that never came from a repo, and
// the staging gap it exists to expose would stay invisible.
//
// Kept in sync with TELEPORT_REPO in twin-servers/stage-checkouts.mjs.
const TELEPORTED_REPO = 'github-ai-dashboard';

abTest('Repo picker every clone state', {
  startingPath: '/',
  testTypes: perfTestSuite('all', ['visreg', 'accessibility']),
  visregSelectors: [REPO_PICKER_DIALOG],
  // desktop-TALL: this is the one picker test whose dialog lists every state at
  // once, and `.dlg-modal` is max-height:80vh — 640px at desktop, which six
  // clone rows already approach. Once it scrolls, a capture clipped to the
  // visible box silently drops the endings this test enumerates.
  config: narrowViewports(['desktop-tall']),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'prs');
  await settleAi(page);

  // The PR for the TELEPORTED repo, not whichever is first: buildCloneIndex
  // matches clones to a PR by repo, so any other row lists that repo's clones
  // and never sees these fixtures.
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
  // A clone row, not the footer — see 'Repo picker dialog' above.
  await dialog.locator('.dlg-clone-row').first().waitFor({ state: 'visible', timeout: SCAN_TIMEOUT_MS });

  const text = (await dialog.innerText()) ?? '';
  // `ready` is asserted on the CHIP, never as a substring: the fixture directory
  // is named `<src>-ready` and repo-picker.js renders that path into
  // `.dlg-clone-path`, so `text.includes('ready')` is satisfied by
  // `~/checkouts/github-ai-dashboard-ready` whether or not renderCloneRow ever reaches
  // `makeChip('ready', 'green')`. The other three markers are phrases that
  // appear nowhere but their own ending.
  const chipTexts = (await dialog.locator('.dlg-actions .chip').allTextContents())
    .map((chip) => chip.trim());
  const checks: Array<[string, boolean]> = [
    ['diverged', text.includes('Local and remote branches are diverged')],
    ['dirty-blocked', text.includes('commit or stash first')],
    ['ready', chipTexts.includes('ready')],
    ['ahead of remote', text.includes('ahead of remote')],
  ];
  const missing = checks.filter(([, present]) => !present).map(([name]) => name);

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

  // A scrolling dialog loses its lower rows from the shot while every assertion
  // above still passes, because innerText() reads scrolled-out text too.
  const dialogFits = await dialog.evaluate(
    (el) => el.scrollHeight <= el.clientHeight,
  );
  if (!dialogFits) {
    throw new Error(
      'The repo-picker dialog is scrolling, so the capture is clipped to its '
      + 'visible box and the clone states below the fold are not in the '
      + 'screenshot — even though innerText() can still see them. Run at a '
      + 'taller viewport, or raise .dlg-modal max-height.',
    );
  }
  await page.mouse.move(0, 0);
});

// ── A row decorated by the BACKGROUND scan ───────────────────────────────────

// drainScanQueue()'s success path appends the badge, chips and buttons to a PR
// row — but only where the PR branch is checked out in a mounted clone that is
// neither behind nor diverged.
//
// Asserts SOME row is decorated, not that a NAMED repo's is: which rows qualify
// depends on live GitHub data. Pinning it to one repo made this fail while the
// mechanism worked.
//
// Distinct from 'Repo picker checkout result', which reaches the same
// decorations through an explicit checkout. Here nobody clicks anything.
abTest('Background scan decorates a PR row', {
  startingPath: '/',
  testTypes: perfTestSuite('all', ['visreg', 'accessibility']),
  visregSelectors: [DECORATED_PR_ROW],
  config: desktopOnlyViewports(),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'prs');
  // settleAi waits for #scan-status to clear, so the queue has drained.
  await settleAi(page);

  const badges = page.locator('#tab-prs .clone-badge');
  if (await badges.count() === 0) {
    // Report what THIS page holds rather than asserting a cause — 'Pull requests
    // tab' has counted 3 badges in the same run where this counted 0.
    const seen = await page.evaluate(() => ({
      anywhere: document.querySelectorAll('.clone-badge').length,
      inPrs: document.querySelectorAll('#tab-prs .clone-badge').length,
      activePanel: document.querySelector('.tab-panel.active')?.id ?? '(none)',
      prRows: document.querySelectorAll('#tab-prs tbody tr').length,
      // The INLINE style: FREEZE_CSS hides this element, so the computed value
      // would read 'none' whatever the queue is doing and this would lie.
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

// #scan-status is the one piece of UI FREEZE_CSS hides from every other shot, so
// without this test it would appear in no screenshot at all.
//
// drainScanQueue() flips the light on before it issues /api/repo-scan and off in
// the fetch's .finally(), so a request that never comes back leaves the page in
// the state a user watches for the several seconds a real scan takes.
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
  // The ONE caller that keeps the indicator paintable.
  await settleDashboard(page, FREEZE_CSS_SHOWING_SCAN_INDICATOR);
  await switchTab(page, annotate, 'prs');

  // Wait on the app's own inline style rather than guessing at the stream's
  // pace. Once lit it STAYS lit: the request it waits on never returns.
  await page.waitForFunction(
    () => document.getElementById('scan-status')?.style.display === '',
    null,
    { timeout: SCAN_TIMEOUT_MS },
  );
  await waitForStableElementSize(page.locator(DASHBOARD_HEADER));

  // If the hold ever stops matching, the scan completes, the light goes dark,
  // and the only symptom is a small diff against whichever side was slower — a
  // stub failure wearing a flake's clothes.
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
