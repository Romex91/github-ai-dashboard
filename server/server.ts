// The controller. It parses a request, asks the service (server/data/) and
// hands plain data to a renderer (server/render/) — and that is all: no
// decision, no command and no file under data/ is made here.
// bin/check-invariants.mjs holds it to that.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { runWithCmdLog } from './lib/helpers.ts';
import { githubService } from './data/github-service.ts';
import { Triage } from './data/triage.ts';
import { SshHosts, configuredHosts } from './data/ssh-hosts.ts';
import { SettingsSync } from './data/settings-sync.ts';
import { EventSettings } from './data/event-settings.ts';
import { TrayWindow } from './data/tray-window.ts';
import { TodoOrder } from './data/todo-order.ts';
import { IgnoredCheckouts } from './data/ignored-checkouts.ts';
import { HiddenCheckouts } from './data/hidden-checkouts.ts';
import { PluginPeriods } from './data/plugin-periods.ts';
import { aiJob } from './data/models.ts';
import { limits } from './data/limits.ts';
import { ColumnWidths } from './data/column-widths.ts';
import { prompts, promptId } from './data/prompts.ts';
import { promptDoc } from './data/prompt-docs.ts';
import { buildDashboardHtml, patchCheckouts } from './render/dashboard-html.ts';
import { pluginPanel, type PluginTabView } from './render/plugin-tab-view.ts';
import { buildTvHtml, tvLive, type TvView } from './render/tv-html.ts';
import { lanAddresses, lanName } from './data/lan-address.ts';
import type { DashItem, ModelPick, Scan, SkillAction, UpdateInfo } from '../shared/types.ts';
import { COVERAGE, instrumentJs, assertNoInlineScripts, isVendored, stripTypes } from './lib/coverage.ts';
import { columnWidthStyle, inlineActionsCell, cloneDecorations, hasDetailCells, pageQuery, ctxFor, terminalActivitySignals, type RowCtx } from './render/row-render.ts';
import { buildTerminalsPageHtml } from './render/terminals-page-html.ts';
import { tabTitleOffer, terminalConnecting, terminalDialog, terminalDialogClosed, terminalFrame, terminalRetry, terminalRow, type TerminalDialog } from './render/terminal-view.ts';
import * as tmux from './data/tmux.ts';
import * as artifacts from './data/artifacts.ts';
import { artifactFrame, artifactMime, artifactsCell, FRAME_DIR, frameKind, framedHtml, framePage } from './render/artifact-view.ts';
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/node';
import { sseOnError, patchVerdict, patchStatus, patchFailure, patchSyscall, patchError, signals, type Patcher } from './render/stream-patch.ts';
import { patchCorrespondence, patchPopup, type CorrespondenceView } from './render/correspondence-view.ts';
import { repoPicker } from './render/repo-picker-view.ts';
import { notificationsJson } from './render/notification-view.ts';
import { buildTrayHtml, todoOrderSetting, trayLive, type TrayView } from './render/tray-html.ts';
import { promptDialog, promptMeta } from './render/prompt-view.ts';
import { badDialog, badPending } from './render/bad-output-view.ts';
import { branchDialog, deleteDialog } from './render/checkout-actions-view.ts';
import { skillBar, skillDialogBody, skillDecisions, skillDone } from './render/skills-view.ts';

// '..' not '.': this file lives in server/, and PROJECT_DIR must stay the
// repo root — DATA_DIR and the /public static route are both resolved from it.
const PROJECT_DIR = new URL('..', import.meta.url).pathname;
const PORT = process.env.PORT || 7777;
const DATA_DIR = join(PROJECT_DIR, 'data');
const TWIN_SERVERS = process.env.TWIN_SERVERS === 'true';
/** Where artifacts are served — see the second listener at the end of this file. */
const ARTIFACTS_PORT = Number(PORT) + 1;
/** This run of the server. A tray page rendered by an earlier one reloads itself. */
const BUILD = String(Date.now());
/** How often an open tray page's lists are compared with what it was last sent. */
const TRAY_LIVE_MS = 2000;
/** How often the dashboard page's stream looks for something to send. It reads memory only. */
const LIVE_MS = 1000;

// req.url is `string | undefined` on IncomingMessage; it is only undefined for
// a malformed request line, which never reaches a handler. One place to say so.
const reqUrl = (req: http.IncomingMessage) => new URL(req.url ?? '/', 'http://localhost');
const param = (req: http.IncomingMessage, name: string) => reqUrl(req).searchParams.get(name) ?? '';

/** The validated `?test_run_id`, or '' for every request that is not an A/B run. */
function testRunId(req: http.IncomingMessage): string {
  if (!TWIN_SERVERS) return '';
  const id = param(req, 'test_run_id');
  return /^[a-f0-9]{8}$/.test(id) ? id : '';
}

// This request's data directory. TWIN_SERVERS-only: `?test_run_id=<id>` puts
// its correspondence writes in data/test-runs/<id>/ instead of data/, so an A/B
// test can click ARCHIVE and "important" for real instead of depending on what
// the container happened to accumulate — and a RETRY, which passes a fresh id,
// starts from an empty directory rather than the failed attempt's leftovers.
// Rejected ids fall back to data/, so a malformed value can never escape it.
function dataDirOf(req: http.IncomingMessage): string {
  const run = testRunId(req);
  return run ? join(DATA_DIR, 'test-runs', run) : DATA_DIR;
}

const triageFor = (req: http.IncomingMessage) => new Triage(dataDirOf(req));
/**
 * The ssh hosts this request's data directory is connected to. Per directory,
 * like the period: an A/B run that connects the fake host does not put its
 * clones on every other test's page.
 */
const sshFor = (req: http.IncomingMessage) => new SshHosts(dataDirOf(req));
const hostsOf = (req: http.IncomingMessage) => sshFor(req).connected();
/** Which kinds of event this request's data directory wants — per directory, like the period. */
const eventSettingsFor = (req: http.IncomingMessage) => new EventSettings(dataDirOf(req));
/** How big this request's data directory wants the tray window. */
const trayWindowFor = (req: http.IncomingMessage) => new TrayWindow(dataDirOf(req));
/** The order of the TODO list's groups this request's data directory wants. */
const todoOrderFor = (req: http.IncomingMessage) => new TodoOrder(dataDirOf(req));
const ignoredCheckoutsFor = (req: http.IncomingMessage) => new IgnoredCheckouts(dataDirOf(req));
/** The checkouts this request's data directory hid from the Checkouts tab. */
const hiddenFor = (req: http.IncomingMessage) => new HiddenCheckouts(dataDirOf(req));
/** The checkouts on `hosts` split into the ones to list and the hidden ones. */
const checkoutsFor = (req: http.IncomingMessage, hosts: string[]) => hiddenFor(req).split(githubService.checkoutRows(hosts));
const pluginPeriodsFor = (req: http.IncomingMessage) => new PluginPeriods(dataDirOf(req));
/** The plugins' tabs, each in the period picked on it for this page's data directory. */
const pluginTabsFor = (req: http.IncomingMessage): PluginTabView[] =>
  githubService.pluginTabs().map(({ plugin, tab }) => ({ plugin, tab, period: pluginPeriodsFor(req).of(plugin) }));
/** How wide this request's data directory wants each table's columns. */
const columnWidthsFor = (req: http.IncomingMessage) => new ColumnWidths(dataDirOf(req));
/** The artifacts server as this request's browser reaches it: the same machine it reached this page on, one port up. */
const artifactsOriginOf = (req: http.IncomingMessage) => `http://${(req.headers.host ?? 'localhost').replace(/:\d+$/, '')}:${ARTIFACTS_PORT}`;
/** The tray window: the TODO panel, and every event still held of the kinds switched on. */
function trayView(req: http.IncomingMessage): TrayView {
  const kinds = eventSettingsFor(req).kinds();
  const triage = triageFor(req);
  // What I archived or the judge found unimportant is not waiting on me.
  const hidden = new Set([...Object.keys(triage.archived()), ...Object.keys(triage.unimportant())]);
  const todoOrder = todoOrderFor(req).order();
  return { todos: githubService.todos(triage.period(), hidden, todoOrder), todoOrder, stacks: githubService.stackPlaces(triage.period()), ignoredCheckouts: ignoredCheckoutsFor(req).pieces(), hiddenCheckouts: checkoutsFor(req, hostsOf(req)).hidden, vscode: githubService.vscode, columnWidths: columnWidthsFor(req).all(), repoColors: githubService.repoColors, ...githubService.notices(kinds), kinds, windowShare: trayWindowFor(req).share(),
    artifacts: githubService.artifactRows(hostsOf(req)), artifactsOrigin: artifactsOriginOf(req), activity: githubService.terminalActivity(hostsOf(req)), now: Date.now(), query: requestQuery(req),
    // An A/B capture waits for the page to go quiet; a stream held open never does.
    build: BUILD, live: !TWIN_SERVERS,
    tvByName: `http://${LAN_NAME}:${PORT}/tv`,
    tvUrls: lanAddresses().map((address) => `http://${address}:${PORT}/tv`),
    rowView: 'tray',
  };
}

