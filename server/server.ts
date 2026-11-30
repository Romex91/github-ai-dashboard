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
import { prompts, promptId } from './data/prompts.ts';
import { promptDoc } from './data/prompt-docs.ts';
import { buildDashboardHtml } from './render/dashboard-html.ts';
import type { DashItem, Scan, UpdateInfo } from '../shared/types.ts';
import { COVERAGE, instrumentJs, assertNoInlineScripts, isVendored, stripTypes } from './lib/coverage.ts';
import { inlineActionsCell, cloneDecorations, hasDetailCells, pageQuery, ctxFor, type RowCtx } from './render/row-render.ts';
import { terminalDialog, terminalDialogClosed, terminalFrame } from './render/terminal-view.ts';
import * as tmux from './data/tmux.ts';
import * as artifacts from './data/artifacts.ts';
import { ARTIFACT_CSP, artifactDialog, artifactMime } from './render/artifact-view.ts';
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/node';
import { sseOnError, patchVerdict, patchFailure, patchSyscall, patchError, signals, type Patcher } from './render/stream-patch.ts';
import { patchCorrespondence, patchPopup, type CorrespondenceView } from './render/correspondence-view.ts';
import { repoPicker } from './render/repo-picker-view.ts';
import { notificationsJson } from './render/notification-view.ts';
import { buildTrayHtml, trayFeed, trayLive, type TrayView } from './render/tray-html.ts';
import { promptDialog, promptMeta } from './render/prompt-view.ts';
import { skillDialogBody, skillPicks } from './render/skills-view.ts';

// '..' not '.': this file lives in server/, and PROJECT_DIR must stay the
// repo root — DATA_DIR and the /public static route are both resolved from it.
const PROJECT_DIR = new URL('..', import.meta.url).pathname;
const PORT = process.env.PORT || 7777;
const DATA_DIR = join(PROJECT_DIR, 'data');
const TWIN_SERVERS = process.env.TWIN_SERVERS === 'true';
/** This run of the server. A tray page rendered by an earlier one reloads itself. */
const BUILD = String(Date.now());
/** How often an open tray page's lists are compared with what it was last sent. */
const TRAY_LIVE_MS = 2000;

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
/** The tray window: the TODO panel, and every event still held of the kinds switched on. */
function trayView(req: http.IncomingMessage): TrayView {
  const kinds = eventSettingsFor(req).kinds();
  return { todos: githubService.todos(), ides: githubService.ides, events: githubService.eventsSince(0, kinds), kinds, now: Date.now(), query: requestQuery(req),
    // An A/B capture waits for the page to go quiet; a stream held open never does.
    build: BUILD, live: !TWIN_SERVERS,
  };
}

/** The query every URL this request renders has to carry back; see pageQuery(). */
const requestQuery = (req: http.IncomingMessage) => pageQuery(testRunId(req));

process.on('unhandledRejection', (reason) => console.error('Unhandled rejection:', reason));

await githubService.init();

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

const rowCtx = (req: http.IncomingMessage, item: DashItem): RowCtx => ctxFor(item, requestQuery(req), githubService.ides);

/** Everything the correspondence rows are rendered from; `state` overrides the directory's when a route knows better. */
async function correspondenceView(req: http.IncomingMessage, triage: Triage, state = triage.state()): Promise<CorrespondenceView> {
  const { correspondence } = await githubService.model(triage.period());
  return {
    items: correspondence,
    username: githubService.username,
    triage: state,
    repoColors: githubService.repoColors,
    ides: githubService.ides,
    query: requestQuery(req),
  };
}

