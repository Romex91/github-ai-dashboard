// The controller. It parses a request, asks the service (server/data/) and
// hands plain data to a renderer (server/render/) — and that is all: no
// decision, no command and no file under data/ is made here.
// bin/check-invariants.mjs holds it to that.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { logTime, runWithCmdLog } from './lib/helpers.ts';
import { githubService } from './data/github-service.ts';
import { Triage } from './data/triage.ts';
import { SshHosts, configuredHosts } from './data/ssh-hosts.ts';
import { sshAliasNamed } from './data/machine-name.ts';
import { SettingsSync } from './data/settings-sync.ts';
import { EventSettings } from './data/event-settings.ts';
import { TerminalKeys } from './data/terminal-keys.ts';
import { TrayWindow } from './data/tray-window.ts';
import { TodoOrder } from './data/todo-order.ts';
import { IgnoredCheckouts } from './data/ignored-checkouts.ts';
import { HiddenCheckouts } from './data/hidden-checkouts.ts';
import { PluginPeriods } from './data/plugin-periods.ts';
import { aiJob } from './data/models.ts';
import { limits } from './data/limits.ts';
import { ColumnWidths } from './data/column-widths.ts';
import { PlayerSettings } from './data/player-settings.ts';
import { DecisionsShown } from './data/decisions-shown.ts';
import { ColumnLayoutStore } from './data/column-layout.ts';
import { columnsMenu } from './render/column-menu-view.ts';
import { hookPrompts, prompts, promptId } from './data/prompts.ts';
import { promptDoc } from './data/prompt-docs.ts';
import { buildDashboardHtml, patchCheckouts, patchLists, periodPicker, updatedAt } from './render/dashboard-html.ts';
import { pluginPanel, type PluginTabView } from './render/plugin-tab-view.ts';
import { buildTvHtml, tvLive, type TvView } from './render/tv-html.ts';
import { lanAddresses, lanName } from './data/lan-address.ts';
import { VERSION } from './data/self-update.ts';
import { PEER_PORT, Peering, lookAround, mainOf, tell } from './data/peer.ts';
import { OLD_ARTIFACTS_PORT, PORT } from './lib/ports.ts';
import { MainLink, PauseStore, PeerLinkStore, holdReverse, type Paused, type PeerLink } from './data/peer-link.ts';
import { DisplayPorts } from './data/display-ports.ts';
import type { DisplayPort } from './data/port-forwards.ts';
import { mainDown, mainDownPage, otherVersion, otherVersionPage, pickMainPage, type PeerView } from './render/peer-view.ts';
import { agentSetupSetting, setupPage } from './render/agent-setup-view.ts';
import { unsentAnswers } from './render/unsent-view.ts';
import { reportChatLate, reportChatPage, reportChatSent, reportChatThread, type ReportChatPage } from './render/report-chat-view.ts';
import { CHAT_PICTURE, cloneAddr, parseCheckoutId, type DashItem, type QuestionThread, type ChatFile, type Writing, type Todo, type RowKind, type HostSkills, type BranchLeave, type HunkPick, type LeaveWork, type Scan, type SkillAction, type SetupPart, type UpdateInfo } from '../shared/types.ts';
import { COVERAGE, instrumentJs, assertNoInlineScripts, isVendored, stripTypes } from './lib/coverage.ts';
import { columnWidthStyle, fitCell, inlineActionsCell, cloneDecorations, hasDetailCells, pageQuery, ctxFor, terminalActivitySignals, href, type RowCtx, rowKindOf } from './render/row-render.ts';
import { hostLoadSignals, type PageHosts } from './render/host-view.ts';
import { buildTerminalsPageHtml } from './render/terminals-page-html.ts';
import { attentionView, navFocus, portsView, tabStatus, terminalsTabTitle, tooManyViews, tooManyRows, todoView, tabTitleOffer, terminalConnecting, terminalNameSignals, draftSignals, terminalDialog, terminalDialogClosed, terminalFrame, terminalRetry, terminalRow, type TerminalDialog } from './render/terminal-view.ts';
import * as tmux from './data/tmux.ts';
import { HeldViews, VIEWS_PER_CHECKOUT } from './lib/held-views.ts';
import * as artifacts from './data/artifacts.ts';
import { answerDialog, taskDialog, threadPatch, artifactMime, artifactUrl, artifactsCell, questionsCell, terminalArtifactBlocks, terminalBar, FRAME_DIR, frameKind, framePage, TERMINALS_LINK } from './render/artifact-view.ts';
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/node';
import { sseOnError, patchVerdict, patchStatus, patchFailure, patchSyscall, patchError, signals, type Patcher } from './render/stream-patch.ts';
import { patchCorrespondence, patchPopup, type CorrespondenceView } from './render/correspondence-view.ts';
import { repoPicker } from './render/repo-picker-view.ts';
import { notificationsJson } from './render/notification-view.ts';
import { buildTrayHtml, todoOrderSetting, trayLive, type TrayView } from './render/tray-html.ts';
import { promptDialog, promptMeta, promptPreview } from './render/prompt-view.ts';
import { badAsk, badDialog, badPending } from './render/bad-output-view.ts';
import { branchDialog, branchList, deleteDialog } from './render/checkout-actions-view.ts';
import { skillBar, skillDialogBody, skillDialogLooking, skillDecisions, skillDone, skillHunkPicks } from './render/skills-view.ts';

// '..' not '.': this file lives in server/, and PROJECT_DIR must stay the
// repo root — DATA_DIR and the /public static route are both resolved from it.
const PROJECT_DIR = join(import.meta.dirname, '..');
const DATA_DIR = join(PROJECT_DIR, 'data');
const TWIN_SERVERS = process.env.TWIN_SERVERS === 'true';
/** This run of the server. A tray page rendered by an earlier one reloads itself. */
const BUILD = String(Date.now());
/** How often an open tray page's lists are compared with what it was last sent. */
const TRAY_LIVE_MS = 2000;
/** How often the dashboard page's stream looks for something to send. It reads memory only. */
const LIVE_MS = 1000;

// req.url is `string | undefined` on IncomingMessage; it is only undefined for
// a malformed request line, which never reaches a handler. One place to say so.
const reqUrl = (req: http.IncomingMessage) => new URL(req.url ?? '/', 'http://localhost');
/** A branch change's answers so far, `terminals=`, `artifacts=` and `changes=` each `end` or `keep`; one not answered yet is `ask`. */
function leaveParam(req: http.IncomingMessage): BranchLeave {
  const answer = (name: keyof BranchLeave): LeaveWork => {
    const value = param(req, name);
    if (!value) return 'ask';
    if (value === 'ask' || value === 'end' || value === 'keep') return value;
    throw new Error(`Unknown ${name}=${value}. Reload the page.`);
  };
  return { terminals: answer('terminals'), artifacts: answer('artifacts'), changes: answer('changes') };
}

/** Whether the request answers a question of a branch change: ending or keeping terminals is a terminals route in all but name. */
const answersLeave = (leave: BranchLeave): boolean => Object.values(leave).some((answer) => answer !== 'ask');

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
const terminalKeysFor = (req: http.IncomingMessage) => new TerminalKeys(dataDirOf(req));
/** How big this request's data directory wants the tray window. */
const trayWindowFor = (req: http.IncomingMessage) => new TrayWindow(dataDirOf(req));
/** How this request's data directory last set a report's screencast player. */
const playerFor = (req: http.IncomingMessage) => new PlayerSettings(dataDirOf(req));
/** Which decisions this request's data directory last chose to see under "Other decisions". */
const decisionsShownFor = (req: http.IncomingMessage) => new DecisionsShown(dataDirOf(req));
/** The order of the TODO list's groups this request's data directory wants. */
const todoOrderFor = (req: http.IncomingMessage) => new TodoOrder(dataDirOf(req));
const ignoredCheckoutsFor = (req: http.IncomingMessage) => new IgnoredCheckouts(dataDirOf(req));
/** The checkouts this request's data directory hid from the Checkouts tab. */
const hiddenFor = (req: http.IncomingMessage) => new HiddenCheckouts(dataDirOf(req));
/** The checkouts on `hosts` split into the ones to list and the hidden ones. */
const checkoutsFor = (req: http.IncomingMessage, hosts: string[]) => hiddenFor(req).split(githubService.checkoutRows(hosts), (addr) => githubService.checkoutId(addr));
/** The checkouts the dashboard's page lists: the ones `checkoutsFor` shows, of the projects in focus. */
const pageCheckoutsFor = (req: http.IncomingMessage, hosts: string[]) => hiddenFor(req).split(githubService.focusedCheckoutRows(hosts), (addr) => githubService.checkoutId(addr)).shown;
const pluginPeriodsFor = (req: http.IncomingMessage) => new PluginPeriods(dataDirOf(req));
/** The plugins' tabs, each in the period picked on it for this page's data directory. */
const pluginTabsFor = (req: http.IncomingMessage): PluginTabView[] =>
  githubService.pluginTabs().map(({ plugin, tab }) => ({ plugin, tab, period: pluginPeriodsFor(req).of(plugin) }));
/** How wide this request's data directory wants each table's columns. */
const columnWidthsFor = (req: http.IncomingMessage) => new ColumnWidths(dataDirOf(req));
/** How this request's data directory lays out each kind of row's columns. */
const columnLayoutFor = (req: http.IncomingMessage) => new ColumnLayoutStore(dataDirOf(req));
/** What waits on me, as this request's data directory sees it: the TODO tab's list. */
function todosOf(req: http.IncomingMessage): Todo[] | null {
  const triage = triageFor(req);
  // What I archived or the judge found unimportant is not waiting on me.
  const hidden = new Set([...Object.keys(triage.archived()), ...Object.keys(triage.unimportant())]);
  return githubService.todos(triage.period(), hidden, todoOrderFor(req).order(), new Set(hiddenFor(req).list()));
}

/**
 * What a TODO route answers: the tray's TODO list, or — asked from a terminals
 * page (TERMINALS_PAGE) — that page's checklist, of the TODO it changed.
 */
function todoAnswer(req: http.IncomingMessage): string {
  if (param(req, 'page') !== 'terminals') return trayLive(trayView(req));
  return todoView(githubService.checkoutTodo({ subject: param(req, 'subject') }), requestQuery(req));
}

/** The tray window: the TODO panel, and every event still held of the kinds switched on. */
function trayView(req: http.IncomingMessage): TrayView {
  const kinds = eventSettingsFor(req).kinds();
  const todoOrder = todoOrderFor(req).order();
  return { todos: todosOf(req), focus: githubService.focusOn(hostsOf(req)), todoOrder, stacks: githubService.stackPlaces(triageFor(req).period()), ignoredCheckouts: ignoredCheckoutsFor(req).pieces(), machine: viewerOf(req), version: VERSION, hiddenCheckouts: checkoutsFor(req, hostsOf(req)).hidden, vscode: githubService.vscode, columnWidths: columnWidthsFor(req).all(), columnLayouts: columnLayoutFor(req).all(), repoColors: githubService.repoColors, ...githubService.notices(kinds), kinds, windowShare: trayWindowFor(req).share(), historyKeys: terminalKeysFor(req).historyKeys(),
    artifacts: githubService.artifactRows(hostsOf(req)), activity: githubService.terminalActivity(hostsOf(req)), now: Date.now(), query: requestQuery(req),
    pageHosts: pageHostsFor(req),
    // An A/B capture waits for the page to go quiet; a stream held open never does.
    build: BUILD, live: !TWIN_SERVERS,
    tvByName: `http://${LAN_NAME}:${PORT}/tv`,
    tvUrls: lanAddresses().map((address) => `http://${address}:${PORT}/tv`),
    rowView: 'tray',
    peer: peerView(req),
    agentSetup: githubService.agentSetupView(),
    unsent: githubService.unsent(),
  };
}

/** The TV page's four parts as this request sees them. `?zoom=` on its link sets how big it draws. */
function tvView(req: http.IncomingMessage): TvView {
  const zoom = Number(param(req, 'zoom'));
  return { tray: { ...trayView(req), rowView: 'tv' }, checkouts: checkoutsFor(req, hostsOf(req)).shown, plugins: pluginTabsFor(req), zoom: zoom > 0 ? zoom : null };
}