/** The TV page's four parts as this request sees them. `?zoom=` on its link sets how big it draws. */
function tvView(req: http.IncomingMessage): TvView {
  const zoom = Number(param(req, 'zoom'));
  return { tray: { ...trayView(req), rowView: 'tv' }, checkouts: checkoutsFor(req, hostsOf(req)).shown, plugins: pluginTabsFor(req), zoom: zoom > 0 ? zoom : null };
}

/** What a terminals page draws its checkout's row from — the row, the colours, the artifacts — as this request sees them. */
function checkoutFor(req: http.IncomingMessage, addr: string): Pick<TerminalDialog, 'checkout' | 'repoColors' | 'artifacts' | 'artifactsOrigin' | 'query' | 'vscode'> {
  return {
    checkout: githubService.checkoutOf(addr), repoColors: githubService.repoColors,
    artifacts: githubService.artifactRows(hostsOf(req)), artifactsOrigin: artifactsOriginOf(req), query: requestQuery(req), vscode: githubService.vscode,
  };
}

/** A checkout's terminals page (or its branch-change question), with its checkout's row and that row's stream. */
function terminalsDialog(req: http.IncomingMessage, dialog: Pick<TerminalDialog, 'addr' | 'list' | 'tabTitle' | 'confirm'>): string {
  return terminalDialog({ ...dialog, ...checkoutFor(req, dialog.addr), live: !TWIN_SERVERS });
}

/** The span of a plugin's tab a gear or `bad` was on, or nothing when it was on none. */
function pluginAt(req: http.IncomingMessage): { plugin: string; span: string } | null {
  const plugin = param(req, 'plugin');
  return plugin ? { plugin, span: param(req, 'span') } : null;
}

/** The query every URL this request renders has to carry back; see pageQuery(). */
const requestQuery = (req: http.IncomingMessage) => pageQuery(testRunId(req));

process.on('unhandledRejection', (reason) => console.error('Unhandled rejection:', reason));

await githubService.init();
/** This machine's name on the local network, once: the TV page's link in Settings. */
const LAN_NAME = await lanName();

/**
 * The row a request names, by its key. A key the service does not hold is a
 * stale page — a row that left the lists, or a restart under an open tab — and
 * the honest answer is to reload.
 */
function requireRow(req: http.IncomingMessage): DashItem {
  // The checkout dialog sends its row in a header — see pickerGet.
  const header = req.headers['x-row-key'];
  const key = typeof header === 'string' ? decodeURIComponent(header) : param(req, 'key');
  const row = githubService.row(key);
  if (!row) throw new Error(`No row for key=${JSON.stringify(key)}. Reload the page.`);
  return row;
}

const rowCtx = (req: http.IncomingMessage, item: DashItem): RowCtx => ctxFor(item, requestQuery(req), githubService.vscode);

/** Everything the correspondence rows are rendered from; `state` overrides the directory's when a route knows better. */
async function correspondenceView(req: http.IncomingMessage, triage: Triage, state = triage.state()): Promise<CorrespondenceView> {
  const { correspondence } = await githubService.model(triage.period());
  return {
    items: correspondence,
    username: githubService.username,
    triage: state,
    repoColors: githubService.repoColors,
    vscode: githubService.vscode,
    query: requestQuery(req),
  };
}

/** The checkout dialog for a row, drawn from `scan`. It does NOT open the dialog: a scan answering after Cancel must not bring it back. */
/** `first`: the dialog's first draw for this click, which also fills the new-clone path — a later one must not overwrite what the user typed there. */
function patchPicker(patch: Patcher, item: DashItem, ctx: RowCtx, scan: Scan, first = true): void {
  patch.patchElements(repoPicker({
    key: ctx.key,
    isIssue: item.isIssue,
    number: item.number,
    title: item.title,
    repo: item.repo,
    branch: scan.branch ?? undefined,
    aiStatus: item.ai?.statusText || '',
    clones: scan.clones,
    cloneTargets: scan.cloneTargets,
    query: ctx.query,
    checking: scan.quick,
  }));
  if (first) signals(patch, { clonePath: scan.cloneTargets[0], _dialogReady: true });
}

/**
 * Redraw what a row shows about its clones: path, chips and buttons, for every
 * clone the service holds for it. Each of the three REPLACES a slot by id, so
 * a scan answering twice, or a checkout after a scan, cannot stack a second
 * badge or chip on the first.
 */
function patchClones(patch: Patcher, item: DashItem, ctx: RowCtx): void {
  const parts = cloneDecorations(ctx, item.clones ?? []);
  if (hasDetailCells(item)) {
    patch.patchElements(parts.badges);
    patch.patchElements(parts.chips);
  }
  patch.patchElements(inlineActionsCell(ctx.i, parts.actions));
}

const home = homedir();
/** Every command the service runs for this response, as a line on the page's console. */
const logTo = (patch: Patcher) => (entry: Parameters<typeof patchSyscall>[1]) => patchSyscall(patch, entry, home);

/**
 * A Datastar response: patches, then done.
 *
 * An emit that draws NOTHING is still correct and still required: `@post`
 * expects text/event-stream back, so the default no-op is the honest answer for
 * a route whose work is all server-side.
 *
 * Returns the promise rather than firing and forgetting, so a handler inside
 * handlePost can `return` it and have its rejection reach the same catch.
 */
function sendPatches(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  emit: (patch: Patcher) => void | Promise<void> = () => {},
): Promise<void> {
  // One wrapper so none of the call sites can omit onError, which is a
  // process exit and not a degraded message — see sseOnError.
  //
  // The SDK calls onError and THEN ends the response, so there is still an open
  // stream to write on. `_streamError` is the signal the page already reads with
  // `data-effect="$_streamError && console.error($_streamError)"`, and
  // console.error is what raises the sticky banner.
  let patcher: Patcher | null = null;
  return ServerSentEventGenerator.stream(
    req,
    res,
    (patch) => { patcher = patch; return emit(patch); },
    { onError: sseOnError(() => patcher) },
  );
}

/** The answer to a write that changed which rows or buttons EXIST: nothing to patch, the page fetches a whole new document. */
const reloadPage = (req: http.IncomingMessage, res: http.ServerResponse) => sendPatches(req, res, (patch) => signals(patch, { _reload: true }));

function handlePost(req: http.IncomingMessage, res: http.ServerResponse, handler: (body: any) => unknown): void {
  void (async () => {
    // eslint-disable-next-line no-restricted-syntax -- top-level POST handler: catches all errors and sends the message to the page's console
    try {
      // The body of a Datastar `@post` IS the page's signal store, so the SDK's
      // reader is the right parser rather than a bare JSON.parse. It answers with
      // a result object instead of throwing; per CLAUDE.md a bad body is not
      // something to shrug at, so the failure is rethrown into the catch below.
      const read = await ServerSentEventGenerator.readSignals(req);
      if (!read.success) throw new Error(`could not read signals: ${read.error}`);
      await handler(read.signals);
    } catch (err) {
      console.error(`${req.url} failed:`, err);
      // As a `_streamError` patch, NOT as a 500: Datastar never reads the body
      // of a failed response, so a 500 reached the console as "request failed
      // (500)" and the reason stayed on the server. The page logs this signal
      // with console.error, which raises the banner.
      if (!res.headersSent) await sendPatches(req, res, (patch) => patchError(patch, `${reqUrl(req).pathname} failed: ${(err as Error).message}`));
    }
  })();
}

/**
 * A terminal is a shell on this machine, so its routes answer this machine
 * only. The server listens on every interface — the dashboard has always been
 * readable from the network — and without this, so would a shell be.
 *
 * And only this page: a request another site makes the browser send carries
 * that site as its Origin. Typing needs a hold's id as well, which only the
 * page that opened the stream was ever told.
 */
