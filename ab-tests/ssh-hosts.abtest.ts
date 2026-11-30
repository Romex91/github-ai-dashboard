import { abTest } from 'shaka-shared';
import type { TestType } from 'shaka-shared';
import { waitForStableElementSize } from 'shaka-shared';
import {
  FREEZE_CSS,
  RENDER_TIMEOUT_MS,
  UI_TIMEOUT_MS,
  allowSshWrites,
  applyGlobalBeforeNavigate,
  desktopOnlyViewports,
  settleAi,
  settleDashboard,
  startOwnRunDirectory,
  switchTab,
} from './shared';

// SSH hosts: the dialog that connects one, and the Checkouts tab once one is
// connected.
//
// NO REAL MACHINE IS INVOLVED. The containers have no ssh client; `ssh` there
// is twin-servers/fake-ssh/ssh, which knows the single host `fake-dev` and runs
// its commands in /home/fake-dev inside the container — two small clones built
// by twin-servers/fake-ssh/make-remote.sh. bin/check-invariants.mjs holds the
// image to that.
//
// Against a control that predates ssh hosts these fail by design: it has no
// "ssh hosts…" button to click.

const SSH_TEST_TYPES = ['visreg', 'accessibility'] satisfies TestType[];
const CHECKOUTS_PANEL = '#tab-checkouts';
const SSH_OPEN = '[data-testid="ssh-open"]';
const SSH_MODAL = '[data-testid="ssh-modal"]';
const REMOTE_ROW = 'tr[data-path^="ssh://fake-dev/"]';

const writableSsh = {
  beforeNavigate: async (ctx) => {
    await applyGlobalBeforeNavigate(ctx);
    await allowSshWrites(ctx);
  },
};

abTest('SSH hosts dialog', {
  startingPath: '/',
  testTypes: SSH_TEST_TYPES,
  visregSelectors: [SSH_MODAL],
  config: desktopOnlyViewports(),
}, async ({ page, annotate }) => {
  await settleDashboard(page);
  await switchTab(page, annotate, 'checkouts');

  await annotate('opening the ssh hosts dialog');
  await page.locator(SSH_OPEN).click();
  await page.locator(SSH_MODAL).waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
  // The host the image's ~/.ssh/config lists, offered and not yet connected.
  await page.locator(`${SSH_MODAL} [data-testid="ssh-row"]`, { hasText: 'fake-dev' })
    .locator('[data-testid="ssh-connect"]').waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
  await waitForStableElementSize(page.locator(SSH_MODAL));
  await page.mouse.move(0, 0);
});

abTest('Checkouts tab with an ssh host connected', {
  startingPath: '/',
  testTypes: SSH_TEST_TYPES,
  visregSelectors: [CHECKOUTS_PANEL],
  config: { ...desktopOnlyViewports(), shared: writableSsh },
}, async ({ page, annotate }) => {
  // REQUIRED, and before settleDashboard — it re-navigates. allowSshWrites
  // refuses a write without the id, and the id is what keeps this connection
  // out of every other test's Checkouts tab.
  await startOwnRunDirectory(page);
  await settleDashboard(page);
  await switchTab(page, annotate, 'checkouts');

  await annotate('connecting the fake ssh host');
  await page.locator(SSH_OPEN).click();
  await page.locator(`${SSH_MODAL} [data-testid="ssh-row"]`, { hasText: 'fake-dev' })
    .locator('[data-testid="ssh-connect"]').click();

  // The whole round trip in one wait: POST → the walk over "ssh" → ssh-hosts.json
  // in this run's directory → reload → a page that lists the host's clones. Only
  // the server can produce these rows, so a connect that failed fails here.
  await page.locator(REMOTE_ROW).first().waitFor({ state: 'attached', timeout: RENDER_TIMEOUT_MS });

  // The reload replaced the document, so everything settleDashboard pinned is gone.
  await settleDashboard(page);
  await switchTab(page, annotate, 'checkouts');
  await settleAi(page);

  // Exactly the two clones make-remote.sh builds that the walk may list: not
  // the one nested inside a clone, not the one under a dot-directory.
  const remoteRows = await page.locator(REMOTE_ROW).count();
  if (remoteRows !== 2) throw new Error(`expected the fake host's 2 clones on the Checkouts tab, found ${remoteRows}`);

  await page.addStyleTag({ content: FREEZE_CSS });
  await waitForStableElementSize(page.locator(CHECKOUTS_PANEL));
  await page.mouse.move(0, 0);
});