/** What a terminals page draws its checkout's row from — the row, the colours, the artifacts — as this request sees them. */
function checkoutFor(req: http.IncomingMessage, addr: string): Pick<TerminalDialog, 'checkout' | 'shown' | 'repoColors' | 'terminalArtifacts' | 'query' | 'vscode' | 'columnLayouts' | 'attention' | 'todo' | 'ports' | 'hookPrompts'> {
  return {
    checkout: githubService.checkoutOf(addr), shown: githubService.shownOf(addr), repoColors: githubService.repoColors,
    terminalArtifacts: githubService.terminalArtifacts(addr), query: requestQuery(req), vscode: githubService.vscode,
    columnLayouts: columnLayoutFor(req).all(), attention: githubService.attention(hostsOf(req), todosOf(req)), todo: githubService.checkoutTodo({ addr }),
    ports: githubService.portsOf(addr, viewerOf(req)), hookPrompts: hookPrompts(),
  };
}

/** A checkout's terminals page (or its branch-change question), with its checkout's row and that row's stream. */
function terminalsDialog(req: http.IncomingMessage, dialog: Pick<TerminalDialog, 'addr' | 'list' | 'tabTitle' | 'confirm'>): string {
  return terminalDialog({ ...dialog, ...checkoutFor(req, dialog.addr), live: !TWIN_SERVERS, historyKeys: terminalKeysFor(req).historyKeys() });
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
const settingsSync = new SettingsSync(DATA_DIR, githubService.machine);
/**
 * The other dashboards this machine's ssh hosts run, as their host watch reads
 * them (peer.ts). Under TWIN_SERVERS no host is watched, so none is ever seen.
 */
const peering = new Peering(() => ({
  name: githubService.machine, version: VERSION, port: Number(PORT), main: DISPLAY ? DISPLAY.main : githubService.machine,
  // A display runs no walk: what it can reach is its main, when it holds the link itself.
  connects: DISPLAY ? (DISPLAY.alias ? [DISPLAY.main] : []) : githubService.connectedNames(),
  // Not started yet, it does no work and is nobody's main host: another main that sees it goes on.
  paused: !!PAUSED || awaitingStart,
  // A main's ports, for its displays to hold tunnels to (display-ports.ts). A display opens none of its own.
  ports: DISPLAY ? [] : githubService.portsOpenHere(),
}));
githubService.onPeer = (host, json) => peering.seen(host, json);
/**
 * The machine whose screen a request is drawn for: this one, or the display
 * whose proxy passed it on (toMain sets the header). "This machine" on a page
 * means that one.
 */
const viewerOf = (req: http.IncomingMessage): string => (req.headers['x-ghd-viewer'] as string | undefined) ?? githubService.machine;
/** The main host, as the viewer's machine is told: this machine draws every page, so it is the main. */
const peerView = (req: http.IncomingMessage): PeerView => ({
  me: viewerOf(req), main: githubService.machine,
  displays: peering.list().filter(({ info }) => info.main === githubService.machine).map(({ info }) => info.name),
});

/**
 * This machine as a display (peer-link.ts), decided at start by its link file:
 * written when the settings gist named another machine the main host, removed
 * when this one became it. A display runs no work at all, keeps no settings,
 * and every request but DISPLAY_LOCAL goes to the main through the link.
 * A role change is a restart (pm2 starts the server again), as an update is.
 */
const peerLinks = new PeerLinkStore(DATA_DIR);
const DISPLAY: PeerLink | null = TWIN_SERVERS ? null : peerLinks.read();
const mainLink = DISPLAY ? new MainLink(DISPLAY, Number(PORT)) : null;
/**
 * This machine paused (peer-link.ts PauseStore), decided at start too: it was
 * a main host and met another, the other main named here. It runs no work, and
 * every page is the user's pick of the two until the settings gist names one.
 */
const pauses = new PauseStore(DATA_DIR);
const PAUSED: Paused | null = TWIN_SERVERS || DISPLAY ? null : pauses.read();
/**
 * A fresh dashboard does nothing until the user pressed Start on the setup page
 * (agent-setup.ts): no GitHub search, no Claude, no gist, nothing installed. A
 * display asks nobody: its main does the work.
 */
let awaitingStart = !DISPLAY && !PAUSED && githubService.setupNeeded();
let tellStarted: () => void = () => undefined;
const started = new Promise<void>((resolve) => { tellStarted = resolve; });
/** What it answers meanwhile: who it is, Start, and its page's stream. */
const SETUP_LOCAL = new Set(['/api/peer', '/api/setup-start', '/api/setup-live', '/favicon.ico']);
const SETUP_PARTS: SetupPart[] = ['skills', 'vscode', 'hosts'];
function setupPart(name: string): SetupPart {
  const part = SETUP_PARTS.find((each) => each === name);
  if (!part) throw new Error(`"${name}" is not something the dashboard installs.`);
  return part;
}
/** Two main hosts met: this one stops working until the user picks one. */
function pauseFor(paused: Paused): void {
  pauses.write(paused);
  restartAs(`${paused.other} is a main host too: waiting for the user to pick one`);
}
/**
 * This main host found another over ssh (`alias`, or null when only the gist
 * can carry it): the pick goes into the gist, the other is told at once, and
 * this one pauses. Once: a meeting already under way is not started again.
 */
let meeting = false;
async function meet(other: string, alias: string | null, port: number): Promise<void> {
  if (meeting || restarting) return;
  meeting = true;
  await settingsSync.meet(other);
  if (alias) {
    await tell(alias, port, `/api/peer/meet?with=${encodeURIComponent(githubService.machine)}`).catch((err: Error) => {
      console.error(`${other} could not be told that ${githubService.machine} is a main host too (it reads the pick from the settings gist within 30 s) —`, err.message);
    });
  }
  pauseFor({ other, alias, port });
}
// The main became another machine's display: follow the new main, rather than show it through the old one.
if (mainLink) mainLink.onMoved = (main) => { if (main !== githubService.machine) void becomeDisplayOf(main); };
/**
 * The main's ports, held on this display's loopback too, so a port link on a page here opens what it names
 * (display-ports.ts). Where each opens is told to the main, which draws this display's pages with it.
 */
const displayPorts = DISPLAY && mainLink ? new DisplayPorts(DISPLAY.main, DISPLAY.alias, async (ports) => {
  const answer = await fetch(`http://127.0.0.1:${mainLink.dashboardPort}/api/peer/ports`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ viewer: githubService.machine, ports }),
  });
  if (!answer.ok) throw new Error(`${DISPLAY.main} answered ${answer.status}: ${await answer.text()}`);
}) : null;
if (mainLink && displayPorts) mainLink.onPorts = (ports) => displayPorts.want(ports);
/** The main's version, when the display knows it and it is not this machine's: then the display shows nothing of the main's. */
const otherMainVersion = (): string | null => {
  const version = mainLink?.status().version ?? null;
  return version && version !== VERSION ? version : null;
};
/** Requests passed to the main and not finished: cut when it stops answering, or a sleeping main holds them forever. */
const atMain = new Set<http.ClientRequest>();
/** The terminals views each browser holds open, per checkout host name (the row streams). */
const heldViews = new HeldViews();
if (mainLink) mainLink.onDown = () => { for (const upstream of atMain) upstream.destroy(new Error(`main host ${DISPLAY!.main} stopped answering`)); };
let restarting = false;
function restartAs(why: string): void {
  if (restarting) return;
  restarting = true;
  console.log(`restarting: ${why}`);
  setTimeout(() => process.exit(0), 300).unref();
}
/**
 * Another machine is the main host: this one becomes its display. Its link
 * goes by the ssh host that reaches the main's dashboard, when this machine
 * has one (`alias`, or what the host watch saw), or else it waits for the main
 * to hold the link onto it.
 */
async function becomeDisplayOf(main: string, way: { alias: string | null; port: number } | null = null): Promise<void> {
  const seen = peering.aliasOf(main);
  const found = way?.alias ? way : seen ? { alias: seen, port: peering.other(main)!.port } : null;
  peerLinks.write({ main, alias: found?.alias ?? null, port: found?.port ?? Number(PEER_PORT) });
  pauses.clear();
  restartAs(`${main} is the main host: ${githubService.machine} becomes its display`);
}
/** The main's links onto its displays that cannot reach it themselves (holdReverse), by alias. */
const reverses = new Map<string, () => void>();
/** The host watch said something new about another dashboard: hold the link of each display of this machine that has no way here. */
peering.onChange = () => {
  if (TWIN_SERVERS || DISPLAY) return;
  // Another main host in sight: the two meet, and the user picks.
  const other = peering.list().find(({ info }) => mainOf(info, githubService.machine));
  if (other) {
    void meet(other.info.name, other.alias, other.info.port);
    return;
  }
  const need = new Map(peering.list()
    .filter(({ info }) => info.main === githubService.machine && !info.connects.includes(githubService.machine))
    .map(({ info, alias }) => [alias, info.port]));
  for (const [alias, stop] of reverses) if (!need.has(alias)) { stop(); reverses.delete(alias); }
  for (const [alias, port] of need) if (!reverses.has(alias)) reverses.set(alias, holdReverse(alias, port, Number(PORT)));
};
/** This machine's name on the local network, once: the TV page's link in Settings. */
const LAN_NAME = await lanName();

/**
 * The row a request names, by its key. A key the service does not hold is a
 * stale page — a row that left the lists, or a restart under an open tab — and
 * the honest answer is to reload.
 */
/** What a `bad` sits next to, from its request: the place to name again in the next step, and the answer kept there. */
function badAt(req: http.IncomingMessage) {
  const given = (name: string): string | undefined => param(req, name) || undefined;
  const of = { id: given('id'), key: given('key'), url: given('url'), clonePath: given('clonePath'), session: given('session'), event: given('event'), plugin: given('plugin'), span: given('span') };
  const onPlugin = pluginAt(req);
  if (onPlugin) return { of, found: githubService.pluginBadOutput(onPlugin) };
  const item = of.key ? requireRow(req) : of.url ? githubService.rowOfUrl(of.url) : undefined;
  return { of, found: githubService.badOutput(of.id ? promptId(of.id) : undefined, item, of.session ? { addr: of.clonePath ?? '', id: of.session } : undefined, of.event ? githubService.event(of.event) : undefined) };
}

function requireRow(req: http.IncomingMessage): DashItem {
  // The checkout dialog sends its row in a header — see pickerGet.
  const header = req.headers['x-row-key'];
  const key = typeof header === 'string' ? decodeURIComponent(header) : param(req, 'key');
  const row = githubService.row(key);
  if (!row) throw new Error(`No row for key=${JSON.stringify(key)}. Reload the page.`);
  return row;
}

const rowCtx = (req: http.IncomingMessage, item: DashItem): RowCtx => ctxFor(item, requestQuery(req), githubService.vscode, columnLayoutFor(req).all());

/** Change the checkout of `item` to `branch`, or ask first what goes with the old one. */
async function changeBranch(req: http.IncomingMessage, res: http.ServerResponse, item: DashItem, branch: string): Promise<void> {
  const leave = leaveParam(req);
  // This machine only, as every terminals route.
  if (answersLeave(leave)) requireLocal(req);
  const open = await githubService.checkoutBranch(item, branch, leave);
  if (!open) return openCheckout(req, res, item._checkoutPath ?? '');
  // A terminal is open there, the agents wrote to their log, or it holds artifacts: nothing changed yet, and the dialog asks.
  return sendPatches(req, res, (patch) => {
    patch.patchElements(terminalsDialog(req, {
      addr: item._checkoutPath ?? '', list: { sessions: open.sessions, install: null },
      confirm: { ...open, key: rowCtx(req, item).key, branch, checkoutRow: true },
    }));
    signals(patch, { _coOpen: false, _termOpen: true, _leaveAsk: true });
  });
}

/** The lists of the period picked, on a page that is open: the picker, the Pull requests, Issues and Correspondence tabs. No reload, and nothing asked of GitHub. */
async function patchPeriod(patch: Patcher, req: http.IncomingMessage, triage: Triage): Promise<void> {
  patch.patchElements(periodPicker(triage.period(), requestQuery(req)));
  patchLists(patch, { model: await githubService.model(triage.period()), repoColors: githubService.repoColors, vscode: githubService.vscode, query: requestQuery(req), columnLayouts: columnLayoutFor(req).all() });
  patchCorrespondence(patch, await correspondenceView(req, triage));
}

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
    columnLayouts: columnLayoutFor(req).all(),
  };
}