function requireLocal(req: http.IncomingMessage): void {
  requireThisMachine(req, 'Terminals');
  requireOwnPage(req);
}

/** The request comes from the machine the dashboard runs on: over loopback, or to one of its own network addresses. */
function fromThisMachine(req: http.IncomingMessage): boolean {
  const from = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  // The A/B containers are reached through Docker's bridge, never loopback.
  return TWIN_SERVERS || /^(?:::1|127\.)/.test(from) || lanAddresses().includes(from);
}

/**
 * What the server answers a device on the local network: the TV page, its
 * stream, and the two scripts it runs. GET only. Everything else — every
 * other page, every button — is this machine's alone.
 */
const NETWORK_PATHS = new Set(['/tv', '/api/tv-live', '/public/error-banner.ts', '/public/vendor/datastar-1.0.3.js']);

function requireThisMachine(req: http.IncomingMessage, what: string): void {
  if (!fromThisMachine(req)) {
    throw new Error(`${what} are only served to the machine the dashboard runs on.`);
  }
}

/**
 * The request was not sent by another site's page: a browser names the page
 * that made it as its Origin. The nearest such page is an artifact — written
 * by an agent, served one port up, free to run any script.
 */
function requireOwnPage(req: http.IncomingMessage): void {
  const origin = req.headers.origin;
  if (origin && (origin === 'null' || new URL(origin).host !== req.headers.host)) throw new Error('This dashboard only takes requests from its own page.');
}

/** The whole body of a request, as bytes. */
async function bodyOf(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/**
 * Same contract as handlePost, for the routes public/terminal.ts calls: the
 * reason goes out as the body of a 500, which that file puts on the console.
 */
function handleRaw(req: http.IncomingMessage, res: http.ServerResponse, handler: () => Promise<void>): void {
  handler().catch((err: Error) => {
    console.error(`${req.url} failed:`, err);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end(err.message);
  });
}

/** Same contract as handlePost, for the routes that answer with HTML. */
function handleGet(req: http.IncomingMessage, res: http.ServerResponse, handler: () => Promise<string>): void {
  handler().then(
    (html: string) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(html);
    },
    (err: Error) => {
      console.error(`${req.url} failed:`, err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end(`${err.stack || err.message}\n\n${githubService.versions}`);
      }
    },
  );
}

// TWIN_SERVERS-only. `?test_update=behind|ahead` makes the version check return a
// FIXED synthetic result, so a test can capture the update overlay, the update
// popup, the UPDATE AVAILABLE button and the unpushed-commits button. None of
// those can otherwise render in a container: its ~/app has no .git and no
// upstream, so the check short-circuits to null.
//
// Every value is a constant — no clock, no repo state — so both twins render
// identical pixels. Two commits, one with a body and one without, because
// dashboard-html.ts's `commitItems` renders those two shapes differently.
const TEST_UPDATE_INFO: Record<string, UpdateInfo> = {
  behind: {
    behind: 2,
    local: 'a1b2c3d',
    remote: 'e4f5a6b',
    commits: [
      'a1b2c3d Add correspondence triage popups\nArchive an item, or put one back from the manage list.',
      'e4f5a6b Speed up the Checkouts tab',
    ],
  },
  ahead: { ahead: 3, local: 'a1b2c3d', remote: 'e4f5a6b' },
};
function testUpdateInfo(req: http.IncomingMessage): UpdateInfo | undefined {
  return TWIN_SERVERS ? TEST_UPDATE_INFO[param(req, 'test_update')] : undefined;
}

/**
 * Render the dashboard for one request.
 *
 * No CLI call happens here in the steady state: everything comes from the
 * service's last pass. That is what lets `/` answer with finished HTML instead
 * of streaming progress at the user.
 */
async function renderDashboard(req: http.IncomingMessage): Promise<string> {
  const triage = triageFor(req);
  const period = triage.period();
  const model = await githubService.model(period);
  const hosts = hostsOf(req);
  await githubService.attach(hosts);
  triage.hideTrivial(model.correspondence);
  const html = buildDashboardHtml({
    model,
    checkouts: checkoutsFor(req, hosts).shown,
    sshHosts: githubService.sshHosts(hosts, configuredHosts()),
    skillHosts: githubService.skillDifferences(hosts),
    artifacts: githubService.artifactRows(hosts),
    artifactsOrigin: artifactsOriginOf(req),
    activity: githubService.terminalActivity(hosts),
    now: Date.now(),
    columnWidths: columnWidthsFor(req).all(),
    live: !TWIN_SERVERS,
    build: BUILD,
    triage: triage.state(),
    period,
    updateInfo: testUpdateInfo(req) ?? githubService.updateInfo,
    repoColors: githubService.repoColors,
    vscode: githubService.vscode,
    query: requestQuery(req),
    pluginTabs: pluginTabsFor(req),
  });
  if (COVERAGE) assertNoInlineScripts(html);
  return html;
}

/**
 * Every route. It may throw freely — `server` below is the only catch, and per
 * CLAUDE.md a throw IS how a handler reports failure.
 */