/** The checkout dialog for a row, drawn from `scan`. It does NOT open the dialog: a scan answering after Cancel must not bring it back. */
function patchPicker(patch: Patcher, item: DashItem, ctx: RowCtx, scan: Scan): void {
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
  }));
  signals(patch, { clonePath: scan.cloneTargets[0], _dialogReady: true });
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
      if (!res.headersSent) await sendPatches(req, res, (patch) => patchError(patch, `${req.url} failed: ${(err as Error).message}`));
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
  // The A/B containers are reached through Docker's bridge, never loopback.
  if (!TWIN_SERVERS && !/^(?:::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress ?? '')) {
    throw new Error('Terminals are only served to the machine the dashboard runs on.');
  }
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) throw new Error('Terminals are only served to the dashboard\'s own page.');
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
    checkouts: githubService.checkoutRows(hosts),
    sshHosts: githubService.sshHosts(hosts, configuredHosts()),
    skillConflicts: githubService.skillConflicts(hosts),
    artifacts: githubService.artifactRows(hosts),
    triage: triage.state(),
    period,
    updateInfo: testUpdateInfo(req) ?? githubService.updateInfo,
    repoColors: githubService.repoColors,
    ides: githubService.ides,
    query: requestQuery(req),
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
      const at = { key: given('key'), url: given('url'), clonePath: given('clonePath'), session: given('session') };
      // A terminal's screen, and the terminals an in-depth prompt quotes, are as private as the terminal.
      if (at.session || at.key || at.url) requireLocal(req);
      const item = at.key ? requireRow(req) : at.url ? githubService.rowOfUrl(at.url) : undefined;
      const doc = await githubService.promptFor(
        param(req, 'id') ? promptId(param(req, 'id')) : undefined, item,
        at.session ? { addr: at.clonePath ?? '', id: at.session } : undefined,
      );
      const inUse = doc.versions.at(-1)!;
      // The draft first: the editor binds to it the moment it is on the page.
      signals(patch, { _prompt: { [doc.id]: inUse.text }, _promptViewing: { [doc.id]: inUse.n }, _promptOpen: true });
      patch.patchElements(promptDialog(doc, at, requestQuery(req)));
    });
  } else if (pathname === '/api/new-comments' && req.method === 'GET') {
    // Once per page load: anything archived or judged unimportant that has been
    // commented on since comes back — badged, or up for a fresh verdict.
    const triage = triageFor(req);
    sendPatches(req, res, (patch) => runWithCmdLog(logTo(patch), async () => {
      const { changed, autoUnarchived } = await triage.revive();
      if (changed) patchCorrespondence(patch, await correspondenceView(req, triage, { ...triage.state(), autoUnarchived }));
    }));
  } else if (pathname === '/tray' && req.method === 'GET') {
    // The tray app's window. A page like any other, so the A/B suite can capture it.
    handleGet(req, res, async () => buildTrayHtml(trayView(req)));
  } else if (pathname === '/api/tray-live' && req.method === 'GET') {
    // Held open for as long as the tray page is: its lists, again whenever they
    // read differently. A page from before this server started is told to
    // fetch itself anew — that is how a restart reaches an open tray window.
    sendPatches(req, res, async (patch) => {
      if (param(req, 'build') !== BUILD) { signals(patch, { _reload: true }); return; }
      let open = true;
      req.on('close', () => { open = false; });
      let sent = '';
      while (open) {
        const html = trayLive(trayView(req));
        if (html !== sent) patch.patchElements(html);
        sent = html;
        await new Promise((resolve) => { setTimeout(resolve, TRAY_LIVE_MS); });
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
  } else if (pathname === '/api/event-settings' && req.method === 'POST') {
    handlePost(req, res, () => {
      eventSettingsFor(req).set(param(req, 'kind'), param(req, 'on') === '1');
      // The switch decides which events the list holds, so the list is redrawn.
      return sendPatches(req, res, (patch) => { patch.patchElements(trayFeed(trayView(req))); });
    });
  } else if (pathname === '/api/artifacts' && req.method === 'GET') {
    // A row's artifacts button. Local only, like a terminal: what it shows is
    // source code — the diffs — and not the titles the rest of the page holds.
    requireLocal(req);
    const addr = githubService.cloneAddr(param(req, 'clonePath'));
    const query = requestQuery(req);
    sendPatches(req, res, (patch) => runWithCmdLog(logTo(patch), async () => {
      // `older=1` is the dialog's own "View older artifacts".
      patch.patchElements(artifactDialog({ addr, list: await artifacts.shown(addr, param(req, 'older') === '1'), query }));
      signals(patch, { _artOpen: true });
    }));
  } else if (pathname === '/api/artifacts/remove' && req.method === 'POST') {
    handlePost(req, res, async () => {
      requireLocal(req);
      const addr = githubService.cloneAddr(param(req, 'clonePath'));
      await artifacts.remove(addr, param(req, 'id'));
      const left = await artifacts.shown(addr, param(req, 'older') === '1');
      return sendPatches(req, res, (patch) => { patch.patchElements(artifactDialog({ addr, list: left, query: requestQuery(req) })); });
    });
  } else if (pathname === '/api/artifacts/raw' && req.method === 'GET') {
    // An artifact's file, or the diff kept with it, for an <img>, a frame or a
    // tab. An agent wrote it, so wherever it is opened it is no part of this
    // origin and can reach no network — see ARTIFACT_CSP.
    requireLocal(req);
    const addr = githubService.cloneAddr(param(req, 'clonePath'));
    handleRaw(req, res, async () => {
      const part = param(req, 'part') === 'diff' ? 'diff' : 'file';
      const { artifact, bytes } = await artifacts.raw(addr, param(req, 'id'), part);
      res.writeHead(200, {
        'Content-Type': part === 'diff' ? 'text/plain; charset=utf-8' : artifactMime(artifact.file),
        'Content-Security-Policy': ARTIFACT_CSP,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(bytes);
    });
  } else if (pathname === '/api/terminals' && req.method === 'GET') {
    // A row's tmux button (`start`: a checkout with no terminal gets its first
    // one), and the dialog asking again after a terminal exits.
    requireLocal(req);
    const addr = githubService.cloneAddr(param(req, 'clonePath'));
    const query = requestQuery(req);
    sendPatches(req, res, (patch) => runWithCmdLog(logTo(patch), async () => {
      const list = await githubService.terminals(addr, param(req, 'start') === '1');
      patch.patchElements(terminalDialog({ addr, list, query }));
      signals(patch, { _termOpen: true });
      // Naming asks claude, which takes seconds: the dialog is up first, and
      // the names follow on the same response.
      if (list.sessions.length && await tmux.namePlaceholders(addr)) patch.patchElements(terminalDialog({ addr, list: await githubService.terminals(addr, false), query }));
    }));
  } else if (pathname.startsWith('/api/terminals/') && req.method === 'POST' && ['new', 'kill', 'rename'].includes(pathname.slice('/api/terminals/'.length))) {
    handlePost(req, res, async () => {
      requireLocal(req);
      const addr = githubService.cloneAddr(param(req, 'clonePath'));
      const action = pathname.slice('/api/terminals/'.length);
      if (action === 'new') await tmux.createSession(addr);
      else if (action === 'kill') await tmux.killSession(addr, param(req, 'id'));
      else await tmux.nameSession(addr, param(req, 'id'));
      const list = await githubService.terminals(addr, false);
      return sendPatches(req, res, (patch) => { patch.patchElements(terminalDialog({ addr, list, query: requestQuery(req) })); });
    });
  } else if (pathname === '/api/terminals/stream' && req.method === 'GET') {
    // One terminal, live, for as long as the page keeps the request open. Not a
    // Datastar response: its reader is public/terminal.ts, and what it carries
    // is bytes for xterm.js, not elements.
    requireLocal(req);
    const addr = githubService.cloneAddr(param(req, 'clonePath'));
    handleRaw(req, res, async () => {
      const hold = await tmux.attach(
        addr, param(req, 'id'), Number(param(req, 'cols')), Number(param(req, 'rows')),
        (bytes) => res.write(terminalFrame('out', bytes.toString('base64'))),
        (reason, failed) => res.end(terminalFrame(failed ? 'fail' : 'exit', reason)),
      );
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(terminalFrame('sid', hold.sid));
      // The RESPONSE's close: that is the page letting go of the stream. The
      // request's own `close` only says its (empty) body has been read.
      res.on('close', hold.close);
    });
  } else if (pathname === '/api/terminals/input' && req.method === 'POST') {
    requireLocal(req);
    handleRaw(req, res, async () => {
      tmux.typeInto(param(req, 'sid'), await bodyOf(req));
      res.writeHead(204).end();
    });
  } else if (pathname === '/api/terminals/resize' && req.method === 'POST') {
    requireLocal(req);
    tmux.resize(param(req, 'sid'), Number(param(req, 'cols')), Number(param(req, 'rows')));
    res.writeHead(204).end();
  } else if (pathname === '/api/repo-picker' && req.method === 'GET') {
    // The scanning state is already on the page (see dialogHost and the
    // `$_dialogReady` switch in repoPicker); this sends the result once the walk
    // ends, which can take seconds. The row lookup stays OUTSIDE the stream:
    // the SDK writes the 200 and the SSE headers the moment the generator is
    // built, so anything that still needs to answer 500 must run first.
    const item = requireRow(req);
    const ctx = rowCtx(req, item);
    sendPatches(req, res, async (patch) => {
      signals(patch, { _dialogOpen: true, _newClone: false });
      patchPicker(patch, item, ctx, await githubService.picker(item, hostsOf(req)));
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
        // Terminals are open in that clone: the checkout waits, and the
        // terminals dialog asks, showing what would be ended.
        if (result.confirm) {
          patch.patchElements(terminalDialog({
            addr: param(req, 'clone'), list: { sessions: result.confirm, install: null }, query: requestQuery(req),
            confirm: { key: ctx.key, branch: param(req, 'branch') },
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
  } else if (pathname === '/api/open-ide' && req.method === 'POST') {
    handlePost(req, res, () => {
      githubService.openIde(param(req, 'cmd'), param(req, 'clonePath'));
      return sendPatches(req, res);
    });
  } else if (pathname === '/api/skill-conflict' && req.method === 'GET') {
    // A click on a "Resolve conflict in skill …" button: the picker for that skill.
    sendPatches(req, res, async (patch) => {
      const hosts = hostsOf(req);
      const conflict = await githubService.skillConflict(param(req, 'skill'), hosts);
      // Resolved since the page was rendered — on a machine, or in another tab. The button is stale, so the page is.
      if (!conflict) { signals(patch, { _reload: true }); return; }
      patch.patchElements(skillDialogBody(conflict, githubService.skillConflicts(hosts), requestQuery(req)));
      // Cleared first: a merge would keep the last skill's picks for files this one does not have.
      signals(patch, { _skillPick: null });
      signals(patch, { _skillPick: skillPicks(conflict), _skillOpen: true });
    });
  } else if (pathname === '/api/skill-install' && req.method === 'POST') {
    handlePost(req, res, async (data) => {
      const picked = data._skillPick ?? {};
      const picks = Object.keys(picked).map((key) => [Number(key.slice(1)), picked[key]] as const)
        .reduce<(string | undefined)[]>((all, [at, id]) => { all[at] = String(id); return all; }, []);
      await githubService.resolveSkill(param(req, 'skill'), param(req, 'signature'), picks, hostsOf(req));
      // The nav button is gone, and the next conflict moves up.
      return reloadPage(req, res);
    });
  } else if (pathname === '/api/skill-keep' && req.method === 'POST') {
    handlePost(req, res, () => {
      githubService.keepSkill(param(req, 'skill'), param(req, 'signature'));
      return reloadPage(req, res);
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
      void sendPatches(req, res, (patch) => patchError(patch, `${req.url} failed: ${(err as Error).message}`));
      return;
    }
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: (err as Error).message }));
  }
});

server.listen(PORT, () => {
  console.log(`GitHub AI Dashboard server running at http://localhost:${PORT}`);
});

// Prefetch, but do NOT gate the port on it. `await`ing this before listen() made
// a broken `gh` reject during module evaluation, which exits the process before
// the unhandledRejection handler above can see it — the user got a refused
// connection instead of the error. Unawaited, the first request finds no lists,
// model() re-runs the pass on the request path, and handleGet renders the stack
// where the user will actually read it. The rejection is deliberately NOT
// caught here so it reaches the unhandledRejection handler, which logs the
// whole reason where a local `.catch` logged only `err.message`.
githubService.start(new Triage(DATA_DIR).period(), new SshHosts(DATA_DIR).connected());

// Settings follow the gh account to its other machines — see settings-sync.ts.
// Never in an A/B container: its data/ is a test fixture, and its `gh` is a
// caching proxy to the host's real account.
if (!TWIN_SERVERS) new SettingsSync(DATA_DIR).start();