/** The machines a page names: every one it knows, for their colours, and the connected ones' terminals and load now. */
function pageHostsFor(req: http.IncomingMessage): PageHosts {
  const hosts = hostsOf(req);
  return { hosts: githubService.sshHosts(hosts, configuredHosts(), viewerOf(req)), loads: githubService.hostLoads(hosts) };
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
    machines: githubService.machinesOf([...scan.cloneTargets, ...scan.clones.map((clone) => clone.path)]),
    query: ctx.query,
    vscode: githubService.vscode,
    checking: scan.quick,
    live: !TWIN_SERVERS,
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

/** The answer to a checkout that was made, whatever its branch: the page goes on to that checkout's terminals (the user, 2026-12-25). They answer this machine only, so another one's page draws itself anew. */
const openCheckout = (req: http.IncomingMessage, res: http.ServerResponse, addr: string) => (fromThisMachine(req)
  ? sendPatches(req, res, (patch) => {
    // Cleared first: the tray stays open (its links go to the browser), and the same address twice would move nothing.
    signals(patch, { _goTo: '' });
    signals(patch, { _goTo: href('/terminals', { clonePath: addr }, requestQuery(req)), _dialogOpen: false, _coOpen: false });
    // The question about the old branch's terminals was answered (changeBranch, /api/repo-sync).
    if (answersLeave(leaveParam(req))) { patch.patchElements(terminalDialogClosed()); signals(patch, { _termOpen: false, _termBusy: false }); }
  })
  : reloadPage(req, res));

function handlePost(req: http.IncomingMessage, res: http.ServerResponse, handler: (body: any) => unknown): void {
  const started = Date.now();
  console.log(`${logTime()} POST > ${req.url}`);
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
      // A press of a button, with how long it took: what the user waited on, and when, in the same log as its commands.
      console.log(`${logTime()} POST < ${Date.now() - started}ms ok ${req.url}`);
    } catch (err) {
      console.log(`${logTime()} POST < ${Date.now() - started}ms failed ${req.url}`);
      console.error(`${logTime()} ${req.url} failed:`, err);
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
 * What a display answers itself rather than its main: what is about THIS
 * machine — who the main host is, the waiting and update pages, VS Code here, the tray window's
 * size here. (`/public/` too: the same files on both, by the same version.)
 */
const DISPLAY_LOCAL = new Set(['/api/peer', '/api/display-live', '/api/display/become-main', '/api/display/install-update', '/api/open-vscode', '/api/tray-window']);
/** What a paused machine answers: who it is, the user's pick, and its page's stream. */
const PAUSED_LOCAL = new Set(['/api/peer', '/api/peer/meet', '/api/peer/picked', '/api/pick-main', '/api/paused-live']);

/**
 * Hand a display's request to its main, through the link (peer-link.ts), and
 * its answer back as it comes: method, headers and body untouched, so a
 * stream, a terminal and the main's own checks (requireOwnPage) all work
 * as they do there.
 */
/**
 * How long a display holds a page's GET while its main does not answer. A
 * restart (restart.sh restarts the main, then each display) is over in
 * seconds; sent to the waiting page instead, a terminals page went there and
 * back once per machine restarted. Longer, the waiting page says so.
 */
const HOLD_FOR_MAIN_MS = 20_000;

/** A GET the main did not take: forwarded once the link is up again, or the waiting page after HOLD_FOR_MAIN_MS. */
function holdForMain(req: http.IncomingMessage, res: http.ServerResponse, port: number): void {
  void mainLink!.whenUp(HOLD_FOR_MAIN_MS).then((up) => {
    // The page went meanwhile (a tab closed, a stream given up): nothing to answer.
    if (res.destroyed || res.writableEnded) return;
    if (up) toMain(req, res, port, true);
    else mainIsDown(req, res);
  });
}

/** `held`: already waited for the main once (holdForMain); a second failure goes to the waiting page. */
function toMain(req: http.IncomingMessage, res: http.ServerResponse, port: number, held = false): void {
  if (otherMainVersion()) { mainIsDown(req, res); return; }
  const hold = req.method === 'GET' && !held;
  if (!mainLink!.status().up) { if (hold) holdForMain(req, res, port); else mainIsDown(req, res); return; }
  let closed = false;
  const headers = { ...req.headers, 'x-ghd-viewer': githubService.machine };
  const upstream = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers }, (answer) => {
    res.writeHead(answer.statusCode ?? 502, answer.headers);
    answer.pipe(res);
    // Cut mid-answer (a stream, when the main goes away): the page reconnects, and lands on the waiting page.
    answer.on('aborted', () => { if (!closed) { mainLink!.failed(); res.destroy(); } });
  });
  upstream.on('error', () => {
    if (closed) return;
    mainLink!.failed();
    if (res.headersSent) res.destroy();
    else if (hold) holdForMain(req, res, port);
    else mainIsDown(req, res);
  });
  atMain.add(upstream);
  upstream.on('close', () => atMain.delete(upstream));
  res.on('close', () => { closed = true; upstream.destroy(); });
  // A GET has no body, and one forwarded after a hold was read to its end already: piped again, it would never end.
  if (req.method === 'GET') upstream.end();
  else req.pipe(upstream);
}

/** The main does not answer, or runs another version: a page gets the waiting or update page, a page's request a reload (which reaches it), anything else a 502. */
function mainIsDown(req: http.IncomingMessage, res: http.ServerResponse): void {
  const link = mainLink!.status();
  const theirs = otherMainVersion();
  if (req.headers.accept?.includes('text/html')) {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    const title = 'GitHub AI Dashboard';
    res.end(theirs
      ? otherVersionPage({ me: githubService.machine, main: DISPLAY!.main, mine: VERSION, theirs, query: requestQuery(req), title })
      : mainDownPage({ me: githubService.machine, main: DISPLAY!.main, ...link, query: requestQuery(req), title }));
  } else if (req.headers['datastar-request']) {
    void sendPatches(req, res, (patch) => signals(patch, { _reload: true }));
  } else {
    res.writeHead(502, { 'Content-Type': 'text/plain' });
    res.end(theirs ? `Main host ${DISPLAY!.main} runs dashboard ${theirs}, ${githubService.machine} ${VERSION}: update ${githubService.machine}.` : `Main host ${DISPLAY!.main} unreachable.`);
  }
}

/**
 * A clone address of the MAIN, as this display reaches the same checkout: the
 * main names it (`machine:path`); this machine's own is a path here, the
 * main's is through the alias the display holds the link by.
 */
async function displayAddr(mainAddr: string): Promise<string> {
  const answer = await fetch(`http://127.0.0.1:${mainLink!.dashboardPort}/api/peer/checkout-id?clonePath=${encodeURIComponent(mainAddr)}`);
  if (!answer.ok) throw new Error(`${DISPLAY!.main} could not say which checkout that is: ${await answer.text()}`);
  const { name, path } = parseCheckoutId(await answer.text());
  if (name === githubService.machine) return path;
  if (name === DISPLAY!.main && DISPLAY!.alias) return cloneAddr(DISPLAY!.alias, path);
  // The main holds the link, or the checkout is on a third machine: one of this machine's own ssh hosts may still be it.
  const { alias, failures } = await sshAliasNamed(name, new SshHosts(DATA_DIR).connected());
  if (alias) return cloneAddr(alias, path);
  throw new Error(`${githubService.machine} cannot open ${name}'s checkouts in VS Code: none of its ssh hosts is ${name}.${failures.length ? ` Not reached: ${failures.join('; ')}` : ''}`);
}

/**
 * What the server answers a device on the local network: the TV page, its
 * stream, and the two scripts it runs. GET only. Everything else — every
 * other page, every button — is this machine's alone.
 */
const NETWORK_PATHS = new Set(['/tv', '/api/tv-live', '/public/error-banner.ts', '/public/vendor/datastar-1.0.3.js']);

/** The checkout id (machine:path) an artifact's path starts with (artifactUrl), or null: no other route's first part decodes to one. */
function artifactCheckout(pathname: string): string | null {
  const id = fromPath(pathname.split('/')[1] ?? '');
  return /^[^:/]+:\//.test(id) ? id : null;
}

/** A checkout id, which any dashboard makes the same, as THIS one reaches the checkout. */
const addrOfId = (id: string): string => githubService.cloneAddr(githubService.addrOf(id));

/** `localhost:7777`: the dashboard as this machine's browser opens it. */
const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1)(:\d+)?$/;
/** `mac_3-popmenu_control.localhost:7777`: a terminals page's own host name. */
const TERMINALS_HOST = /^[a-z0-9_-]+\.localhost(:\d+)?$/;
/**
 * The name the browser asked for is one only this network can give: localhost, an address, a name with no dot, or one nobody can buy (`name.local`, a router's `name.lan`).
 * Any website can point a name of its own at 127.0.0.1: its page would then pass for this one, and a terminal is a shell (2026-12-25).
 */
const OWN_HOST = /^(?:[^.:[\]]+|(?:[^.:[\]]+\.)+(?:localhost|local|lan|internal|home\.arpa)|\d+\.\d+\.\d+\.\d+|\[[0-9a-f:.]+\])(?::\d+)?$/i;
const ownHost = (req: http.IncomingMessage): boolean => OWN_HOST.test(req.headers.host ?? '');

/**
 * Where a GET belongs, when not here. A terminals page at its checkout's host name:
 * Chrome holds at most six connections to one host, and a terminals tab holds
 * one for good, in the background too (its title turns red there), so a few
 * of them on one host left no connection for the keys typed in another. An
 * artifact at the same name: a report shows its checkout's terminals in a
 * frame, and Chrome lets only a frame of the page's own origin copy text. And
 * the dashboard back at plain localhost, where its own connections are.
 */
function movedTo(req: http.IncomingMessage, pathname: string): string | null {
  const host = req.headers.host ?? '';
  const port = /:\d+$/.exec(host)?.[0] ?? '';
  if (pathname === '/' && TERMINALS_HOST.test(host)) return `http://localhost${port}${req.url}`;
  // From plain localhost, or from another checkout's terminals page: a link there is relative, and stayed on that checkout's host.
  const checkout = artifactCheckout(pathname);
  if (!(pathname === '/terminals' || checkout) || !(LOCAL_HOST.test(host) || TERMINALS_HOST.test(host))) return null;
  const name = githubService.terminalsHostOf(checkout ? addrOfId(checkout) : githubService.cloneAddr(param(req, 'clonePath')));
  return name && `${name}${port}` !== host ? `http://${name}${port}${req.url}` : null;
}

function requireThisMachine(req: http.IncomingMessage, what: string): void {
  if (!fromThisMachine(req)) {
    throw new Error(`${what} are only served to the machine the dashboard runs on.`);
  }
}

/**
 * The request was not sent by another site's page: a browser names the page
 * that made it as its Origin. An artifact is not such a page: it is served
 * from this origin (the user, 2026-12-24), so its scripts can press any button here.
 */
/** A checkout as an artifact's path spells it (base64url of its id): what a report page sends. */
const fromPath = (segment: string): string => Buffer.from(segment, 'base64url').toString();

/** The chat of the decision report a request names, with its key. */
async function reportChatOf(req: http.IncomingMessage): Promise<ReportChatPage> {
  const [checkout, id, key] = [param(req, 'checkout'), param(req, 'id'), param(req, 'key')];
  return { checkout, id, key, ...await githubService.reportChat(fromPath(checkout), id, key), late: githubService.lateWords(fromPath(checkout), id, key), query: requestQuery(req) };
}

/** A decision report's streams come from a host name of its own (listen in report.html), so the page may read them from another origin: the report's key is the guard. */
const REPORT_STREAM = { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };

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
    // The path alone: a report's key is in the rest.
    console.error(`${reqUrl(req).pathname} failed:`, err);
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