function route(req: http.IncomingMessage, res: http.ServerResponse): void {
  const pathname = reqUrl(req).pathname;
  // The server listens on every interface, for a TV on the wifi. That device gets the TV page and nothing else:
  // turned away here, before any route, and not as an error — a device on the network asking is not a failure here.
  if (!fromThisMachine(req) && !(req.method === 'GET' && NETWORK_PATHS.has(pathname))) {
    res.writeHead(403, { 'Content-Type': 'text/plain' }).end(`Only this machine is served here. A TV on the network opens /tv.`);
    return;
  }
  // Every button on the page is a POST, and none of them asks who is pressing.
  if (req.method === 'POST') requireOwnPage(req);

  if (pathname === '/' && req.method === 'GET') {
    handleGet(req, res, () => renderDashboard(req));
  } else if (pathname === '/api/ai-row' && req.method === 'GET') {
    // One row's verdict, asked for by the row itself the first time it scrolls
    // into view. Answered from the service's last sweep when it has one, judged
    // now when it does not — and either way the page gets the same cells.
    const item = requireRow(req);
    const ctx = rowCtx(req, item);
    const triage = triageFor(req);
    sendPatches(req, res, async (patch) => {
      if (!item.ai) {
        // Per-row: the cell says it failed and the detail rides the signal, so
        // one unreachable repo never takes the page down with it.
        await runWithCmdLog(logTo(patch), () => githubService.judgeLive(item))
          .then(undefined, (err: Error) => {
            console.error(`${item.repo}#${item.number} failed:`, err);
            patchFailure(patch, item, ctx, err, githubService.versions);
          });
        if (!item.ai) return;
      }
      patchVerdict(patch, item, ctx);
      // The row the AI just judged trivial has to disappear from THIS page.
      if (triage.hideTrivial([item])) patchCorrespondence(patch, await correspondenceView(req, triage));
    });
  } else if (pathname === '/api/prompt-editor' && req.method === 'GET') {
    // A gear: the prompt it names, or the one that wrote the status of the row it names —
    // around the data of that row (`key`, or the tray's `url`) or that terminal.
    sendPatches(req, res, async (patch) => {
      const given = (name: string): string | undefined => param(req, name) || undefined;
      const at = { key: given('key'), url: given('url'), clonePath: given('clonePath'), session: given('session'), event: given('event') ? Number(given('event')) : undefined };
      const onPlugin = pluginAt(req);
      // A terminal's screen, and the terminals an in-depth prompt quotes, are as private as the terminal. A plugin's span quotes what the plugin sent.
      if (at.session || at.key || at.url || onPlugin) requireLocal(req);
      const item = at.key ? requireRow(req) : at.url ? githubService.rowOfUrl(at.url) : undefined;
      const doc = onPlugin ? githubService.pluginPrompt(onPlugin) : await githubService.promptFor(
        param(req, 'id') ? promptId(param(req, 'id')) : undefined, item,
        at.session ? { addr: at.clonePath ?? '', id: at.session } : undefined,
        at.event ? githubService.event(at.event) : undefined,
      );
      const inUse = doc.versions.at(-1)!;
      // The draft first: the editor binds to it the moment it is on the page.
      signals(patch, { _prompt: { [doc.id]: inUse.text }, _promptViewing: { [doc.id]: inUse.n }, _promptOpen: true });
      patch.patchElements(promptDialog(doc, { ...at, ...onPlugin }, requestQuery(req)));
    });
  } else if (pathname === '/api/bad-output' && req.method === 'GET') {
    // A `bad` next to a gear: the dialog is up at once, opus's guess follows on the same response.
    sendPatches(req, res, async (patch) => {
      const given = (name: string): string | undefined => param(req, name) || undefined;
      const at = { key: given('key'), url: given('url'), clonePath: given('clonePath'), session: given('session'), event: given('event') ? Number(given('event')) : undefined };
      const onPlugin = pluginAt(req);
      // Its prompt quotes what the gear's own does: a terminal's screen, a checkout's terminals.
      requireLocal(req);
      const item = at.key ? requireRow(req) : at.url ? githubService.rowOfUrl(at.url) : undefined;
      const pending = (name: string, picked: ModelPick): void => { patch.patchElements(badPending(name, picked.model)); signals(patch, { _promptOpen: true }); };
      const { id, title, guesser, rule } = onPlugin ? await githubService.pluginBadRule(onPlugin, pending) : await githubService.badRule(
        param(req, 'id') ? promptId(param(req, 'id')) : undefined, item,
        at.session ? { addr: at.clonePath ?? '', id: at.session } : undefined,
        pending,
        at.event ? githubService.event(at.event) : undefined,
      );
      // The draft first: the editor binds to it the moment it is on the page.
      signals(patch, { _badRule: rule });
      patch.patchElements(badDialog(id, title, guesser, requestQuery(req)));
    });
  } else if (pathname === '/api/new-comments' && req.method === 'GET') {
    // Once per page load: anything archived or judged unimportant that has been
    // commented on since comes back — badged, or up for a fresh verdict.
    const triage = triageFor(req);
    sendPatches(req, res, (patch) => runWithCmdLog(logTo(patch), async () => {
      const { changed, autoUnarchived } = triage.revive((url) => githubService.commentStamps(url));
      if (changed) patchCorrespondence(patch, await correspondenceView(req, triage, { ...triage.state(), autoUnarchived }));
    }));
  } else if (pathname === '/tray' && req.method === 'GET') {
    // The tray app's window. A page like any other, so the A/B suite can capture it.
    handleGet(req, res, async () => buildTrayHtml(trayView(req)));
  } else if (pathname === '/tv' && req.method === 'GET') {
    // The TV page: opened by a TV's browser on the local network, so not only from this machine — the
    // dashboard page itself is served the same way. Nothing on it presses anything.
    handleGet(req, res, async () => buildTvHtml(tvView(req)));
  } else if (pathname === '/api/tv-live' && req.method === 'GET') {
    // As /api/tray-live: the four parts again whenever they read differently, and "reload" to a page from an older run.
    sendPatches(req, res, async (patch) => {
      if (param(req, 'build') !== BUILD) { signals(patch, { _reload: true }); return; }
      let open = true;
      req.on('close', () => { open = false; });
      let sent = '';
      let sentActivity = '';
      while (open) {
        const view = tvView(req);
        // A minute's clock: "5m ago" and the calendar's now line move, and nothing redraws every two seconds for a second hand.
        const html = tvLive({ ...view, tray: { ...view.tray, now: Math.floor(view.tray.now / 60000) * 60000 } });
        if (html !== sent) patch.patchElements(html);
        sent = html;
        const activity = JSON.stringify(terminalActivitySignals(view.tray.activity));
        if (activity !== sentActivity) patch.patchSignals(activity);
        sentActivity = activity;
        await new Promise((resolve) => { setTimeout(resolve, TRAY_LIVE_MS); });
      }
    });
  } else if (pathname === '/api/tray-live' && req.method === 'GET') {
    // Held open for as long as the tray page is: its lists, again whenever they
    // read differently. A page from before this server started is told to
    // fetch itself anew — that is how a restart reaches an open tray window.
    sendPatches(req, res, async (patch) => {
      if (param(req, 'build') !== BUILD) { signals(patch, { _reload: true }); return; }
      let open = true;
      req.on('close', () => { open = false; });
      let sent = '';
      let sentActivity = '';
      while (open) {
        const view = trayView(req);
        const html = trayLive(view);
        if (html !== sent) patch.patchElements(html);
        sent = html;
        // The icon next to each tmux button follows the terminals, between two redraws of the lists as well.
        const activity = JSON.stringify(terminalActivitySignals(view.activity));
        if (activity !== sentActivity) patch.patchSignals(activity);
        sentActivity = activity;
        await new Promise((resolve) => { setTimeout(resolve, TRAY_LIVE_MS); });
      }
    });
  } else if (pathname === '/api/live' && req.method === 'GET') {
    // Held open for as long as the dashboard page is shown: which checkouts'
    // terminals are at work, and every status written and artifact attached
    // since what the page shows — each sent once, when it happens. A page from
    // before this server started is told to fetch itself anew, as the tray is.
    sendPatches(req, res, async (patch) => {
      if (param(req, 'build') !== BUILD) { signals(patch, { _reload: true }); return; }
      let open = true;
      req.on('close', () => { open = false; });
      let since = Number(param(req, 'since'));
      let sentActivity = '';
      let sentWidths = '';
      let sentHidden = JSON.stringify(hiddenFor(req).list());
      while (open) {
        const hosts = hostsOf(req);
        // Column widths dragged on another page, or come down from the settings gist.
        const widths = columnWidthStyle(columnWidthsFor(req).all());
        if (sentWidths && widths !== sentWidths) patch.patchElements(widths);
        sentWidths = widths;
        const now = Date.now();
        const activity = JSON.stringify(terminalActivitySignals(githubService.terminalActivity(hosts)));
        if (activity !== sentActivity) patch.patchSignals(activity);
        sentActivity = activity;
        const triage = triageFor(req);
        for (const row of githubService.restatedSince(since, triage.period(), hosts)) patchStatus(patch, row, rowCtx(req, row));
        // Verdicts that landed since — the sweep's, a refresh's — on the rows this page shows.
        const judged = githubService.judgedSince(since, triage.period(), hosts);
        const hidden = { ...triage.archived(), ...triage.unimportant() };
        for (const row of judged) if (!hidden[row.html_url]) patchVerdict(patch, row, rowCtx(req, row));
        // A row the AI just judged trivial has to disappear from this page.
        if (triage.hideTrivial(judged)) patchCorrespondence(patch, await correspondenceView(req, triage));
        const attached = githubService.artifactsChangedSince(since, hosts);
        const artifacts = attached.length ? githubService.artifactRows(hosts) : [];
        for (const addr of attached) patch.patchElements(artifactsCell(artifacts.filter((row) => row.addr === addr), artifactsOriginOf(req), requestQuery(req), addr));
        // A plugin's tab changed: its panel again, whole. (One that appeared after this page was drawn shows on the next load.)
        if (githubService.pluginTabsChangedSince(since)) for (const view of pluginTabsFor(req)) patch.patchElements(pluginPanel(view, now, requestQuery(req)));
        // A checkout appeared, went away or changed branch, here or on a host — or was hidden or unhidden, from
        // this page or the tray: the Checkouts tab again, whole.
        const hiddenNow = JSON.stringify(hiddenFor(req).list());
        const hiddenMoved = hiddenNow !== sentHidden;
        sentHidden = hiddenNow;
        if (githubService.checkoutsChangedSince(since) || hiddenMoved) {
          patchCheckouts(patch, {
            checkouts: checkoutsFor(req, hosts).shown, artifacts: githubService.artifactRows(hosts), artifactsOrigin: artifactsOriginOf(req),
            sshHosts: githubService.sshHosts(hosts, configuredHosts()), repoColors: githubService.repoColors, vscode: githubService.vscode, query: requestQuery(req),
          });
        }
        since = now;
        await new Promise((resolve) => { setTimeout(resolve, LIVE_MS); });
      }
    });
  } else if (pathname === '/api/notifications' && req.method === 'GET') {
    // The tray app's poll (tray/main.mjs): what happened after the id it last
    // saw. JSON and not a patch, because the reader is not a page.
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(notificationsJson(githubService.eventsSince(Number(param(req, 'since')), eventSettingsFor(req).kinds())));
  } else if (pathname === '/api/prompt-version' && req.method === 'GET') {
    // A click in a prompt's history: put that version's text in the editor.
    // Nothing is saved; saving it is what restores it.
    sendPatches(req, res, (patch) => {
      const id = promptId(param(req, 'id'));
      const n = Number(param(req, 'n'));
      const version = prompts.versions(id).find((entry) => entry.n === n);
      if (!version) throw new Error(`Prompt ${id} has no version ${n}.`);
      signals(patch, { _prompt: { [id]: version.text }, _promptViewing: { [id]: n } });
    });
  } else if (pathname === '/api/ai-model' && req.method === 'POST') {
    // A model picker (a prompt's dialog, the "bad" dialog): saved at once, and what that model wrote is judged again.
    handlePost(req, res, () => {
      githubService.modelChanged(aiJob(param(req, 'job')), param(req, 'model'));
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/prompt-limit' && req.method === 'POST') {
    // The length limit in a prompt's dialog: saved at once, and what it writes is judged again.
    handlePost(req, res, () => {
      githubService.promptChanged(limits.set(promptId(param(req, 'id')), param(req, 'limit')));
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/prompt' && req.method === 'POST') {
    handlePost(req, res, (data) => {
      const id = promptId(param(req, 'id'));
      const text = data._prompt?.[id];
      if (typeof text !== 'string') throw new Error(`No text for prompt ${id} in the request.`);
      const inUse = prompts.versions(id).at(-1)!.n;
      const saved = prompts.save(id, text);
      if (saved.n !== inUse) githubService.promptChanged(id);
      return sendPatches(req, res, (patch) => {
        patch.patchElements(promptMeta(promptDoc(id), requestQuery(req)));
        signals(patch, { _promptViewing: { [id]: saved.n } });
      });
    });
  } else if (pathname === '/api/prompt-append' && req.method === 'POST') {
    // The `bad` dialog's rule, at the end of the prompt in use, as a new version.
    handlePost(req, res, (data) => {
      const id = promptId(param(req, 'id'));
      const rule = data._badRule;
      if (typeof rule !== 'string' || !rule.trim()) throw new Error(`No rule to append to prompt ${id} in the request.`);
      prompts.save(id, `${prompts.text(id).trimEnd()}\n\n${rule.trim()}`);
      githubService.promptChanged(id);
      return sendPatches(req, res, (patch) => { signals(patch, { _promptOpen: false }); });
    });
  } else if (pathname === '/api/prompt-reset' && req.method === 'POST') {
    handlePost(req, res, () => {
      const id = promptId(param(req, 'id'));
      const inUse = prompts.versions(id).at(-1)!.n;
      const saved = prompts.reset(id);
      if (saved.n !== inUse) githubService.promptChanged(id);
      return sendPatches(req, res, (patch) => {
        patch.patchElements(promptMeta(promptDoc(id), requestQuery(req)));
        // The editor shows what is now in use.
        signals(patch, { _prompt: { [id]: saved.text }, _promptViewing: { [id]: saved.n } });
      });
    });
  } else if (pathname === '/api/event-settings' && req.method === 'POST') {
    handlePost(req, res, () => {
      eventSettingsFor(req).set(param(req, 'kind'), param(req, 'on') === '1');
      // The switch decides which events the lists hold, so they are redrawn.
      return sendPatches(req, res, (patch) => { patch.patchElements(trayLive(trayView(req))); });
    });
  } else if (pathname === '/api/tray-window' && req.method === 'GET') {
    // The tray app (tray/main.mjs) asks before it shows its window. JSON: the reader is not a page.
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(trayWindowFor(req).share()));
  } else if (pathname === '/api/tray-window' && req.method === 'POST') {
    // A size field in the tray's Settings tab. Nothing on the page changes: the
    // tray app sees this request finish and resizes its window.
    handlePost(req, res, () => {
      trayWindowFor(req).set(param(req, 'side'), Number(param(req, 'percent')));
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/install-update' && req.method === 'POST') {
    // The update popup's button. The server ends once it is installed; the
    // page's stream sees the new build and reloads it.
    handlePost(req, res, async () => {
      await githubService.installUpdate();
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/refresh' && req.method === 'POST') {
    // The page's refresh button. Answers when it is all done; what it learned
    // has reached the page over its stream by then, row by row.
    handlePost(req, res, async () => {
      await githubService.refreshNow(triageFor(req).period());
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/column-widths' && req.method === 'POST') {
    // A column heading's edge was dragged: every column of that table, in percent of it.
    handlePost(req, res, (body: { widths: Record<string, number> }) => {
      const widths = columnWidthsFor(req);
      widths.set(param(req, 'table'), body.widths);
      return sendPatches(req, res, (patch) => { patch.patchElements(columnWidthStyle(widths.all())); });
    });
  } else if (pathname === '/api/todo-order' && req.method === 'POST') {
    // An arrow in the Settings tab: one TODO group up or down. The arrows and the list are redrawn.
    handlePost(req, res, () => {
      todoOrderFor(req).move(param(req, 'group'), param(req, 'move'));
      const view = trayView(req);
      return sendPatches(req, res, (patch) => { patch.patchElements(todoOrderSetting(view.todoOrder, view.query) + trayLive(view)); });
    });
  } else if (pathname === '/api/todo-done' && req.method === 'POST') {
    // The checkbox on a TODO: its step is finished. The list is redrawn with the next one.
    handlePost(req, res, () => {
      githubService.finishStep(param(req, 'subject'));
      return sendPatches(req, res, (patch) => { patch.patchElements(trayLive(trayView(req))); });
    });
  } else if (pathname === '/api/todo-checkout' && req.method === 'POST') {
    // A review request's "checkout to": its branch goes into the free clone the TODO named, and the in-depth judge starts there.
    handlePost(req, res, async () => {
      await githubService.checkoutForTodo(param(req, 'subject'), githubService.cloneAddr(param(req, 'to')));
      return sendPatches(req, res, (patch) => { patch.patchElements(trayLive(trayView(req))); });
    });
  } else if (pathname === '/api/todo-manual-done' && req.method === 'POST') {
    // A step done by hand ticked: "Review PR manually", "Reply to @…" and the like.
    handlePost(req, res, () => {
      githubService.finishManual(param(req, 'subject'), param(req, 'title'));
      return sendPatches(req, res, (patch) => { patch.patchElements(trayLive(trayView(req))); });
    });
  } else if (pathname === '/api/plugin-period' && req.method === 'POST') {
    // The period picker on a plugin's tab: saved for this data directory, and the tab drawn again for it.
    handlePost(req, res, () => {
      const plugin = param(req, 'plugin');
      pluginPeriodsFor(req).set(plugin, param(req, 'period'));
      const view = pluginTabsFor(req).find((each) => each.plugin === plugin);
      if (!view) throw new Error(`No plugin ${plugin} has a tab. Reload the page.`);
      return sendPatches(req, res, (patch) => { patch.patchElements(pluginPanel(view, Date.now(), requestQuery(req))); });
    });
  } else if (pathname === '/api/ignored-checkouts' && req.method === 'POST') {
    // The Settings field: checkouts whose path holds one of these are never walked, listed or read.
    handlePost(req, res, async () => {
      await githubService.ignoreCheckoutsNow(ignoredCheckoutsFor(req).set(param(req, 'pieces')));
      return sendPatches(req, res, (patch) => { patch.patchElements(trayLive(trayView(req))); });
    });
  } else if ((pathname === '/api/checkout-hide' || pathname === '/api/checkout-unhide') && req.method === 'POST') {
    // A checkout's `hide` on the Checkouts tab, or its `unhide` in the tray's Settings. Each page's stream
    // redraws what it shows of it: the dashboard's Checkouts tab, the tray's list; the one that asked, at once.
    handlePost(req, res, () => {
      const hidden = hiddenFor(req);
      if (pathname === '/api/checkout-hide') hidden.hide(param(req, 'clonePath'));
      else hidden.unhide(param(req, 'clonePath'));
      return sendPatches(req, res, (patch) => {
        if (pathname === '/api/checkout-unhide') { patch.patchElements(trayLive(trayView(req))); return; }
        const hosts = hostsOf(req);
        patchCheckouts(patch, {
          checkouts: checkoutsFor(req, hosts).shown, artifacts: githubService.artifactRows(hosts), artifactsOrigin: artifactsOriginOf(req),
          sshHosts: githubService.sshHosts(hosts, configuredHosts()), repoColors: githubService.repoColors, vscode: githubService.vscode, query: requestQuery(req),
        });
      });
    });
  } else if (pathname === '/api/todo-refresh' && req.method === 'POST') {
    // The TODO pane's refresh: every checkout is read again. The answers arrive over the page's stream.
    handlePost(req, res, () => {
      githubService.refreshTodos();
      return sendPatches(req, res, (patch) => { patch.patchElements(trayLive(trayView(req))); });
    });
  } else if (pathname === '/api/events-read' && req.method === 'POST') {
    // "mark as read" on one notification line (it names its event), or on all of them.
    handlePost(req, res, () => {
      const id = param(req, 'id');
      githubService.markRead(id ? { id: Number(id) } : { upTo: Number(param(req, 'upTo')) });
      return sendPatches(req, res, (patch) => { patch.patchElements(trayLive(trayView(req))); });
    });
  } else if (pathname === '/terminals' && req.method === 'GET') {
    // A checkout's terminals page: what a row's tmux link opens. Empty; it asks /api/terminals.
    requireLocal(req);
    handleGet(req, res, async () => buildTerminalsPageHtml({
      clonePath: param(req, 'clonePath'), columnWidths: columnWidthsFor(req).all(), activity: githubService.terminalActivity(hostsOf(req)), query: requestQuery(req),
    }));
  } else if (pathname === '/api/terminals' && req.method === 'GET') {
    // The terminals page filling itself (`start`: a checkout with no terminal
    // gets its first one), and asking again after a terminal exits.
    requireLocal(req);
    const addr = githubService.cloneAddr(param(req, 'clonePath'));
    // A row's button (`start`), not a dialog asking again: the user opened this checkout's terminals.
    if (param(req, 'start') === '1') githubService.noteActive(addr, 'terminals');
    sendPatches(req, res, (patch) => runWithCmdLog(logTo(patch), async () => {
      const list = await githubService.terminals(addr, param(req, 'start') === '1');
      patch.patchElements(terminalsDialog(req, { addr, list, tabTitle: githubService.tabTitleOffer() }));
      // Naming asks claude, which takes seconds: the dialog is up first, and
      // the names follow on the same response.
      if (list.sessions.length && await tmux.namePlaceholders(addr)) patch.patchElements(terminalsDialog(req, { addr, list: await githubService.terminals(addr, false), tabTitle: githubService.tabTitleOffer() }));
    }));
  } else if (pathname === '/api/artifact-frame' && req.method === 'GET') {
    // A click on an artifact: it opens in the frame, and opening it is time on the checkout's work.
    sendPatches(req, res, (patch) => {
      const addr = githubService.cloneAddr(param(req, 'addr'));
      const row = githubService.artifactOf(addr, param(req, 'id'));
      githubService.noteActive(addr, 'artifact', row.artifact.id);
      patch.patchElements(artifactFrame(row, artifactsOriginOf(req), requestQuery(req)));
      signals(patch, { _artOpen: true });
    });
  } else if (pathname === '/api/artifact-activity' && req.method === 'POST') {
    // The artifact in the frame says the user is using it (its activity script, at most every 30 s).
    handlePost(req, res, () => {
      githubService.noteActive(githubService.cloneAddr(param(req, 'addr')), 'artifact', param(req, 'id'));
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/terminals/row' && req.method === 'GET') {
    // Held open by a terminals page for as long as it is shown: its checkout's
    // row, handed again whole each time its drawing changes — a status, a chip,
    // an artifact attached. Compared as drawn, so nothing that changes it is missed.
    requireLocal(req);
    const addr = githubService.cloneAddr(param(req, 'clonePath'));
    sendPatches(req, res, async (patch) => {
      let open = true;
      req.on('close', () => { open = false; });
      // Sent once on connect too: what changed between the dialog's drawing and this stream. A second drawing is harmless.
      let sent = '';
      while (open) {
        const row = terminalRow(addr, checkoutFor(req, addr));
        if (row !== sent) patch.patchElements(row);
        sent = row;
        await new Promise((resolve) => { setTimeout(resolve, LIVE_MS); });
      }
    });
  } else if (pathname.startsWith('/api/terminals/') && req.method === 'POST' && ['new', 'kill', 'rename', 'autoname'].includes(pathname.slice('/api/terminals/'.length))) {
    handlePost(req, res, async (data) => {
      requireLocal(req);
      const addr = githubService.cloneAddr(param(req, 'clonePath'));
      const action = pathname.slice('/api/terminals/'.length);
      if (action === 'new') await tmux.createSession(addr);
      else if (action === 'kill') await tmux.killSession(addr, param(req, 'id'));
      else if (action === 'autoname') await tmux.clearTypedName(addr, param(req, 'id'));
      else {
        const typed = data._termName;
        if (typeof typed !== 'string') throw new Error('No name for the terminal in the request.');
        await tmux.renameSession(addr, param(req, 'id'), typed);
      }
      const list = await githubService.terminals(addr, false);
      return sendPatches(req, res, (patch) => { patch.patchElements(terminalsDialog(req, { addr, list, tabTitle: githubService.tabTitleOffer() })); });
    });
  } else if (pathname === '/api/vscode-tab-title' && req.method === 'POST') {
    // The terminals page's one-time question: it edits this machine's editor settings, so this machine only.
    handlePost(req, res, () => {
      requireLocal(req);
      githubService.answerTabTitle(param(req, 'answer') === 'yes');
      return sendPatches(req, res, (patch) => { patch.patchElements(tabTitleOffer(false, requestQuery(req))); });
    });
  } else if (pathname === '/api/terminals/stream' && req.method === 'GET') {
    // Every terminal of one dialog, live, on ONE response for as long as the
    // page keeps it open. One, because a browser holds at most six connections
    // to a host: a stream per terminal used them all up at four terminals, and
    // the keystrokes then waited behind them forever. Not a Datastar response:
    // its reader is public/terminal.ts, and what it carries is bytes for
    // xterm.js, not elements.
    requireLocal(req);
    const addr = githubService.cloneAddr(param(req, 'clonePath'));
    const ids = reqUrl(req).searchParams.getAll('id');
    // Answered before any terminal is attached: their bytes start at once. Each
    // terminal is kept attached by itself (tmux.keepAttached): one whose ssh
    // fails is tried again while the others go on, and its element shows why.
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    let left = ids.length;
    const cols = Number(param(req, 'cols'));
    const rows = Number(param(req, 'rows'));
    const lets = ids.map((id) => tmux.keepAttached(addr, id, cols, rows, {
      connecting: (attempt, lastReason) => res.write(terminalFrame('note', id, terminalConnecting(attempt, lastReason))),
      sid: (sid) => res.write(terminalFrame('sid', id, sid)),
      data: (bytes) => res.write(terminalFrame('out', id, bytes.toString('base64'))),
      failed: (attempt, reason, waitMs) => res.write(terminalFrame('note', id, terminalRetry(attempt, reason, waitMs))),
      end: (reason, gone) => {
        res.write(terminalFrame(gone ? 'fail' : 'exit', id, reason));
        if (--left === 0) res.end();
      },
    }));
    // The RESPONSE's close: that is the page letting go of the stream. The
    // request's own `close` only says its (empty) body has been read.
    res.on('close', () => lets.forEach((letGo) => letGo()));
  } else if (pathname === '/api/terminals/input' && req.method === 'POST') {
    requireLocal(req);
    handleRaw(req, res, async () => {
      tmux.typeInto(param(req, 'sid'), await bodyOf(req));
      res.writeHead(204).end();
    });
  } else if (pathname === '/api/terminals/resize' && req.method === 'POST') {
    requireLocal(req);
    tmux.resize(param(req, 'sid'), Number(param(req, 'cols')), Number(param(req, 'rows')), param(req, 'hidden') === '1');
    res.writeHead(204).end();
  } else if (pathname === '/api/repo-picker' && req.method === 'GET') {
    // The scanning state is already on the page (see dialogHost and the
    // `$_dialogReady` switch in repoPicker). This answers twice: at once, from
    // what the service already knows of the clones, then again once each of
    // them was looked at — which can take seconds. Not twice in an A/B
    // container: a capture waits for the page to go quiet, and the second
    // patch would race it. The row lookup stays OUTSIDE the stream:
    // the SDK writes the 200 and the SSE headers the moment the generator is
    // built, so anything that still needs to answer 500 must run first.
    const item = requireRow(req);
    const ctx = rowCtx(req, item);
    sendPatches(req, res, async (patch) => {
      signals(patch, { _dialogOpen: true, _newClone: false });
      const hosts = hostsOf(req);
      if (!TWIN_SERVERS) patchPicker(patch, item, ctx, await githubService.scan(item, hosts, true));
      patchPicker(patch, item, ctx, await githubService.picker(item, hosts), TWIN_SERVERS);
    });
  } else if (pathname === '/api/repo-clone' && req.method === 'POST') {
    handlePost(req, res, async (data) => {
      const item = requireRow(req);
      const ctx = rowCtx(req, item);
      const clonePath = String(data.clonePath ?? '').trim();
      if (!clonePath) throw new Error('Missing clone path');
      await githubService.clone(item, clonePath);
      return sendPatches(req, res, (patch) => {
        patchClones(patch, item, ctx);
        signals(patch, { _dialogOpen: false });
      });
    });
  } else if (pathname === '/api/repo-scan' && req.method === 'POST') {
    handlePost(req, res, async () => {
      const item = requireRow(req);
      const ctx = rowCtx(req, item);
      const clones = await githubService.scanRow(item, hostsOf(req));
      // Nothing to draw when no clone qualifies: the trigger that asked turns
      // the indicator off itself once this answer lands.
      if (!clones.length) return sendPatches(req, res);
      return sendPatches(req, res, (patch) => patchClones(patch, item, ctx));
    });
  } else if (pathname === '/api/repo-sync' && req.method === 'POST') {
    handlePost(req, res, async () => {
      // Parameters ride on the query string: the button is a plain `@post(...)`
      // in the dialog markup, with no browser code to assemble a JSON body.
      const item = requireRow(req);
      const ctx = rowCtx(req, item);
      // TWIN_SERVERS-only: perform every step EXCEPT the two that move a real
      // working tree, then render the success exactly as usual.
      //
      // The A/B suite has always had to keep `git checkout` away from the user's
      // clones. On the pre-Datastar dashboard it does that in the browser: the
      // route is answered `{}` and its client draws the decorated row itself, so
      // the server is never asked. Here the row IS the server's answer, so an
      // intercepted request draws nothing at all and the test can only time out.
      // This is the same bargain on this side of the boundary — no tree is
      // touched, and the rendering under test is the real one.
      const dryRun = TWIN_SERVERS && param(req, 'disable_git_checkout_mutations_for_tests') === '1';
      const terminate = param(req, 'terminate') === '1';
      // Ending terminals is a terminals route in all but name: this machine only.
      if (terminate) requireLocal(req);
      const result = await githubService.sync(item, param(req, 'action'), param(req, 'clone'), param(req, 'branch'), dryRun, hostsOf(req), terminate);
      return sendPatches(req, res, async (patch) => {
        // A terminal is open in that clone or its agents wrote to their log:
        // the checkout waits, and the terminals dialog asks, showing what would be ended.
        if (result.confirm) {
          patch.patchElements(terminalsDialog(req, {
            addr: param(req, 'clone'), list: { sessions: result.confirm.sessions, install: null },
            confirm: { key: ctx.key, branch: param(req, 'branch'), artifacts: result.confirm.artifacts, log: result.confirm.log },
          }));
          signals(patch, { _dialogOpen: false, _termOpen: true });
          return;
        }
        // The question was answered yes, and its terminals are gone.
        if (terminate) { patch.patchElements(terminalDialogClosed()); signals(patch, { _termOpen: false, _termBusy: false }); }
        // Redraw the picker from the refreshed walk: the clone now reads
        // "diverged — resolve manually" and the dialog stays up.
        if (result.diverged) { patchPicker(patch, item, ctx, await githubService.scan(item, hostsOf(req))); signals(patch, { _dialogOpen: true }); return; }
        // The BADGE as well as the buttons: a row you have just checked out now
        // has a clone, and the path is the one thing that says WHERE the buttons
        // will open. Same three patches the background scan sends.
        patchClones(patch, item, ctx);
        signals(patch, { _dialogOpen: false });
      });
    });
  } else if (pathname === '/api/checkout-dialog' && req.method === 'GET') {
    // A checkout row's "change branch" or "delete" button. Its loading state is
    // already on the page (checkoutDialogHost); this sends what to ask. The
    // branches come twice: at once from the checkout's own refs, then again
    // once origin was fetched (not in an A/B container — see /api/repo-picker).
    const item = requireRow(req);
    const ctx = rowCtx(req, item);
    const addr = githubService.cloneAddr(item._checkoutPath ?? '');
    sendPatches(req, res, async (patch) => {
      if (param(req, 'kind') === 'delete') {
        patch.patchElements(deleteDialog({ key: ctx.key, addr, changedFiles: await githubService.uncommitted(item), query: ctx.query }));
        signals(patch, { coBranch: '', _coReady: true });
        return;
      }
      const draw = async (fetch: boolean) => {
        patch.patchElements(branchDialog({ key: ctx.key, addr, found: await githubService.branches(item, fetch), query: ctx.query, fetching: !fetch }));
      };
      if (!TWIN_SERVERS) await draw(false);
      // Once, with the first draw: a second one must not empty what the user is typing.
      signals(patch, { coBranch: '', _coReady: true });
      await draw(true);
    });
  } else if (pathname === '/api/checkout-branch' && req.method === 'POST') {
    handlePost(req, res, async (data) => {
      const item = requireRow(req);
      const ctx = rowCtx(req, item);
      // A listed branch rides the URL; a typed one is the `coBranch` signal.
      const branch = param(req, 'branch') || String(data.coBranch ?? '').trim();
      const terminate = param(req, 'terminate') === '1';
      // Ending terminals is a terminals route in all but name: this machine only.
      if (terminate) requireLocal(req);
      const open = await githubService.checkoutBranch(item, branch, terminate);
      // A terminal is open there or the agents wrote to their log: nothing changed yet, and the terminals dialog asks.
      if (open) {
        return sendPatches(req, res, (patch) => {
          patch.patchElements(terminalsDialog(req, {
            addr: item._checkoutPath ?? '', list: { sessions: open.sessions, install: null },
            confirm: { key: ctx.key, branch, artifacts: open.artifacts, log: open.log, checkoutRow: true },
          }));
          signals(patch, { _coOpen: false, _termOpen: true });
        });
      }
      // The row is another branch's now: its PR, status and buttons all start over.
      return reloadPage(req, res);
    });
  } else if (pathname === '/api/checkout-delete' && req.method === 'POST') {
    handlePost(req, res, async () => {
      // It ends the checkout's terminals, so: this machine only.
      requireLocal(req);
      await githubService.deleteCheckout(requireRow(req));
      return reloadPage(req, res);
    });
  } else if (pathname === '/api/open-vscode' && req.method === 'POST') {
    handlePost(req, res, () => {
      githubService.openVsCode(param(req, 'clonePath'));
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/skill-host' && req.method === 'GET') {
    // A click on a host's "Resolve … differing skills" button: every one of them, to decide about.
    sendPatches(req, res, async (patch) => {
      const found = await githubService.hostSkills(param(req, 'host'));
      patch.patchElements(skillDialogBody(found, requestQuery(req)));
      // Cleared first: a merge would keep the last host's decisions for rows this one does not have.
      signals(patch, { _skillDo: null });
      signals(patch, { _skillDo: skillDecisions(found), _skillOpen: true });
    });
  } else if (pathname === '/api/skill-apply' && req.method === 'POST') {
    handlePost(req, res, async (data) => {
      // `order` says which skill, and which state of it, each decided position is.
      const order = param(req, 'order').split(',').map((entry) => entry.split(':'));
      const decided = Object.entries((data._skillDo ?? {}) as Record<string, string>).filter(([, action]) => action);
      const host = param(req, 'host');
      const decisions = decided.map(([position, action]) => {
        const [skill, signature] = order[Number(position.slice(1))] ?? [];
        return { skill: skill ?? '', signature: signature ?? '', action: action as SkillAction };
      });
      await githubService.resolveSkills(host, decisions);
      // The dialog stays open and says what was done, over what is left to decide; the buttons under the tabs count again.
      const left = await githubService.hostSkills(host);
      return sendPatches(req, res, (patch) => {
        patch.patchElements(skillDialogBody(left, requestQuery(req), decisions.map(({ skill, action }) => skillDone(host, skill, action))));
        patch.patchElements(skillBar(githubService.skillDifferences(hostsOf(req)), requestQuery(req)));
        signals(patch, { _skillDo: null });
        signals(patch, { _skillDo: skillDecisions(left) });
      });
    });
  } else if (pathname === '/api/ssh/connect' && req.method === 'POST') {
    handlePost(req, res, async (data) => {
      // A listed host rides the URL; a typed one is the `sshHost` signal.
      const host = param(req, 'host') || String(data.sshHost ?? '').trim();
      // Walked BEFORE it is saved: a host that cannot be reached throws here.
      await githubService.connectHost(host);
      sshFor(req).connect(host);
      return reloadPage(req, res);
    });
  } else if (pathname === '/api/ssh/reconnect' && req.method === 'POST') {
    // An unreachable host, tried again now. Its rows come back with the new page.
    handlePost(req, res, async () => {
      await githubService.reconnectHost(param(req, 'host'));
      return reloadPage(req, res);
    });
  } else if (pathname === '/api/ssh/disconnect' && req.method === 'POST') {
    handlePost(req, res, () => {
      sshFor(req).disconnect(param(req, 'host'));
      githubService.disconnectHost(param(req, 'host'));
      return reloadPage(req, res);
    });
  } else if (pathname === '/api/correspondence-archive/popup' && req.method === 'GET') {
    sendPatches(req, res, (patch) => patchPopup(patch, 'archive', triageFor(req).archived(), requestQuery(req)));
  } else if (pathname === '/api/correspondence-unimportant/popup' && req.method === 'GET') {
    sendPatches(req, res, (patch) => patchPopup(patch, 'unimportant', triageFor(req).unimportant(), requestQuery(req)));
  } else if (pathname === '/api/correspondence-archive/archive' && req.method === 'POST') {
    const triage = triageFor(req);
    triage.archive(requireRow(req));
    sendPatches(req, res, async (patch) => patchCorrespondence(patch, await correspondenceView(req, triage)));
  } else if (pathname === '/api/correspondence-archive/restore' && req.method === 'POST') {
    const triage = triageFor(req);
    triage.unarchive(param(req, 'url'));
    // The restored row is patched back with its display cleared, scrolls into
    // view, and asks for its own verdict.
    sendPatches(req, res, async (patch) => {
      patchCorrespondence(patch, await correspondenceView(req, triage));
      patchPopup(patch, 'archive', triage.archived(), requestQuery(req));
    });
  } else if (pathname === '/api/correspondence-unimportant/restore' && req.method === 'POST') {
    const triage = triageFor(req);
    triage.markImportant(param(req, 'url'));
    sendPatches(req, res, async (patch) => {
      patchCorrespondence(patch, await correspondenceView(req, triage));
      patchPopup(patch, 'unimportant', triage.unimportant(), requestQuery(req));
    });
  } else if (pathname === '/api/period' && req.method === 'POST') {
    handlePost(req, res, () => {
      if (!triageFor(req).setPeriod(param(req, 'period'))) throw new Error('Invalid period');
      return reloadPage(req, res);
    });
  } else if (pathname.startsWith('/public/') && req.method === 'GET') {
    const filePath = join(PROJECT_DIR, pathname);
    if (!filePath.startsWith(join(PROJECT_DIR, 'public'))) { res.writeHead(403).end('Forbidden'); return; }
    if (!existsSync(filePath)) { res.writeHead(404).end('Not found'); return; }
    const raw = readFileSync(filePath, 'utf8');
    const ext = filePath.split('.').pop() ?? '';
    const relKey = pathname.replace(/^\//, '');
    // Browser files may be TypeScript. Erase the types on the way out — the
    // project has no build step, so this IS the build step, and it is a
    // whitespace-preserving erase (see coverage.ts stripTypes) so line and
    // column numbers survive into both the browser and the coverage report.
    const script = ext === 'js' || ext === 'ts';
    const source = ext === 'ts' ? stripTypes(raw) : raw;
    // Instrument served browser code for coverage under `shaka-perf audit`.
    // Key by the repo-relative path (e.g. `public/error-banner.ts`) so host-side
    // nyc counts it and annotates the REAL source — see coverage.ts header.
    // Vendored libraries are served untouched: somebody else's statements.
    const content = COVERAGE && script && !isVendored(relKey) ? instrumentJs(source, relKey) : source;
    const mimeTypes: Record<string, string> = { js: 'application/javascript', ts: 'application/javascript', css: 'text/css', html: 'text/html' };
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'text/plain' }).end(content);
  } else {
    res.writeHead(404).end('Not found');
  }
}

/**
 * The one catch for every synchronous throw in every route.
 *
 * Node's default for an uncaught throw in a request listener is to EXIT, and the
 * unhandledRejection handler above never sees one — it is not a promise. So a
 * stale row key, or a single corrupt state file, took the whole server down and
 * everybody on it with it. Wrapping the dispatch once leaves nothing to forget.
 */
const server = http.createServer((req, res) => {
  // eslint-disable-next-line no-restricted-syntax -- THE top-level handler: a sync throw in a request listener exits the process, and nothing else can catch it
  try {
    route(req, res);
  } catch (err) {
    console.error(`${req.url} failed:`, err);
    // writableEnded FIRST: once a route has started streaming, the SDK has
    // already ended the response, and end()-after-end emits an 'error' on the
    // ServerResponse that nothing catches — exiting the process, the exact thing
    // this catch exists to prevent. An open stream reports through SSE onError.
    if (res.writableEnded) return;
    // A Datastar request gets the reason as a `_streamError` patch, for the same
    // reason handlePost sends one: the page cannot read a failed response.
    if (!res.headersSent && req.headers['datastar-request']) {
      void sendPatches(req, res, (patch) => patchError(patch, `${reqUrl(req).pathname} failed: ${(err as Error).message}`));
      return;
    }
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: (err as Error).message }));
  }
});

server.listen(PORT, () => {
  console.log(`GitHub AI Dashboard server running at http://localhost:${PORT}`);
});

/**
 * The artifacts server: every artifact of every checkout, as files under
 * `/<checkout>/<artifact id>/<path inside the artifact>` — see artifactUrl().
 *
 * A port of its own because an artifact is a page an agent wrote. Here it may
 * run what it likes and load what lies next to it; it is another origin than
 * the dashboard, whose routes turn its requests away (requireOwnPage).
 *
 * This machine only: what it serves is source code. A checkout on an ssh host
 * is read over that connection, so nothing listens there.
 */
http.createServer((req, res) => {
  handleRaw(req, res, async () => {
    requireThisMachine(req, 'Artifacts');
    if (req.method !== 'GET') throw new Error('The artifacts server only reads.');
    const [checkout = '', id = '', ...path] = reqUrl(req).pathname.split('/').slice(1).map(decodeURIComponent);
    const addr = githubService.cloneAddr(Buffer.from(checkout, 'base64url').toString());
    const headers = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
    // The page that shows a non-HTML file in the dashboard's frame: the file is next to it, on this origin.
    if (path[0] === FRAME_DIR) {
      const file = path.slice(1).join('/');
      const text = frameKind(file) === 'text' ? (await artifacts.file(addr, id, file)).toString('utf8') : null;
      res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
      res.end(framePage(file, `/${checkout}/${encodeURIComponent(id)}/${file.split('/').map(encodeURIComponent).join('/')}`, text));
      return;
    }
    const bytes = await artifacts.file(addr, id, path.join('/'));
    const mime = artifactMime(path.at(-1)!);
    res.writeHead(200, { ...headers, 'Content-Type': mime });
    // A page carries the activity script: in the dashboard's frame it reports that the user is using it.
    res.end(mime.startsWith('text/html') ? framedHtml(bytes) : bytes);
  });
}).listen(ARTIFACTS_PORT);

// Prefetch, but do NOT gate the port on it. `await`ing this before listen() made
// a broken `gh` reject during module evaluation, which exits the process before
// the unhandledRejection handler above can see it — the user got a refused
// connection instead of the error. Unawaited, the first request finds no lists,
// model() re-runs the pass on the request path, and handleGet renders the stack
// where the user will actually read it. The rejection is deliberately NOT
// caught here so it reaches the unhandledRejection handler, which logs the
// whole reason where a local `.catch` logged only `err.message`.
githubService.start(new Triage(DATA_DIR).period(), new SshHosts(DATA_DIR).connected(), new IgnoredCheckouts(DATA_DIR).pieces());

// Settings follow the gh account to its other machines — see settings-sync.ts.
// Never in an A/B container: its data/ is a test fixture, and its `gh` is a
// caching proxy to the host's real account.
if (!TWIN_SERVERS) new SettingsSync(DATA_DIR).start();