// TWIN_SERVERS-only. `?test_update=behind|ahead|main` makes the version check return a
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
  main: { behind: 0, commits: [], main: { branch: 'my-colors', commits: ['e4f5a6b Speed up the Checkouts tab\nIts rows load one after another.', 'c7d8e9f Close reports with Esc'] } },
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
    checkouts: pageCheckoutsFor(req, hosts),
    attention: githubService.attention(hosts, todosOf(req)),
    unsent: githubService.unsent(),
    sshHosts: githubService.sshHosts(hosts, configuredHosts(), viewerOf(req)),
    hostLoads: githubService.hostLoads(hosts),
    skillHosts: githubService.skillDifferences(hosts),
    artifacts: githubService.artifactRows(hosts),
    activity: githubService.terminalActivity(hosts),
    now: Date.now(),
    columnWidths: columnWidthsFor(req).all(),
    columnLayouts: columnLayoutFor(req).all(),
    live: !TWIN_SERVERS,
    build: BUILD,
    triage: triage.state(),
    period,
    updateInfo: testUpdateInfo(req) ?? githubService.updateInfo,
    // The tab this browser had open last: the page is drawn open on it.
    tab: /(?:^|;\s*)tab=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '',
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
    res.writeHead(403, { 'Content-Type': 'text/plain' }).end(`Only ${githubService.machine} itself is served here. A TV on the network opens /tv.`);
    return;
  }
  if (!ownHost(req)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' }).end('This dashboard is not served under that name. Open it at localhost.');
    return;
  }
  // Every button on the page is a POST, and none of them asks who is pressing.
  if (req.method === 'POST') requireOwnPage(req);
  // A display answers only what is about this machine; the rest is the main's.
  if (mainLink && !DISPLAY_LOCAL.has(pathname) && !pathname.startsWith('/public/')) {
    toMain(req, res, mainLink.dashboardPort);
    return;
  }
  // A paused machine answers the user's pick and nothing else: no page of its own work, which it does not do.
  if (PAUSED && !PAUSED_LOCAL.has(pathname) && !pathname.startsWith('/public/')) {
    if (req.headers.accept?.includes('text/html')) {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(pickMainPage({ me: githubService.machine, other: PAUSED.other, query: requestQuery(req), title: 'GitHub AI Dashboard' }));
    } else if (req.headers['datastar-request']) void sendPatches(req, res, (patch) => signals(patch, { _reload: true }));
    else res.writeHead(409, { 'Content-Type': 'text/plain' }).end(`${githubService.machine} and ${PAUSED.other} are both main hosts: pick one on the dashboard's page.`);
    return;
  }

  // Not started yet: the setup page, whatever was opened, and Start.
  if (awaitingStart && !SETUP_LOCAL.has(pathname) && !pathname.startsWith('/public/')) {
    if (req.headers.accept?.includes('text/html')) res.writeHead(200, { 'Content-Type': 'text/html' }).end(setupPage({ query: requestQuery(req), title: 'GitHub AI Dashboard' }));
    else if (req.headers['datastar-request']) void sendPatches(req, res, (patch) => signals(patch, { _reload: true }));
    else res.writeHead(409, { 'Content-Type': 'text/plain' }).end('The dashboard is not started yet: press Start on its page.');
    return;
  }

  // A terminals page opens at its repo's own host name (terminalsHostOf), and the dashboard at plain localhost.
  const moved = req.method === 'GET' && !TWIN_SERVERS ? movedTo(req, pathname) : null;
  if (moved) {
    res.writeHead(302, { Location: moved }).end();
  } else if (pathname === '/' && req.method === 'GET') {
    handleGet(req, res, () => renderDashboard(req));
    // Opened or reloaded: GitHub is searched again, and what is new reaches the page over its stream. An A/B page must go quiet.
    if (!TWIN_SERVERS) void githubService.searchAgain();
  } else if (pathname === '/favicon.ico') {
    // A browser asks for it on every page that names no icon.
    res.writeHead(204, { 'Cache-Control': 'max-age=86400' }).end();
  } else if (pathname === '/api/ai-row' && req.method === 'GET') {
    // One row's verdict, asked for by the row itself the first time it scrolls
    // into view. Answered from the service's last sweep when it has one, judged
    // now when it does not — and either way the page gets the same cells.
    const item = requireRow(req);
    const triage = triageFor(req);
    // The tray says a PR's place in its stack after the title: the title drawn again says it too.
    const ctx: RowCtx = { ...rowCtx(req, item), ...(param(req, 'view') === 'tray' && { stack: githubService.stackPlaces(triage.period())[item.html_url] }) };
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
      const at = { key: given('key'), url: given('url'), clonePath: given('clonePath'), session: given('session'), event: given('event') };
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
    // A `bad` next to a gear: the answer as it was given, and "what's wrong?".
    // Its prompt quotes what the gear's own does: a terminal's screen, a checkout's terminals.
    requireLocal(req);
    const { of, found } = badAt(req);
    sendPatches(req, res, (patch) => {
      signals(patch, { _badWhy: '', _promptOpen: true });
      patch.patchElements(badAsk(of, found.output.title, found.output.label, found.output.text, found.at, requestQuery(req)));
    });
  } else if (pathname === '/api/bad-rule' && req.method === 'POST') {
    // What the user said is wrong, as a rule with a BAD and a GOOD example, up for approval.
    requireLocal(req);
    handlePost(req, res, (data) => {
      const { found } = badAt(req);
      if (found.at !== undefined && String(found.at) !== param(req, 'at')) throw new Error('A newer answer came since this dialog opened. Close it and press "bad" again.');
      const why = data._badWhy;
      if (typeof why !== 'string') throw new Error('No "what\'s wrong" in the request.');
      return sendPatches(req, res, async (patch) => {
        const { guesser, rule } = await githubService.badRule(found.output, why, (picked) => patch.patchElements(badPending(found.output.title, picked.model)));
        // The draft first: the editor binds to it the moment it is on the page.
        signals(patch, { _badRule: rule });
        patch.patchElements(badDialog(found.id, found.output.title, guesser, requestQuery(req)));
      });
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
      let sentLoad = '';
      let since = Date.now();
      let sentUnsent = '';
      while (open) {
        const view = trayView(req);
        const html = trayLive(view);
        if (html !== sent) patch.patchElements(html);
        sent = html;
        // What failed setting up the coding agents, to the error popup, once.
        const now = Date.now();
        for (const failure of githubService.agentSetupFailedSince(since)) signals(patch, { _streamError: failure });
        // The user's answers that reached no agent, until they do.
        const unsent = unsentAnswers(githubService.unsent(), requestQuery(req));
        if (unsent !== sentUnsent) patch.patchElements(unsent);
        sentUnsent = unsent;
        since = now;
        // The icon next to each tmux button follows the terminals, between two redraws of the lists as well.
        const activity = JSON.stringify(terminalActivitySignals(view.activity));
        if (activity !== sentActivity) patch.patchSignals(activity);
        sentActivity = activity;
        // Each machine's terminals and load, in the checkout dialogs.
        const load = JSON.stringify(hostLoadSignals(view.pageHosts.loads));
        if (load !== sentLoad) patch.patchSignals(load);
        sentLoad = load;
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
      let sentUnsent = '';
      let sentActivity = '';
      let sentLoad = '';
      let sentWidths = '';
      let sentAttention = '';
      const layoutsAtStart = JSON.stringify(columnLayoutFor(req).all());
      let sentPeriod = triageFor(req).period();
      let sentHidden = JSON.stringify(hiddenFor(req).list());
      while (open) {
        const hosts = hostsOf(req);
        // Column widths dragged on another page, or come down from the settings gist.
        const widths = columnWidthStyle(columnWidthsFor(req).all());
        if (sentWidths && widths !== sentWidths) patch.patchElements(widths);
        // Columns laid out anew, from this page's right-click menu or another's, or from the settings gist: every
        // table and every row's cells change, so the page loads again rather than be patched row by row.
        // Held open until the page goes: a stream that ends first reads as a lost connection there.
        if (JSON.stringify(columnLayoutFor(req).all()) !== layoutsAtStart) {
          signals(patch, { _reload: true });
          await new Promise((resolve) => { req.on('close', resolve); });
          return;
        }
        sentWidths = widths;
        const now = Date.now();
        const activity = JSON.stringify(terminalActivitySignals(githubService.terminalActivity(hosts)));
        if (activity !== sentActivity) patch.patchSignals(activity);
        sentActivity = activity;
        // Each machine's terminals and load: the hosts dialog and the checkout dialogs.
        const load = JSON.stringify(hostLoadSignals(githubService.hostLoads(hosts)));
        if (load !== sentLoad) patch.patchSignals(load);
        sentLoad = load;
        // The heading's "require action" button and its list, as statuses turn red and green.
        // What could not be installed or taken out, to the error popup.
        for (const failure of githubService.agentSetupFailedSince(since)) signals(patch, { _streamError: failure });
        // The user's answers that reached no agent, until they do.
        const unsent = unsentAnswers(githubService.unsent(), requestQuery(req));
        if (unsent !== sentUnsent) patch.patchElements(unsent);
        sentUnsent = unsent;
        const attended = githubService.attention(hosts, todosOf(req));
        const attention = attentionView(attended, requestQuery(req));
        // With the nav's "focus on projects", whose count follows the same checks.
        if (attention !== sentAttention) patch.patchElements(`${attention}${navFocus(attended.focus)}`);
        sentAttention = attention;
        const triage = triageFor(req);
        for (const row of githubService.restatedSince(since, triage.period(), hosts)) patchStatus(patch, row, rowCtx(req, row));
        // GitHub was searched again: the time in the bar, and the lists whole when a row joined or left them.
        if (githubService.fetchedAt && githubService.fetchedAt > since) patch.patchElements(updatedAt(githubService.fetchedAt));
        const moved = githubService.listsMovedSince(since);
        // Another period picked, here or on another page: the lists of that one, in place.
        const repicked = triage.period() !== sentPeriod;
        sentPeriod = triage.period();
        if (moved || repicked) await patchPeriod(patch, req, triage);
        // Verdicts that landed since — the sweep's, a refresh's — on the rows this page shows.
        const judged = githubService.judgedSince(since, triage.period(), hosts);
        const hidden = { ...triage.archived(), ...triage.unimportant() };
        for (const row of judged) if (rowKindOf(row) !== 'Correspondence' || !hidden[row.html_url]) patchVerdict(patch, row, rowCtx(req, row));
        // A row the AI just judged trivial has to disappear from this page.
        if (triage.hideTrivial(judged)) patchCorrespondence(patch, await correspondenceView(req, triage));
        const attached = githubService.artifactsChangedSince(since, hosts);
        const artifacts = attached.length ? githubService.artifactRows(hosts) : [];
        for (const addr of attached) patch.patchElements(fitCell({ layouts: columnLayoutFor(req).all() }, 'Checkout', 'artifacts-col', artifactsCell(artifacts.filter((row) => row.addr === addr), requestQuery(req), addr)));
        // An answered question is an artifact too: its column is drawn from the same rows.
        for (const addr of attached) patch.patchElements(fitCell({ layouts: columnLayoutFor(req).all() }, 'Checkout', 'questions-col', questionsCell(artifacts.filter((row) => row.addr === addr), requestQuery(req), addr)));
        // A plugin's tab changed: its panel again, whole. (One that appeared after this page was drawn shows on the next load.)
        if (githubService.pluginTabsChangedSince(since)) for (const view of pluginTabsFor(req)) patch.patchElements(pluginPanel(view, now, requestQuery(req)));
        // A checkout appeared, went away or changed branch, here or on a host — or was hidden or unhidden, from
        // this page or the tray: the Checkouts tab again, whole.
        const hiddenNow = JSON.stringify(hiddenFor(req).list());
        const hiddenMoved = hiddenNow !== sentHidden;
        sentHidden = hiddenNow;
        if (githubService.checkoutsChangedSince(since) || hiddenMoved) {
          patchCheckouts(patch, {
            checkouts: pageCheckoutsFor(req, hosts), artifacts: githubService.artifactRows(hosts),
            sshHosts: githubService.sshHosts(hosts, configuredHosts(), viewerOf(req)), repoColors: githubService.repoColors, vscode: githubService.vscode, query: requestQuery(req),
            columnLayouts: columnLayoutFor(req).all(),
          });
        }
        since = now;
        await new Promise((resolve) => { setTimeout(resolve, LIVE_MS); });
      }
    });
  } else if (pathname === '/api/display-live' && req.method === 'GET') {
    // A display's waiting page: the retry count as it moves, and a reload once the main answers.
    sendPatches(req, res, async (patch) => {
      // No longer a display (it became main, and restarted): the page is this machine's own now.
      if (!mainLink) { signals(patch, { _reload: true }); return; }
      let open = true;
      req.on('close', () => { open = false; });
      let sent = '';
      while (open) {
        const link = mainLink.status();
        const theirs = otherMainVersion();
        if (link.up && !theirs) { signals(patch, { _reload: true }); return; }
        const html = theirs
          ? otherVersion({ me: githubService.machine, main: DISPLAY!.main, mine: VERSION, theirs, query: requestQuery(req) })
          : mainDown({ me: githubService.machine, main: DISPLAY!.main, ...link, query: requestQuery(req) });
        if (html !== sent) patch.patchElements(html);
        sent = html;
        await new Promise((resolve) => { setTimeout(resolve, LIVE_MS); });
      }
    });
  } else if (pathname === '/api/display/become-main' && req.method === 'POST') {
    // A display becomes the main host, only while its main does not answer: every setting from the gist, the gist names it,
    // and it does the work. Should the old main come back, the two meet in the settings gist and the user picks one.
    handlePost(req, res, async () => {
      if (!DISPLAY) throw new Error(`${githubService.machine} is the main host already.`);
      if (mainLink!.status().up) throw new Error(`${DISPLAY.main} answers: it stays the main host.`);
      await settingsSync.takeOver();
      peerLinks.clear();
      restartAs(`the user made ${githubService.machine} the main host`);
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/pick-main' && req.method === 'POST') {
    // Two main hosts met, and the user picked one: the gist names it; this machine works if it is the one, else shows it.
    handlePost(req, res, async () => {
      if (!PAUSED) throw new Error(`${githubService.machine} is not waiting for a pick.`);
      const main = param(req, 'main');
      if (main !== githubService.machine && main !== PAUSED.other) throw new Error(`${main} is not one of the two main hosts.`);
      await settingsSync.decide(main);
      // The other paused machine reads the pick now rather than at its next look at the gist.
      if (PAUSED.alias) {
        await tell(PAUSED.alias, PAUSED.port, '/api/peer/picked').catch((err: Error) => {
          console.error(`${PAUSED.other} could not be told of the pick (it reads it from the settings gist within 30 s) —`, err.message);
        });
      }
      if (main === githubService.machine) { pauses.clear(); restartAs(`the user picked ${githubService.machine} as the main host`); }
      else await becomeDisplayOf(main, PAUSED);
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/peer/ports' && req.method === 'POST') {
    // A display says where it holds each of this machine's ports (display-ports.ts): its pages link there.
    handleRaw(req, res, async () => {
      requireThisMachine(req, 'Display ports');
      const { viewer, ports } = JSON.parse((await bodyOf(req)).toString('utf8')) as { viewer: string; ports: DisplayPort[] };
      githubService.displayPortsSaid(viewer, ports);
      res.writeHead(204).end();
    });
  } else if (pathname === '/api/peer/meet' && req.method === 'POST') {
    // Another main host found this one over ssh, and wrote the pick into the gist: this one pauses too.
    handleRaw(req, res, async () => {
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end(githubService.machine);
      if (!TWIN_SERVERS && !DISPLAY && !PAUSED) pauseFor({ other: param(req, 'with'), alias: peering.aliasOf(param(req, 'with')), port: peering.other(param(req, 'with'))?.port ?? Number(PEER_PORT) });
    });
  } else if (pathname === '/api/peer/picked' && req.method === 'POST') {
    // The user picked on the other machine's page: read the pick now.
    handleRaw(req, res, async () => {
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end(githubService.machine);
      askPick?.();
    });
  } else if (pathname === '/api/paused-live' && req.method === 'GET') {
    // A paused machine's page: held open while it waits; the restart that ends the wait ends the stream, and the page,
    // reconnecting, reloads into whatever this machine is now.
    sendPatches(req, res, async (patch) => {
      if (!PAUSED) { signals(patch, { _reload: true }); return; }
      await new Promise((resolve) => { req.on('close', resolve); });
    });
  } else if (pathname === '/api/display/install-update' && req.method === 'POST') {
    // A display on another version than its main's: its own update, the one thing it runs.
    handlePost(req, res, async () => {
      await githubService.installUpdate();
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/peer/checkout-id' && req.method === 'GET') {
    // A display asking which checkout one of this machine's clone addresses is (its VS Code button).
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(githubService.checkoutId(param(req, 'clonePath')));
  } else if (pathname === '/api/peer' && req.method === 'GET') {
    // The dashboard on another machine asking about this one: its host watch, run here over ssh, so from this machine.
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(peering.info()));
  } else if (pathname === '/api/notifications' && req.method === 'GET') {
    // The tray app's poll (tray/main.mjs): the unread notifications that
    // happened since it started. JSON and not a patch, because the reader is not a page.
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(notificationsJson(githubService.popups(Number(param(req, 'since')), eventSettingsFor(req).kinds())));
  } else if (pathname === '/api/prompt-version' && req.method === 'GET') {
    // A click in a prompt's history: put that version's text in the editor.
    // Nothing is saved; saving it is what restores it.
    sendPatches(req, res, (patch) => {
      const id = promptId(param(req, 'id'));
      const n = Number(param(req, 'n'));
      const version = prompts.versions(id).find((entry) => entry.n === n);
      if (!version) throw new Error(`Prompt ${id} has no version ${n}.`);
      signals(patch, { _prompt: { [id]: version.text }, _promptViewing: { [id]: n } });
      patch.patchElements(promptPreview(id, version.text));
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
  } else if (pathname === '/api/prompt-preview' && req.method === 'POST') {
    // The draft as markdown renders it, beside the textarea: posted as it is typed. Nothing is saved.
    handlePost(req, res, (data) => {
      const id = promptId(param(req, 'id'));
      const text = data._prompt?.[id];
      if (typeof text !== 'string') throw new Error(`No text for prompt ${id} in the request.`);
      return sendPatches(req, res, (patch) => { patch.patchElements(promptPreview(id, text)); });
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
  } else if (pathname === '/api/terminal-keys' && req.method === 'POST') {
    // The tray's Settings switch. Terminals opened from now on take it; an open one keeps what it was drawn with.
    handlePost(req, res, () => {
      terminalKeysFor(req).set(param(req, 'on') === '1');
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/unsent/close' && req.method === 'POST') {
    // The user closed the line of an answer that was not sent.
    handlePost(req, res, () => {
      githubService.dismissUnsent(param(req, 'id'));
      return sendPatches(req, res, (patch) => { patch.patchElements(unsentAnswers(githubService.unsent(), requestQuery(req))); });
    });
  } else if (pathname === '/api/agent-setup' && req.method === 'POST') {
    // What the dashboard installs: one of the three ticks in the tray's Settings.
    handlePost(req, res, () => {
      githubService.setAgentSetup(setupPart(param(req, 'part')), param(req, 'on') === '1');
      return sendPatches(req, res, (patch) => { patch.patchElements(agentSetupSetting(githubService.agentSetupView(), requestQuery(req))); });
    });
  } else if (pathname === '/api/setup-start' && req.method === 'POST') {
    // Start, on the setup page: from here on the dashboard works. Pressed again in another tab, it only reloads that page.
    handlePost(req, res, () => {
      if (awaitingStart) {
        githubService.agreeToSetup({ skills: param(req, 'skills') === '1', vscode: param(req, 'vscode') === '1', hosts: param(req, 'hosts') === '1' });
        awaitingStart = false;
        void workAsMain();
        tellStarted();
      }
      return reloadPage(req, res);
    });
  } else if (pathname === '/api/setup-live' && req.method === 'GET') {
    // The setup page's stream: held until Start is pressed, here or in another tab.
    sendPatches(req, res, async (patch) => {
      await Promise.race([started, new Promise((resolve) => { req.on('close', resolve); })]);
      signals(patch, { _reload: true });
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
      await githubService.refreshNow();
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/column-widths' && req.method === 'POST') {
    // A column heading's edge was dragged: every column of that table, in percent of it.
    handlePost(req, res, (body: { widths: Record<string, number> }) => {
      const widths = columnWidthsFor(req);
      widths.set(param(req, 'table'), body.widths);
      return sendPatches(req, res, (patch) => { patch.patchElements(columnWidthStyle(widths.all())); });
    });
  } else if (pathname === '/api/columns-menu' && req.method === 'GET') {
    // A right-click on a table's headings: its kind's columns. Or the menu opening again on a page that loaded after a change made from it.
    const kind = param(req, 'kind') || String(req.headers['x-columns-kind'] ?? '');
    const layouts = columnLayoutFor(req).all();
    if (!(kind in layouts)) throw new Error(`Not a kind of row: ${kind}`);
    sendPatches(req, res, (patch) => { patch.patchElements(columnsMenu(kind as RowKind, layouts[kind as RowKind], requestQuery(req))); });
  } else if (pathname === '/api/columns' && req.method === 'POST') {
    // The menu's checkbox (`toggle`), a drop (`move`, the dragged column in a header) or a link (`join`). Every page
    // with rows lays them out again: this one and the dashboards load anew (their streams), the tray redraws its lists.
    handlePost(req, res, () => {
      const store = columnLayoutFor(req);
      const kind = param(req, 'kind');
      const op = param(req, 'op');
      if (op === 'toggle') store.toggle(kind, param(req, 'col'));
      else if (op === 'join') store.join(kind, param(req, 'col'));
      else if (op === 'move') store.move(kind, String(req.headers['x-column'] ?? ''), param(req, 'before'));
      else throw new Error(`Not a change of columns: ${op}`);
      return sendPatches(req, res, (patch) => { signals(patch, { _reload: true }); });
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
      return sendPatches(req, res, (patch) => { patch.patchElements(todoAnswer(req)); });
    });
  } else if (pathname === '/api/todo-remove' && req.method === 'POST') {
    // The × on a checklist item: it is taken off that checkout's checklist, default items too.
    handlePost(req, res, () => {
      githubService.removeItem(param(req, 'subject'), param(req, 'title'));
      return sendPatches(req, res, (patch) => { patch.patchElements(todoAnswer(req)); });
    });
  } else if (pathname === '/api/todo-rename' && req.method === 'POST') {
    // An item's text, clicked and changed in place.
    handlePost(req, res, (data) => {
      const field = param(req, 'field');
      const typed = (data._todoName as Record<string, unknown> | undefined)?.[field];
      if (typeof typed !== 'string') throw new Error(`No TODO item in the request (field ${field}).`);
      githubService.renameItem(param(req, 'subject'), param(req, 'from'), typed);
      return sendPatches(req, res, (patch) => { patch.patchElements(todoAnswer(req)); });
    });
  } else if (pathname === '/api/todo-add' && req.method === 'POST') {
    // An item typed under a TODO: it joins the end of that checkout's checklist, and the box is emptied.
    handlePost(req, res, (data) => {
      const field = param(req, 'field');
      const typed = (data._todoNew as Record<string, unknown> | undefined)?.[field];
      if (typeof typed !== 'string') throw new Error(`No TODO item in the request (field ${field}).`);
      githubService.addItem(param(req, 'subject'), typed);
      return sendPatches(req, res, (patch) => { signals(patch, { _todoNew: { [field]: '' } }); patch.patchElements(todoAnswer(req)); });
    });
  } else if (pathname === '/api/todo-checkout' && req.method === 'POST') {
    // A review request's "checkout to": its branch goes into the free clone the TODO named, and the in-depth judge starts there.
    handlePost(req, res, async () => {
      await githubService.checkoutForTodo(param(req, 'subject'), githubService.cloneAddr(param(req, 'to')));
      return sendPatches(req, res, (patch) => { patch.patchElements(trayLive(trayView(req))); });
    });
  } else if (pathname === '/api/idle-checkout' && req.method === 'POST') {
    // The heading's offer when nothing requires action: a PR waiting on me, checked out on a machine with no terminal open.
    handlePost(req, res, async () => {
      await githubService.checkoutForTodo(param(req, 'subject'), githubService.cloneAddr(param(req, 'to')));
      return sendPatches(req, res, (patch) => { patch.patchElements(attentionView(githubService.attention(hostsOf(req), todosOf(req)), requestQuery(req))); });
    });
  } else if (pathname === '/api/focus' && req.method === 'POST') {
    // A project checked or unchecked in "focus on projects", or all watched again: Pending Decisions follows,
    // and the dashboard's rows once its dialog closes (_focusMoved: the page reloads then).
    handlePost(req, res, () => {
      githubService.setFocus(param(req, 'all') === '1' ? null : param(req, 'repo'), param(req, 'on') === '1', hostsOf(req));
      // From the tray's TODO: its button, its dialog and its list, again. The dashboard pages follow through their streams.
      if (param(req, 'page') === 'tray') return sendPatches(req, res, (patch) => { patch.patchElements(trayLive(trayView(req))); });
      const attended = githubService.attention(hostsOf(req), todosOf(req));
      // The nav's button too, whose count follows the checks: a terminals page has no nav, and Datastar only warns of it there.
      return sendPatches(req, res, (patch) => {
        patch.patchElements(`${attentionView(attended, requestQuery(req))}${navFocus(attended.focus)}`);
        signals(patch, { _focusMoved: true });
      });
    });
  } else if (pathname === '/api/voice' && req.method === 'POST') {
    // The heading's speaker: checkouts that turn red said out loud on this machine, or muted.
    handlePost(req, res, () => {
      githubService.voice.set(param(req, 'on') === '1');
      return sendPatches(req, res, (patch) => { patch.patchElements(attentionView(githubService.attention(hostsOf(req), todosOf(req)), requestQuery(req))); });
    });
  } else if (pathname === '/api/todo-manual-done' && req.method === 'POST') {
    // A step done by hand ticked: "Review PR manually", "Reply to @…" and the like.
    handlePost(req, res, () => {
      githubService.finishManual(param(req, 'subject'), param(req, 'title'));
      return sendPatches(req, res, (patch) => { patch.patchElements(todoAnswer(req)); });
    });
  } else if (pathname === '/api/todo-undone' && req.method === 'POST') {
    // A ticked step unticked: open again, and the AI may not tick it back.
    handlePost(req, res, () => {
      githubService.reopen(param(req, 'subject'), param(req, 'title'));
      return sendPatches(req, res, (patch) => { patch.patchElements(todoAnswer(req)); });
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
      // The row names its clone address; the list keeps the checkout id, which every dashboard reads the same.
      if (pathname === '/api/checkout-hide') hidden.hide(githubService.checkoutId(param(req, 'clonePath')));
      else hidden.unhide(param(req, 'id'));
      return sendPatches(req, res, (patch) => {
        if (pathname === '/api/checkout-unhide') { patch.patchElements(trayLive(trayView(req))); return; }
        const hosts = hostsOf(req);
        patchCheckouts(patch, {
          checkouts: pageCheckoutsFor(req, hosts), artifacts: githubService.artifactRows(hosts),
          sshHosts: githubService.sshHosts(hosts, configuredHosts(), viewerOf(req)), repoColors: githubService.repoColors, vscode: githubService.vscode, query: requestQuery(req),
            columnLayouts: columnLayoutFor(req).all(),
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
      const key = param(req, 'key');
      githubService.markRead(key ? { key } : { upTo: Number(param(req, 'upTo')) });
      return sendPatches(req, res, (patch) => { patch.patchElements(trayLive(trayView(req))); });
    });
  } else if (pathname === '/terminals' && req.method === 'GET') {
    // A checkout's terminals page: what a row's tmux link opens. Empty; it asks /api/terminals.
    requireLocal(req);
    handleGet(req, res, async () => buildTerminalsPageHtml({
      clonePath: param(req, 'clonePath'), tabTitle: terminalsTabTitle(githubService.checkoutOf(githubService.cloneAddr(param(req, 'clonePath'))), githubService.projectOf(githubService.cloneAddr(param(req, 'clonePath')))),
      tabStatus: tabStatus(githubService.checkoutOf(githubService.cloneAddr(param(req, 'clonePath')))), columnWidths: columnWidthsFor(req).all(), activity: githubService.terminalActivity(hostsOf(req)), pageHosts: pageHostsFor(req), query: requestQuery(req),
      start: param(req, 'start') !== '0', rowOnly: param(req, 'row') === '1',
    }));
  } else if (pathname === '/api/pick-state' && req.method === 'GET') {
    // A decision report's page. Without the report's key, nothing.
    // A stream: its state now, then each change, so the page turns read-only the moment its agent stops waiting.
    handleRaw(req, res, async () => {
      // Open across a restart: its decision is known once the artifacts were read again.
      await githubService.artifactsReady();
      let open = false;
      const stop = githubService.watchPickState(fromPath(param(req, 'checkout')), param(req, 'id'), param(req, 'key'), (state) => {
        if (!open) { res.writeHead(200, REPORT_STREAM); open = true; }
        const others = state.others.map((other) => ({ ...other, path: artifactUrl(other.checkout, other.id, other.open) }));
        res.write(`data: ${JSON.stringify({ ...state, others, allDecisions: decisionsShownFor(req).all() })}\n\n`);
      });
      req.on('close', stop);
    });
  } else if (pathname === '/api/pick-next' && req.method === 'GET') {
    // An answered decision page waits here for its checkout's next question: one event with its address, then the end.
    handleRaw(req, res, async () => {
      // Open across a restart: its decision is known once the artifacts were read again.
      await githubService.artifactsReady();
      const checkout = fromPath(param(req, 'checkout')), id = param(req, 'id'), key = param(req, 'key');
      githubService.pickState(checkout, id, key); // throws on an unknown report or key, while an error status can still be sent
      // Headers first: a next question already waiting is sent at once.
      res.writeHead(200, REPORT_STREAM);
      const stop = githubService.waitNextAsk(checkout, id, key, param(req, 'own') === '1', (next) => {
        res.end(`data: ${JSON.stringify({ path: artifactUrl(next.checkout, next.id, next.open) })}\n\n`);
      });
      req.on('close', stop);
    });
  } else if (pathname === '/api/next-decision' && req.method === 'GET') {
    // Next: another checkout's decision, the one the user touched last first; null when none waits.
    handleRaw(req, res, async () => {
      await githubService.artifactsReady();
      const next = githubService.nextDecision(fromPath(param(req, 'checkout')), param(req, 'id'), param(req, 'key'));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify(next && { path: artifactUrl(next.checkout, next.id, next.open) }));
    });
  } else if (pathname === '/report-chat' && req.method === 'GET') {
    // A decision report's "Chat about it", in a frame on the report: the question view, with the report's earlier words and answers.
    handleGet(req, res, async () => {
      await githubService.artifactsReady();
      return reportChatPage(await reportChatOf(req), githubService.unsentFiles(fromPath(param(req, 'checkout')), param(req, 'id'), param(req, 'key')));
    });
  } else if (pathname === '/api/report-chat' && req.method === 'GET') {
    // The same chat, open: drawn again in place once its report heard that something was said.
    sendPatches(req, res, async (patch) => {
      await githubService.artifactsReady();
      const chat = await reportChatOf(req);
      patch.patchElements(reportChatThread(chat));
      patch.patchElements(reportChatLate(chat.late));
    });
  } else if (pathname === '/api/report-chat' && req.method === 'POST') {
    // Words typed in a report's chat: the decision answered with them, and the report around the frame told.
    handlePost(req, res, async (body) => {
      const words = String(body._chatWords ?? '');
      const files = (body._chatFiles ?? []) as ChatFile[];
      if (!words.trim() && !files.length) throw new Error('Nothing typed.');
      await githubService.artifactsReady();
      await githubService.say(fromPath(param(req, 'checkout')), param(req, 'id'), param(req, 'key'), words, files);
      githubService.keepUnsentFiles(fromPath(param(req, 'checkout')), param(req, 'id'), param(req, 'key'), []);
      const late = githubService.lateWords(fromPath(param(req, 'checkout')), param(req, 'id'), param(req, 'key'));
      // Its machine cannot be reached: the chat there cannot be read either, and stays as it is drawn.
      await sendPatches(req, res, async (patch) => { patch.patchElements(late.words.length ? reportChatLate(late) : reportChatThread(await reportChatOf(req))); patch.patchElements(reportChatSent()); signals(patch, { _chatWords: '', _chatFiles: [] }); });
    });
  } else if (pathname === '/api/chat-files' && req.method === 'POST') {
    // Files put in a report's chat and not sent yet: kept here, so a page loaded again still has them.
    handlePost(req, res, async (body) => {
      await githubService.artifactsReady();
      githubService.keepUnsentFiles(fromPath(param(req, 'checkout')), param(req, 'id'), param(req, 'key'), body._chatFiles as ChatFile[]);
      await sendPatches(req, res);
    });
  } else if (pathname === '/api/decisions-shown' && req.method === 'POST') {
    // A decision page's "Other decisions": of every checkout, or of its own only.
    handleRaw(req, res, async () => {
      decisionsShownFor(req).set(JSON.parse((await bodyOf(req)).toString('utf8')).all);
      res.writeHead(204).end();
    });
  } else if (pathname === '/api/player') {
    // A report's screencast player: how it was last set, in whichever checkout's report, and a new setting of it.
    handleRaw(req, res, async () => {
      if (req.method === 'POST') playerFor(req).set(JSON.parse((await bodyOf(req)).toString('utf8')));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(playerFor(req).last()));
    });
  } else if (pathname === '/api/pick' && req.method === 'POST') {
    // The report's key in it is what lets it in.
    handleRaw(req, res, async () => {
      const data = JSON.parse((await bodyOf(req)).toString('utf8')) as Record<string, unknown>;
      await githubService.artifactsReady();
      const report = [fromPath(String(data.checkout ?? '')), String(data.id ?? ''), String(data.key ?? '')] as const;
      await githubService.pick(...report, String(data.pick ?? ''), String(data.note ?? ''));
      // Its state after the pick: the page must know at once whether to wait for the agent, and its state stream may be later.
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(githubService.pickState(...report)));
    });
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
      const mistake = githubService.vsCodeSettingsMistake();
      if (mistake) patchError(patch, mistake);
      // Naming asks claude, which takes seconds: the dialog is up first, and
      // the names follow on the same response.
      if (list.sessions.length && await tmux.namePlaceholders(addr)) patch.patchElements(terminalsDialog(req, { addr, list: await githubService.terminals(addr, false), tabTitle: githubService.tabTitleOffer() }));
    }));
  } else if (pathname === '/api/question' && req.method === 'GET') {
    // A click on a question: its thread, in a dialog of the page. Opening an answer is time on the checkout's work.
    sendPatches(req, res, async (patch) => {
      const addr = githubService.cloneAddr(githubService.addrOf(param(req, 'checkout')));
      const thread = await githubService.threadOf(addr, param(req, 'id'));
      if (!thread.row.artifact.unanswered) githubService.noteActive(addr, 'artifact', thread.row.artifact.id);
      patch.patchElements(answerDialog(thread, requestQuery(req), !TWIN_SERVERS));
      signals(patch, { _qOpen: true, _qReply: '', _qFiles: [] });
    });
  } else if (pathname === '/api/task' && req.method === 'GET') {
    // A click on a task among the questions: its status line and the user's message, in the same dialog.
    sendPatches(req, res, async (patch) => {
      const addr = githubService.cloneAddr(githubService.addrOf(param(req, 'checkout')));
      patch.patchElements(taskDialog(githubService.taskOf(addr, param(req, 'terminal'), param(req, 'task'), param(req, 'asked'))));
      signals(patch, { _qOpen: true });
    });
  } else if (pathname === '/api/question-live' && req.method === 'GET') {
    // Held open by the spinner of a thread that waits for its agent, on whichever page shows it: the thread again on connect and
    // with each answer, the one still being written with each line of it. The one without a spinner ends this. After a restart
    // it waits for the thread's machine to be read.
    sendPatches(req, res, async (patch) => {
      let open = true, sent = '';
      let writing: Writing | null = null, news = false, thread: QuestionThread | undefined;
      let wake = (): void => {}, stop = (): void => {};
      req.on('close', () => { open = false; stop(); wake(); });
      while (open) {
        const addr = githubService.cloneAddr(githubService.addrOf(param(req, 'checkout')));
        const mark = githubService.threadMark(addr, param(req, 'id'));
        if (mark && !sent && open) stop = githubService.followThread(addr, param(req, 'id'), (text) => { writing = text; news = true; wake(); });
        if (mark && (mark !== sent || news)) {
          news = false;
          if (mark !== sent) thread = await githubService.threadOf(addr, param(req, 'id'));
          sent = mark;
          // Opened before its first answer, by the question's own id: the answer brings the box to reply in, so the whole dialog.
          const { artifact } = thread!.row;
          if (!artifact.unanswered && artifact.questionId === param(req, 'id')) patch.patchElements(answerDialog(thread!, requestQuery(req), true));
          else patch.patchElements(threadPatch(githubService.withWriting(thread!, writing), requestQuery(req)));
        }
        if (open && !news) await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, LIVE_MS); });
      }
    });
  } else if (pathname === '/api/question-reply' && req.method === 'POST') {
    // The user's reply in a question's thread: to the agent that answered, and the thread drawn again with it.
    handlePost(req, res, async (body) => {
      const addr = githubService.cloneAddr(githubService.addrOf(param(req, 'checkout')));
      const thread = await githubService.replyTo(addr, param(req, 'id'), String(body._qReply ?? ''), (body._qFiles ?? []) as ChatFile[]);
      await sendPatches(req, res, (patch) => {
        patch.patchElements(answerDialog(thread, requestQuery(req), !TWIN_SERVERS));
        signals(patch, { _qReply: '', _qFiles: [] });
      });
    });
  } else if (pathname === '/api/artifact-hide' && req.method === 'POST') {
    // An artifact's "hide", or an ended terminal's "clear all": off the list for good. The page that asked gets its cell again at once; the others through their streams.
    handlePost(req, res, async () => {
      const addr = githubService.cloneAddr(githubService.addrOf(param(req, 'checkout')));
      if (param(req, 'terminal')) await githubService.hideTerminalArtifacts(addr, param(req, 'terminal'));
      else await githubService.hideArtifact(addr, param(req, 'id'));
      const rows = githubService.artifactRows(hostsOf(req)).filter((row) => row.addr === addr);
      return sendPatches(req, res, (patch) => {
        patch.patchElements(fitCell({ layouts: columnLayoutFor(req).all() }, 'Checkout', 'artifacts-col', artifactsCell(rows, requestQuery(req), addr)));
        patch.patchElements(fitCell({ layouts: columnLayoutFor(req).all() }, 'Checkout', 'questions-col', questionsCell(rows, requestQuery(req), addr)));
      });
    });
  } else if (pathname === '/api/terminals/row' && req.method === 'GET') {
    // Held open by a terminals page for as long as it is shown: its checkout's
    // row, handed again whole each time its drawing changes — a status, a chip,
    // an artifact attached. Compared as drawn, so nothing that changes it is missed.
    requireLocal(req);
    const addr = githubService.cloneAddr(param(req, 'clonePath'));
    // One view of the checkout, for as long as this stream is open. The newest wins: the oldest view is let go of, and told so.
    let evicted = false;
    const letGo = heldViews.take(`${req.headers['x-ghd-viewer'] ?? 'here'} ${req.headers.host}`, () => { evicted = true; });
    res.on('close', letGo);
    sendPatches(req, res, async (patch) => {
      let open = true;
      req.on('close', () => { open = false; });
      // Sent once on connect too: what changed between the dialog's drawing and this stream. A second drawing is harmless.
      let sent = '';
      let sentLoad = '';
      let sentActivity = '';
      let sentAttention = '';
      let sentTodo = '';
      let sentPorts = '';
      let sentNames = '';
      let sentDrafts = '';
      let sentTitle = '';
      const sentArts = new Map<string, string>();
      // Opened by "resume": why the terminal came back without its Claude session.
      const failure = githubService.takeResumeFailure(addr);
      if (failure) signals(patch, { _streamError: failure });
      while (open) {
        // In place of its terminals, the view that was let go of says why; the stream ends, and the page asks no more.
        if (evicted) { patch.patchElements((param(req, 'alone') === '1' ? tooManyRows : tooManyViews)(VIEWS_PER_CHECKOUT)); return; }
        const drawn = checkoutFor(req, addr);
        const row = terminalRow(addr, drawn);
        if (row !== sent) patch.patchElements(row);
        sent = row;
        // The tab's title, and its icon, a dot that turns red while the checkout needs the user: seen from a tab in the background.
        const title = JSON.stringify({ _tabTitle: terminalsTabTitle(drawn.checkout, githubService.projectOf(addr)), _tabStatus: tabStatus(drawn.checkout) });
        if (title !== sentTitle) patch.patchSignals(title);
        sentTitle = title;
        // The head's "require action" button and its list, as statuses turn red and green.
        const attention = attentionView(drawn.attention, drawn.query);
        if (attention !== sentAttention) patch.patchElements(attention);
        sentAttention = attention;
        // The head's TODOs button and its checklist, as the judge or an agent changes the list.
        const todo = todoView(drawn.todo, drawn.query);
        if (todo !== sentTodo) patch.patchElements(todo);
        sentTodo = todo;
        // The ports, as agents ask for them and their tunnels open.
        const ports = portsView(addr, drawn.ports, drawn.query);
        if (ports !== sentPorts) patch.patchElements(ports);
        sentPorts = ports;
        // The tmux buttons' turning circle and snowflake, on the row and in the "require action" list, as terminals work and go still.
        const activity = JSON.stringify(terminalActivitySignals(githubService.terminalActivity(hostsOf(req))));
        if (activity !== sentActivity) patch.patchSignals(activity);
        sentActivity = activity;
        // Each machine's terminals and load, in the row's checkout dialogs.
        const load = JSON.stringify(hostLoadSignals(githubService.hostLoads(hostsOf(req))));
        if (load !== sentLoad) patch.patchSignals(load);
        sentLoad = load;
        // What each terminal attached, under its card; an ended terminal's, after the cards. Only the blocks that changed.
        const blocks = terminalArtifactBlocks(drawn.terminalArtifacts, drawn.query);
        // A running terminal whose last entry went (hidden) still has its panel: empty, not the lines it had.
        for (const session of Object.keys(githubService.terminalNames(addr))) {
          const id = `term-arts-${session.replace(/\W/g, '')}`;
          if (!(id in blocks) && sentArts.has(id)) blocks[id] = terminalBar(session, [], drawn.query);
        }
        for (const [id, block] of Object.entries(blocks)) {
          if (sentArts.get(id) !== block) patch.patchElements(block);
          sentArts.set(id, block);
        }
        // The terminals' titles, from where the artifacts take their terminals.
        // Each terminal's draft put aside, for the warning above it.
        const drafts = draftSignals(tmux.draftsAside(addr));
        if (drafts !== sentDrafts) patch.patchSignals(drafts);
        sentDrafts = drafts;
        const names = terminalNameSignals(githubService.terminalNames(addr));
        if (names !== sentNames) patch.patchSignals(names);
        sentNames = names;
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
  } else if (pathname === '/api/terminals/resume' && req.method === 'POST') {
    // An ended terminal opened again, on its Claude session: the page goes on to the checkout's terminals.
    handlePost(req, res, async () => {
      requireLocal(req);
      const addr = githubService.cloneAddr(githubService.addrOf(param(req, 'checkout')));
      await githubService.resumeTerminal(addr, param(req, 'terminal'));
      return openCheckout(req, res, addr);
    });
  } else if ((pathname === '/api/terminals/draft-clear' || pathname === '/api/terminals/draft-restore') && req.method === 'POST') {
    // The draft put aside in a terminal: gone, or back in its input box. The row's stream takes the warning away.
    handlePost(req, res, async () => {
      requireLocal(req);
      await tmux.settleDraft(githubService.cloneAddr(param(req, 'clonePath')), param(req, 'id'), pathname === '/api/terminals/draft-clear');
      return sendPatches(req, res, () => {});
    });
  } else if (pathname === '/api/terminals/ports' && req.method === 'POST') {
    // Show a port of the checkout here (over ssh from a host), or stop: the same ports.md the agents' `scripts/ports` writes.
    handlePost(req, res, async (data) => {
      requireLocal(req);
      const addr = githubService.cloneAddr(param(req, 'clonePath'));
      const action = param(req, 'action') === 'close' ? 'close' : 'forward';
      const port = Number(action === 'close' ? param(req, 'port') : String(data._portNew ?? '').trim());
      await githubService.changePort(addr, port, action);
      const drawn = checkoutFor(req, addr);
      return sendPatches(req, res, (patch) => { patch.patchElements(portsView(addr, drawn.ports, drawn.query)); });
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
    // Lost (a restart), the browser opens it again half a second later, not its default three.
    res.write('retry: 500\n\n');
    let left = ids.length;
    // The tmux clients this page holds: while it shows them, I am looking at the checkout (GithubService.terminalShown).
    const sids: string[] = [];
    const cols = Number(param(req, 'cols'));
    const rows = Number(param(req, 'rows'));
    const lets = ids.map((id) => tmux.keepAttached(addr, id, cols, rows, {
      connecting: (attempt, lastReason) => res.write(terminalFrame('note', id, terminalConnecting(attempt, lastReason))),
      sid: (sid) => { githubService.terminalShown(addr, sid); sids.push(sid); res.write(terminalFrame('sid', id, sid)); },
      data: (bytes) => res.write(terminalFrame('out', id, bytes.toString('base64'))),
      size: (cols, rows) => res.write(terminalFrame('size', id, `${cols} ${rows}`)),
      failed: (attempt, reason, waitMs) => res.write(terminalFrame('note', id, terminalRetry(attempt, reason, waitMs))),
      end: (reason, gone) => {
        res.write(terminalFrame(gone ? 'fail' : 'exit', id, reason));
        if (--left === 0) res.end();
      },
    }));
    // The RESPONSE's close: that is the page letting go of the stream. The
    // request's own `close` only says its (empty) body has been read.
    res.on('close', () => { lets.forEach((letGo) => letGo()); sids.forEach((sid) => githubService.terminalGone(sid)); });
  } else if (pathname === '/api/terminals/input' && req.method === 'POST') {
    requireLocal(req);
    handleRaw(req, res, async () => {
      const bytes = await bodyOf(req);
      const addr = tmux.checkoutOfTerminal(param(req, 'sid'));
      tmux.typeInto(param(req, 'sid'), bytes, (terminal, line) => githubService.entered(addr, terminal, line));
      res.writeHead(204).end();
    });
  } else if (pathname === '/api/terminals/file' && req.method === 'POST') {
    // A file pasted or dropped onto a terminal: kept on the terminal's machine; the answer is its path, which the page pastes.
    requireLocal(req);
    handleRaw(req, res, async () => {
      const path = await tmux.pasteFile(param(req, 'sid'), param(req, 'name'), await bodyOf(req));
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(path);
    });
  } else if (pathname === '/api/terminals/resize' && req.method === 'POST') {
    requireLocal(req);
    tmux.resize(param(req, 'sid'), Number(param(req, 'cols')), Number(param(req, 'rows')));
    res.writeHead(204).end();
  } else if (pathname === '/api/repo-picker' && req.method === 'GET') {
    // The scanning state is already on the page (see dialogHost and the
    // `$_dialogReady` switch in repoPicker). This draws the dialog at once, from
    // what the service already knows of the clones; the dialog's own stream
    // (/api/repo-picker-live) draws the rest. An A/B container has no stream (a
    // capture waits for the page to go quiet), so there each clone is looked at
    // first. The row lookup stays OUTSIDE the stream:
    // the SDK writes the 200 and the SSE headers the moment the generator is
    // built, so anything that still needs to answer 500 must run first.
    const item = requireRow(req);
    const ctx = rowCtx(req, item);
    sendPatches(req, res, async (patch) => {
      signals(patch, { _dialogOpen: true, _newClone: false, _treeFrom: '' });
      const hosts = hostsOf(req);
      patchPicker(patch, item, ctx, TWIN_SERVERS ? await githubService.picker(item, hosts) : await githubService.scan(item, hosts, true));
    });
  } else if (pathname === '/api/repo-picker-live' && req.method === 'GET') {
    // Held open by the checkout dialog while it is open.
    const closed = new AbortController();
    req.on('close', () => closed.abort());
    sendPatches(req, res, (patch) => githubService.followPicker(param(req, 'key'), hostsOf(req), closed.signal,
      (item, scan) => patchPicker(patch, item, rowCtx(req, item), scan, false)));
  } else if (pathname === '/api/repo-clone' && req.method === 'POST') {
    handlePost(req, res, async (data) => {
      const clonePath = String(data.clonePath ?? '').trim();
      if (!clonePath) throw new Error('Missing clone path');
      await githubService.clone(requireRow(req), clonePath);
      return openCheckout(req, res, clonePath);
    });
  } else if (pathname === '/api/worktree-create' && req.method === 'POST') {
    // The checkout dialog's "create worktree", at the path in its input.
    handlePost(req, res, async (data) => openCheckout(req, res, await githubService.createWorktree(requireRow(req), param(req, 'from'), String(data.clonePath ?? ''))));
  } else if (pathname === '/api/new-project' && req.method === 'POST') {
    // The Checkouts tab's "+ new project": the table gets the new checkout from the page's live stream.
    handlePost(req, res, async (data) => {
      await githubService.newProject(String(data.projectHost ?? '') || null, String(data.projectName ?? ''));
      return sendPatches(req, res, (patch) => signals(patch, { _projectOpen: false, projectName: '' }));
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
      const leave = leaveParam(req);
      // This machine only, as every terminals route.
      if (answersLeave(leave)) requireLocal(req);
      const result = await githubService.sync(item, param(req, 'action'), param(req, 'clone'), param(req, 'branch'), dryRun, hostsOf(req), leave);
      if (param(req, 'action') === 'checkout' && !result.confirm && !dryRun) return openCheckout(req, res, param(req, 'clone'));
      return sendPatches(req, res, async (patch) => {
        // A terminal is open in that clone, its agents wrote to their log, or it holds artifacts:
        // the checkout waits, and the dialog asks about them, showing what would be ended.
        if (result.confirm) {
          patch.patchElements(terminalsDialog(req, {
            addr: param(req, 'clone'), list: { sessions: result.confirm.sessions, install: null },
            confirm: { ...result.confirm, key: ctx.key, branch: param(req, 'branch') },
          }));
          signals(patch, { _dialogOpen: false, _termOpen: true });
          return;
        }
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
    const { name } = githubService.machinesOf([addr])[0]!;
    sendPatches(req, res, async (patch) => {
      if (param(req, 'kind') === 'delete') {
        patch.patchElements(deleteDialog({ key: ctx.key, addr, name, loss: await githubService.checkoutLoss(item), query: ctx.query,
          then: param(req, 'then') ? { key: param(req, 'then'), branch: param(req, 'branch') } : undefined }));
        signals(patch, { coBranch: '', _coReady: true });
        return;
      }
      const found = await githubService.branches(item, TWIN_SERVERS);
      patch.patchElements(branchDialog({ key: ctx.key, addr, name, found, query: ctx.query, fetching: !TWIN_SERVERS }));
      signals(patch, { coBranch: '', _coTree: '', _coTreeNew: false, coPath: found.worktreeAt, _coReady: true });
      // The list alone: the user may have gone on to a worktree's delete question, and that must stay.
      if (!TWIN_SERVERS) patch.patchElements(branchList({ key: ctx.key, found: await githubService.branches(item, true), query: ctx.query, fetching: false }));
    });
  } else if (pathname === '/api/checkout-branch' && req.method === 'POST') {
    // A listed branch rides the URL; a typed one is the `coBranch` signal.
    handlePost(req, res, (data) => changeBranch(req, res, requireRow(req), param(req, 'branch') || String(data.coBranch ?? '').trim()));
  } else if (pathname === '/api/branch-worktree' && req.method === 'POST') {
    // The change-branch dialog's "create worktree": the checkout stays as it is, and the branch gets a folder of its own.
    handlePost(req, res, async (data) => openCheckout(req, res,
      await githubService.branchWorktree(requireRow(req), param(req, 'branch'), param(req, 'fresh') === '1', String(data.coPath ?? ''))));
  } else if (pathname === '/api/checkout-delete' && req.method === 'POST') {
    handlePost(req, res, async () => {
      // Deleted for its branch: the checkout that asked for it changes to it after.
      const then = param(req, 'then') ? githubService.row(param(req, 'then')) : null;
      // It ends the checkout's terminals, so: this machine only.
      requireLocal(req);
      await githubService.deleteCheckout(requireRow(req));
      return then ? changeBranch(req, res, then, param(req, 'branch')) : reloadPage(req, res);
    });
  } else if (pathname === '/api/open-vscode' && req.method === 'POST') {
    handlePost(req, res, async () => {
      if (DISPLAY) await githubService.openVsCodeAt(await displayAddr(param(req, 'clonePath')));
      else await githubService.openVsCode(param(req, 'clonePath'));
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/skill-host' && req.method === 'GET') {
    // A click on a host's "Resolve … differing skills" button: every one of them, to decide about.
    // What the last scan found opens the dialog at once; a look made now follows, and replaces it only if it differs.
    sendPatches(req, res, async (patch) => {
      const host = param(req, 'host');
      const show = (found: HostSkills): void => {
        patch.patchElements(skillDialogBody(found, requestQuery(req)));
        // Cleared first: a merge would keep the last host's decisions for rows this one does not have.
        signals(patch, { _skillDo: null, _skillHunk: null });
        signals(patch, { _skillDo: skillDecisions(found), _skillHunk: skillHunkPicks(found), _skillOpen: true });
      };
      const ready = githubService.readyHostSkills(host);
      if (ready) show(ready);
      else {
        patch.patchElements(skillDialogLooking(host, githubService.machine));
        signals(patch, { _skillOpen: true });
      }
      const changed = await githubService.changedHostSkills(host, ready);
      if (changed) show(changed);
    });
  } else if (pathname === '/api/skill-apply' && req.method === 'POST') {
    handlePost(req, res, async (data) => {
      // `order` says which skill, and which state of it, each decided position is.
      const order = param(req, 'order').split(',').map((entry) => entry.split(':'));
      const decided = Object.entries((data._skillDo ?? {}) as Record<string, string>).filter(([, action]) => action);
      const host = param(req, 'host');
      // A hand-resolved row's picks, `{f<k>: {h<j>: pick}}`, as lists by file then hunk.
      const hunks = (data._skillHunk ?? {}) as Record<string, Record<string, Record<string, string>>>;
      const listed = <T>(byKey: Record<string, T>): T[] => Object.entries(byKey).sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1))).map(([, value]) => value);
      const decisions = decided.map(([position, action]) => {
        const [skill, signature] = order[Number(position.slice(1))] ?? [];
        const picks = action === 'manual' ? listed(hunks[position] ?? {}).map((file) => listed(file) as HunkPick[]) : undefined;
        return { skill: skill ?? '', signature: signature ?? '', action: action as SkillAction, ...(picks && { picks }) };
      });
      await githubService.resolveSkills(host, decisions);
      // The dialog stays open and says what was done, over what is left to decide; the buttons under the tabs count again.
      const left = await githubService.hostSkills(host);
      return sendPatches(req, res, (patch) => {
        patch.patchElements(skillDialogBody(left, requestQuery(req), decisions.map(({ skill, action }) => skillDone(left, skill, action))));
        patch.patchElements(skillBar(githubService.skillDifferences(hostsOf(req)), requestQuery(req)));
        signals(patch, { _skillDo: null, _skillHunk: null });
        signals(patch, { _skillDo: skillDecisions(left), _skillHunk: skillHunkPicks(left) });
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
      const triage = triageFor(req);
      if (!triage.setPeriod(param(req, 'period'))) throw new Error('Invalid period');
      return sendPatches(req, res, (patch) => patchPeriod(patch, req, triage));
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
  } else if (artifactCheckout(pathname) && req.method === 'GET') {
    handleRaw(req, res, () => sendArtifact(req, res, artifactCheckout(pathname)!));
  } else {
    res.writeHead(404).end('Not found');
  }
}

/** What a report built before 2026-12-24 says, and what one says now: where the dashboard is, and where its streams come from. Such a page is a file no later version rewrites. */
const OLD_REPORT: [string, string][] = [
  ['${Number(location.port) - 1}', '${location.port}'],
  ['new EventSource(`${dash}${path}', 'new EventSource(`${location.protocol}//${askId.toLowerCase()}.localhost:${location.port}${path}'],
];
const onOnePort = (page: Buffer): Buffer => {
  const text = page.toString('latin1');
  return text.includes(OLD_REPORT[0]![0]) ? Buffer.from(OLD_REPORT.reduce((now, [was, is]) => now.replace(was, () => is), text), 'latin1') : page;
};

/**
 * An artifact of a checkout, as files under `/<checkout>/<artifact id>/<path
 * inside the artifact>` — see artifactUrl(). A checkout on an ssh host is read
 * over that connection, so nothing listens there.
 */
async function sendArtifact(req: http.IncomingMessage, res: http.ServerResponse, checkoutId: string): Promise<void> {
  const [checkout = '', id = '', ...path] = reqUrl(req).pathname.split('/').slice(1).map(decodeURIComponent);
  const addr = addrOfId(checkoutId);
  // A report's top row and its × (docs/overhaul-spec.md, part 4): the checkout's terminals page (`row=1`: the row alone), in a frame. It opens no shell.
  if (id === TERMINALS_LINK && !path.length) {
    res.writeHead(302, { Location: href('/terminals', { clonePath: addr, start: 0, ...(param(req, 'row') === '1' && { row: 1 }) }, '') }).end();
    return;
  }
  // An old version of a decision never shows, by a link or with Back: its address leads to the newest one (the user, 2026-12-26).
  const newer = path.join('/') === 'dir/report.html' && req.headers['sec-fetch-dest'] === 'document' && githubService.newerVersion(addr, id);
  if (newer) {
    res.writeHead(302, { Location: `/${checkout}/${encodeURIComponent(newer)}/dir/report.html${reqUrl(req).search}`, 'Cache-Control': 'no-store' }).end();
    return;
  }
  const headers = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
  // The user opened an artifact (the browser loads it as a page, not as a part of one): one moment of work on its checkout.
  // Only the opening: what they do on the page after is not reported.
  // A decision page that draws the next decision in place asks for it itself, and says that it opens it.
  if (req.headers['sec-fetch-dest'] === 'document' || req.headers['ghd-opens']) githubService.noteActive(addr, 'artifact', id);
  // The page that shows a non-HTML file, Markdown rendered: the file is next to it, on this origin.
  if (path[0] === FRAME_DIR) {
    const file = path.slice(1).join('/');
    const text = ['text', 'markdown'].includes(frameKind(file)) ? (await artifacts.file(addr, id, file)).toString('utf8') : null;
    res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
    res.end(framePage(file, `/${checkout}/${encodeURIComponent(id)}/${file.split('/').map(encodeURIComponent).join('/')}`, text));
    return;
  }
  const mime = artifactMime(path.at(-1)!);
  // A file the user put in a chat may be a page from anywhere: only a picture opens here, where a script could press the dashboard's buttons.
  if (path[0] === 'files' && !CHAT_PICTURE.test(path.at(-1)!)) res.setHeader('Content-Disposition', 'attachment');
  // An earlier version of a report: what it said then, not what its folder holds now.
  const file = await artifacts.file(addr, id, githubService.keptCopy(addr, id, path.join('/')));
  const bytes = mime.startsWith('text/html') ? onOnePort(file) : file;
  // A video seeks by asking for a byte range (`Range: bytes=…`); a server that sends the whole file instead leaves it unseekable.
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, bytes.length - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
    if (start > end) { res.writeHead(416, { ...headers, 'Content-Range': `bytes */${bytes.length}` }); res.end(); return; }
    res.writeHead(206, { ...headers, 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${bytes.length}`, 'Content-Length': end - start + 1 });
    res.end(bytes.subarray(start, end + 1));
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Content-Length': bytes.length });
  res.end(bytes);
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

// Where artifacts were served until 2026-12-24: links printed in terminals still lead here.
http.createServer((req, res) => {
  res.writeHead(302, { Location: `http://${(req.headers.host ?? 'localhost').replace(/:\d+$/, '')}:${PORT}${req.url}` }).end();
}).listen(OLD_ARTIFACTS_PORT);

// Prefetch, but do NOT gate the port on it. `await`ing this before listen() made
// a broken `gh` reject during module evaluation, which exits the process before
// the unhandledRejection handler above can see it — the user got a refused
// connection instead of the error. Unawaited, the first request finds no lists,
// model() re-runs the pass on the request path, and handleGet renders the stack
// where the user will actually read it. The rejection is deliberately NOT
// caught here so it reaches the unhandledRejection handler, which logs the
// whole reason where a local `.catch` logged only `err.message`.
// A display does no work of its own: its main does it all (peer-link.ts).
// Anything else asks the settings gist who the main host is BEFORE it does any
// work, so a main that comes back after another took over never judges a row
// twice; a gist that names nobody is claimed. Never in an A/B container: its
// data/ is a test fixture, and its `gh` is a caching proxy to the host's real account.
/** The settings gist says this main met `other`: pause, by the way the host watch knows to it, if any. */
const pauseWith = (other: string): void => pauseFor({ other, alias: peering.aliasOf(other), port: peering.other(other)?.port ?? Number(PEER_PORT) });
/** A paused machine's look at the gist for the user's pick, run now: the other machine says when it was made. */
let askPick: (() => void) | null = null;
const startWork = () => githubService.start(new Triage(DATA_DIR).period(), new SshHosts(DATA_DIR).connected(), new IgnoredCheckouts(DATA_DIR).pieces());
/** Find out who the main host is, and work as it: at start, or once the user pressed Start on the setup page. */
async function workAsMain(): Promise<void> {
  // A machine with ssh hosts looks at each once before any work: another main host there
  // means the two meet and the user picks. Without hosts there is nobody to meet.
  // The pages open before the restart reconnect meanwhile: their hosts are known already, or each would be refused.
  githubService.knowHosts(new SshHosts(DATA_DIR).connected());
  const met = (await lookAround(new SshHosts(DATA_DIR).connected())).find(({ info }) => mainOf(info, githubService.machine));
  // Without the gist (no network, gh signed out) this machine works as the main host, and says why.
  const role = met ? null : await settingsSync.round().catch((err: Error) => { console.error('settings gist unreadable, working as the main host —', err.message); return { main: true } as const; });
  if (met) {
    // The pick goes through the gist. Without it this machine works as the main host, and the next round settles it.
    await meet(met.info.name, met.alias, met.info.port).catch((err: Error) => {
      console.error('settings gist unreadable, working as the main host —', err.message);
      meeting = false;
      startWork();
      settingsSync.start(pauseWith, (main) => void becomeDisplayOf(main));
    });
  } else if ('main' in role!) { startWork(); settingsSync.start(pauseWith, (main) => void becomeDisplayOf(main)); }
  else if ('displayOf' in role!) await becomeDisplayOf(role.displayOf);
  else pauseWith(role!.pickWith);
}
if (mainLink) mainLink.start();
else if (TWIN_SERVERS) startWork();
else if (PAUSED) {
  // The user picks on the page, here or on the other main's; either way the gist says it.
  askPick = settingsSync.waitForPick((main) => {
    if (main !== githubService.machine) { void becomeDisplayOf(main, PAUSED); return; }
    // Picked on the other machine's page: this one was the main the user kept, and takes every setting as the gist has it.
    void settingsSync.takeOver().then(() => { pauses.clear(); restartAs(`the user picked ${githubService.machine} as the main host`); });
  });
} else if (awaitingStart) console.log('Not started yet: the setup page asks first.');
else await workAsMain();
