// The page the tray app's window shows (tray/main.mjs loads `/tray`): the TODO
// panel (the next step for every PR that is checked out somewhere, from the
// in-depth judge, with a button that opens that checkout in VS Code), the event feed, newest first, a link that opens the full
// dashboard in the browser, the stream that keeps both lists current, and the switches for which kinds of event are
// shown and notified about.
//
// A page like any other: the same two scripts as the dashboard, every
// interaction a data-* expression, and the A/B suite captures it at the
// window's size (ab-tests/tray-window.abtest.ts). Nothing in tray/ draws.
import { escapeHtml } from '../lib/helpers.ts';
import { DASH_EVENT_KINDS, TRAY_SHARE_MAX, TRAY_SHARE_MIN, type ArtifactRow, type ColumnWidthMap, type DashEvent, type DashEventKind, type DashItem, type Notice, type TerminalActivities, type Todo, type TodoGroup, type TrayWindowShare } from '../../shared/types.ts';
import { KIND_LABELS, headline } from './notification-view.ts';
import { attr, attrs, columnWidthStyle, ctxFor, href, issueRow, itemRow, prRow, promptGear, ROW_CSS, terminalActivitySignals } from './row-render.ts';
import { promptHost, PROMPT_CSS } from './prompt-view.ts';
import { terminalHost, TERMINAL_CSS } from './terminal-view.ts';
import { dialogHost, DIALOG_CSS } from './repo-picker-view.ts';
import { checkoutDialogHost, CHECKOUT_ACTIONS_CSS } from './checkout-actions-view.ts';
import { checkoutWithArtifacts, ARTIFACT_CSS } from './artifact-view.ts';

export interface TrayView {
  /** One per PR the in-depth judge was asked about, in the order to show them. */
  todos: Todo[];
  /** VS Code is installed: a TODO's checkout gets a button to open it there. */
  vscode: boolean;
  /** The column widths dragged in the tray's rows and its terminals page's (viewResize). */
  columnWidths: ColumnWidthMap;
  /** repo short name → the colour the dashboard gives it. */
  repoColors: Record<string, string>;
  /** Every artifact attached to a checkout: a TODO shows its checkout's. */
  artifacts: ArtifactRow[];
  /** The artifacts server, where their links lead. */
  artifactsOrigin: string;
  /** One per row something happened to and I have not marked as read, the latest first, already narrowed to `kinds`. */
  notices: Notice[];
  /** The same for what I did mark as read: the old notifications. */
  old: Notice[];
  /** The kinds switched on. */
  kinds: DashEventKind[];
  /** The window's size, in percent of the screen. */
  windowShare: TrayWindowShare;
  /** The TODO groups, in the order the list shows them. */
  todoOrder: TodoGroup[];
  /** Which checkouts' terminals are being worked in, and which stand still: the icon next to a tmux button. */
  activity: TerminalActivities;
  /** Rendered against this clock, so "5m ago" is the caller's now. */
  now: number;
  /** The page query — see pageQuery(). */
  query: string;
  /** Which run of the server rendered this: the live stream of a later run tells the page to reload. */
  build: string;
  /** Whether the page keeps itself current over a stream. Off where a page must go quiet to be measured. */
  live: boolean;
}

const TONE: Record<DashEventKind, string> = {
  comment: 'blue', 'ci-failed': 'red', 'ci-passed': 'green', new: 'purple', status: 'muted',
};

function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / (24 * 60))}d ago`;
}

/**
 * The conversation the judge picked out of the row's thread, shown while the
 * pointer is over a comment line; the line's own comment is marked. Only a
 * correspondence row has one — the rest show none.
 */
function convoTooltip(event: DashEvent, row: DashItem | null): string {
  const entries = row?.ai?.correspondence;
  if (event.kind !== 'comment' || !entries?.length) return '';
  return (
    `<span class="event-convo" data-testid="event-convo">`
      + entries.map((entry) => (
        `<span class="corr-entry${entry.url && entry.url === event.url ? ' this' : ''}">`
          + `<span class="corr-author">@${escapeHtml(entry.author ?? '')}:</span> ${escapeHtml(entry.text ?? '')}`
        + `</span>`
      )).join('')
    + `</span>`
  );
}

/**
 * One line per event: what happened — a comment is who said what — and when,
 * and its own "mark as read" (not on an old one).
 */
function eventLine(event: DashEvent, row: DashItem | null, view: TrayView, old: boolean): string {
  const convo = convoTooltip(event, row);
  return (
    `<div class="event-line" data-testid="event-line">`
      // target=_blank: the tray shell hands every new window to the real browser.
      + `<a class="event-head" href="${escapeHtml(event.url)}" target="_blank" rel="noopener"${attrs({ title: (!convo && event.body) || undefined })}>`
        + `<span class="event-kind" data-testid="event-why">${escapeHtml(headline(event))}${event.checks.length > 0 ? `: ${escapeHtml(event.checks.join(', '))}` : ''}</span>`
        + `<span class="event-age">${ago(view.now - event.at)}</span>`
      + `</a>`
      + (!old ? (`<span class="inline-action event-read" data-testid="mark-read" title="Mark as read: move this line to the old notifications"`
        + ` data-on:click="@post('${href('/api/events-read', { id: event.id }, view.query)}')">✓</span>`) : '')
      + convo
    + `</div>`
  );
}

/**
 * One notice: why — one line per event, newest first, each marked as read on
 * its own — and under it the row itself, exactly as its tab on the dashboard
 * draws it (itemRow), so the status, the branch, the failing checks and the
 * buttons are all there. An item that has left the dashboard has no row; it
 * keeps the line it was announced with.
 *
 * An old notice (`old`) draws its row only when the notifications above do
 * not: a row is patched by its id, and the page may hold it once.
 */
function notice({ row, events }: Notice, view: TrayView, old = false): string {
  const drawn = row && !(old && view.notices.some((entry) => entry.row === row));
  const newest = events[0]!;
  const repo = newest.repo.split('/').pop() ?? newest.repo;
  return (
    `<tr class="notice-why ${attr(TONE[newest.kind])}" data-testid="event">`
        + `<td colspan="6">`
          + events.map((event) => eventLine(event, row, view, old)).join('')
          + (!drawn ? `<span class="event-row" data-testid="event-gone">${escapeHtml(`${repo}#${newest.number}`)} ${escapeHtml(newest.title)}${!row ? `<span class="event-detail"> — no longer on the dashboard</span>` : ''}</span>` : '')
        + `</td>`
      + `</tr>`
      + (drawn ? itemRow(row, ctxFor(row, view.query, view.vscode, 'tray'), view.repoColors[repo] || '#8b949e') : '')
  );
}

/**
 * One TODO: the step the judge would take first, and under it the checkout to
 * take it in — the very row the Checkouts tab draws (checkoutRow), so the
 * branch, its chips, the status, the failing checks and the VS Code button are the
 * same here and there, and a patch to one reaches the other. Its tmux button
 * opens the terminals page in this window, and what the agents attached to
 * the checkout follows as links.
 */
/**
 * An id for the checkbox of ONE step. The list is patched in place, and a patch
 * keeps an element it can match — with the tick the user just gave it. The next
 * step's box must be a new element, so it is named after its step.
 */
function stepId(subject: string, title: string): string {
  let hash = 0;
  for (const char of `${subject}\n${title}`) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash.toString(36);
}

const GROUP_LABELS: Record<TodoGroup, string> = {
  reply: 'Needs my reply',
  review: 'Review requested',
  mine: 'My pull requests',
};

/**
 * A TODO with nothing checked out to judge in: no step to name, so only its row
 * as the PRs or the Issues tab draws it — title, status and all. A comment
 * waiting on me that neither tab lists is drawn the way that tab would.
 */
function rowTodo(todo: Todo, view: TrayView): string {
  const repo = todo.repo.split('/').pop() ?? todo.repo;
  const color = view.repoColors[repo] || '#8b949e';
  const ctx = ctxFor(todo.row, view.query, view.vscode, 'tray');
  const fromTab = ['mine', 'review', 'assigned-issue', 'created-issue'].includes(todo.row.section);
  return fromTab ? itemRow(todo.row, ctx, color) : todo.row.isIssue ? issueRow(todo.row, ctx, color) : prRow(todo.row, ctx, color, true);
}

function todoItem(todo: Todo, view: TrayView): string {
  if (todo.state === 'none') return rowTodo(todo, view);
  const step = todo.steps[0];
  const repo = todo.repo.split('/').pop() ?? todo.repo;
  const ctx = ctxFor(todo.row, view.query, view.vscode, 'tray');
  return (
    todo.done.map((done) => (
        `<tr class="todo-step todo-done" data-testid="todo-done-step">`
          + `<td colspan="6">`
            + `<input type="checkbox" checked disabled/> `
            + `<s>${escapeHtml(done.title)}</s>`
            + (done.auto ? ` <span class="todo-auto" title="The in-depth judge found this step carried out">found done</span>` : '')
          + `</td>`
        + `</tr>`
      )).join('')
      + `<tr class="todo-step" data-testid="todo">`
        + `<td colspan="6">`
          /* Ticking it finishes the step: the server answers with the list redrawn, this step crossed out above the next one. */
          + ((step && (`<input type="checkbox" class="todo-check" id="todo-check-${attr(stepId(todo.subject, step.title))}" data-testid="todo-check" title="Done: cross this step out and show the next one"`
            + ` data-on:change="@post('${href('/api/todo-done', { subject: todo.subject }, view.query)}')"/> `)) || '')
          + (todo.url ? `<a class="todo-head" data-testid="todo-step" href="${escapeHtml(todo.url)}" target="_blank" rel="noopener" title="${escapeHtml(step?.detail ?? todo.title)}">${escapeHtml(step?.title ?? todo.title)}</a>` : `<span class="todo-head" data-testid="todo-step" title="${escapeHtml(step?.detail ?? todo.title)}">${escapeHtml(step?.title ?? todo.title)}</span>`)
          + ((step && promptGear(todo.url ? { id: 'nextSteps', url: todo.url } : { id: 'nextSteps', key: ctx.key }, view.query)) || '')
          + (todo.state === 'running' ? `<span class="todo-state" data-testid="todo-running">${step ? 'opus is checking this again…' : 'opus is reading the checkout…'}</span>` : '')
          + (todo.state === 'failed' ? `<span class="todo-state failed">in-depth judgement failed — see dev console</span>` : '')
        + `</td>`
      + `</tr>`
      + checkoutWithArtifacts(todo.row, ctx, view.repoColors[repo] || '#8b949e', view.artifacts, view.artifactsOrigin)
  );
}

/**
 * The TODO panel, group by group in the order the settings give: what waits on
 * my reply, what I was asked to review, my own PRs. A checked-out one shows the
 * step to take next and its checkout's row; any other, its own row.
 */
function trayTodos(view: TrayView): string {
  if (!view.todos.length) return `<p id="todos" data-testid="todos" class="empty">Nothing waits on you: no unanswered correspondence, no review requests, no open pull requests of yours.</p>`;
  const groups = view.todoOrder.map((group) => [group, view.todos.filter((todo) => todo.group === group)] as const).filter(([, todos]) => todos.length);
  return (
    `<table id="todos" class="cw-view" data-testid="todos"><tbody>`
      + groups.map(([group, todos]) => (
        `<tr class="todo-group" data-testid="todo-group-${attr(group)}"><td colspan="6">${escapeHtml(GROUP_LABELS[group])} (${todos.length})</td></tr>`
          + todos.map((todo) => todoItem(todo, view)).join('')
      )).join('')
    + `</tbody></table>`
  );
}

/** The TODO groups' order in the Settings tab, under its own id: an arrow's answer patches it. */
export function todoOrderSetting(order: TodoGroup[], query: string): string {
  const arrow = (group: TodoGroup, move: 'up' | 'down', shown: boolean, glyph: string) => (shown
    ? `<button class="order-arrow" data-testid="todo-order-${move}-${attr(group)}" title="Move ${move}" data-on:click="@post('${attr(href('/api/todo-order', { group, move }, query))}')">${glyph}</button>`
    : `<span class="order-arrow"></span>`);
  return (
    `<ol id="todo-order" class="todo-order" data-testid="todo-order">`
      + order.map((group, at) => `<li>${arrow(group, 'up', at > 0, '↑')}${arrow(group, 'down', at < order.length - 1, '↓')} ${escapeHtml(GROUP_LABELS[group])}</li>`).join('')
    + `</ol>`
  );
}

/** The list itself, under one id: the settings route patches it in place when a switch changes what it holds. */
function trayFeed(view: TrayView): string {
  // The newest event on the page: "mark all" never reaches past what was shown.
  const newest = Math.max(0, ...view.notices.map((entry) => entry.events[0]!.id));
  return (
    `<div id="feed" data-testid="feed">`
      + (view.notices.length ? `<p class="feed-bar"><span class="inline-action" data-testid="mark-all-read" data-on:click="@post('${href('/api/events-read', { upTo: newest }, view.query)}')">mark all as read</span></p>`
            + `<table class="feed cw-view"><tbody>${view.notices.map((entry) => notice(entry, view)).join('')}</tbody></table>` : `<p class="empty">${!view.kinds.length ? 'Every kind of event is switched off.' : view.old.length ? 'Nothing new.' : 'Nothing has happened yet. New comments, CI results and review requests show up here.'}`
            + `</p>`)
    + `</div>`
  );
}

/** What I marked as read, the latest first. Folded away by the page (`_old`), so under its own id: the fold is not patched. */
function trayOld(view: TrayView): string {
  return (
    `<div id="feed-old" data-testid="feed-old">`
      + (view.old.length ? `<table class="feed cw-view"><tbody>${view.old.map((entry) => notice(entry, view, true)).join('')}</tbody></table>` : `<p class="empty">Nothing marked as read yet.</p>`)
    + `</div>`
  );
}

function kindSwitch(kind: DashEventKind, on: boolean, query: string): string {
  const url = (value: number) => href('/api/event-settings', { kind, on: value }, query);
  return (
    `<label class="switch">`
      + `<input type="checkbox" data-testid="kind-${attr(kind)}"${attrs({ checked: on })}`
        + ` data-on:change="@post(el.checked ? '${attr(url(1))}' : '${attr(url(0))}')"/>`
      + ` ${escapeHtml(KIND_LABELS[kind])}`
    + `</label>`
  );
}

/** One side of the window's size. The tray app resizes its window as soon as this POST is answered. */
function shareInput(side: 'width' | 'height', percent: number, query: string): string {
  const url = href('/api/tray-window', { side }, query);
  return (
    `<label class="share"><span>${side === 'width' ? 'Width' : 'Height'}</span>`
      + `<input type="number" data-testid="window-${side}" min="${TRAY_SHARE_MIN}" max="${TRAY_SHARE_MAX}" step="1" value="${percent}"`
        + ` data-on:change="el.checkValidity() && @post('${attr(url)}&percent=' + el.value)"/> %`
    + `</label>`
  );
}

const todoCount = (view: TrayView): string =>
  `<span id="todo-count">(${view.todos.filter((todo) => todo.state === 'none' || (todo.state !== 'failed' && todo.steps.length)).length})</span>`;
const count = (notices: Notice[]): number => notices.reduce((sum, entry) => sum + entry.events.length, 0);
const feedCount = (view: TrayView): string => `<span id="feed-count">(${count(view.notices)})</span>`;
const oldCount = (view: TrayView): string => `<span id="old-count">(${count(view.old)})</span>`;

/**
 * Everything on the tray page that changes by itself, each piece under its own
 * id: what `/api/tray-live` patches. Only these — a tab or a pane carries
 * data-class / data-show state the page owns, which a patch would reset.
 */
export function trayLive(view: TrayView): string {
  return `${feedCount(view)}${oldCount(view)}${todoCount(view)}${trayFeed(view)}${trayOld(view)}${trayTodos(view)}`;
}

const PANES = ['feed', 'todo', 'settings'];
const PANE_SIGNAL = `${JSON.stringify(PANES)}.find(p => p === localStorage.getItem('trayPane')) ?? 'feed'`;

export function buildTrayHtml(view: TrayView): string {
  const activity = terminalActivitySignals(view.activity);
  return '<!DOCTYPE html>\n' + (
    `<html lang="en">`
      + `<head>`
        + `<script src="/public/error-banner.ts"></script>`
        + `<meta charset="UTF-8"/>`
        + `<meta name="viewport" content="width=device-width, initial-scale=1"/>`
        + `<title>GitHub AI Dashboard</title>`
        + `<style>${TRAY_CSS}</style>`
        + columnWidthStyle(view.columnWidths)
      + `</head>`
      /* The open tab outlives a reload — a branch change from a TODO reloads the page — as the dashboard's tab does. */
      + `<body data-signals="{_pane: ${attr(PANE_SIGNAL)}, _old: false, _todoBusy: false, _promptOpen: false, _termOpen: false, _dialogOpen: false, _dialogFor: '', _dialogReady: false, _newClone: false, clonePath: '', _coOpen: false, _coFor: '', _coReady: false, _coBusy: false, coBranch: '', _promptFixed: localStorage.getItem('promptFixed') === 'true', _reload: false, _toastAt: '', _toastText: '', _toastN: 0, _streamError: null, _termActive: '${attr(activity._termActive)}', _termFrozen: '${attr(activity._termFrozen)}'}"`
        + ` data-effect="localStorage.setItem('trayPane', $_pane)">`
        + `<div hidden data-effect="$_streamError && console.error($_streamError)"></div>`
        + `<div hidden data-effect="$_reload && location.reload()"></div>`
        /* A shared row's "copied!" label, cleared 1.5s after the last one — as on the dashboard. */
        + `<div hidden data-effect="$_toastN && (clearTimeout(el.toastTimer), el.toastTimer = setTimeout(() => $_toastAt = '', 1500))"></div>`
        /* The window stays current by itself: this stream patches the two lists
            whenever they change, and a server that was restarted since the page
            was rendered answers "reload" instead — so new markup and styles
            arrive without restarting the tray app. Never gives up: the server
            being down for a while is the ordinary case (a restart). */
        + (view.live ? `<div hidden data-testid="tray-live" data-init="@get('${href('/api/tray-live', { build: view.build }, view.query)}', {retryMaxCount: Infinity})"></div>` : '')
        + `<main id="tray">`
          + `<header>`
            + `<h1>GitHub AI Dashboard</h1>`
            + `<a class="btn" data-testid="open-dashboard" href="/${attr(view.query ? `?${view.query}` : '')}" target="_blank" rel="noopener">Open dashboard</a>`
          + `</header>`
          + `<div id="_err" style="display:none">There are errors in dev console!!!</div>`
          + `<nav>`
            + `<button class="pane-tab active" data-testid="pane-feed" data-class:active="$_pane === 'feed'" data-on:click="$_pane = 'feed'">🔔 Notifications ${feedCount(view)}</button>`
            + `<button class="pane-tab" data-testid="pane-todo" data-class:active="$_pane === 'todo'" data-on:click="$_pane = 'todo'">TODO ${todoCount(view)}</button>`
            + `<button class="pane-tab" data-testid="pane-settings" data-class:active="$_pane === 'settings'" data-on:click="$_pane = 'settings'">⚙ Settings</button>`
          + `</nav>`
          + `<div data-show="$_pane === 'feed'">`
            + trayFeed(view)
            + `<button class="old-toggle" data-testid="old-toggle" data-on:click="$_old = !$_old"><span data-text="$_old ? '▾' : '▸'">▸</span> Old notifications ${oldCount(view)}</button>`
            + `<div data-show="$_old" style="display:none">`
              + trayOld(view)
            + `</div>`
          + `</div>`
          + `<div data-show="$_pane === 'todo'" style="display:none">`
            /* Outside the list the stream patches: the button keeps its own busy state. */
            + `<p class="feed-bar">`
              + `<span class="inline-action" data-testid="todo-refresh" title="Read every checkout again: steps found carried out are ticked, and the next ones named"`
                + ` data-indicator="_todoBusy" data-on:click="$_todoBusy || @post('${href('/api/todo-refresh', {}, view.query)}')">refresh</span>`
            + `</p>`
            + trayTodos(view)
          + `</div>`
          + `<div id="settings" data-testid="settings" data-show="$_pane === 'settings'" style="display:none">`
            + `<p>Show and notify about:</p>`
            + DASH_EVENT_KINDS.map((kind) => kindSwitch(kind, view.kinds.includes(kind), view.query)).join('')
            + `<p class="settings-gap">TODO order, the first group on top:</p>`
            + todoOrderSetting(view.todoOrder, view.query)
            + `<p class="settings-gap">Window size, in % of the screen:</p>`
            + shareInput('width', view.windowShare.width, view.query)
            + shareInput('height', view.windowShare.height, view.query)
          + `</div>`
        + `</main>`
        + promptHost()
        + terminalHost()
        /* What a row's checkout button opens, as on the dashboard. */
        + dialogHost()
        + checkoutDialogHost()
        + `<script type="module" src="/public/vendor/datastar-1.0.3.js"></script>`
        /* Defines the tmux-term element the terminals dialog is made of, as on the dashboard. */
        + `<script defer src="/public/terminal.ts"></script>`
      + `</body>`
    + `</html>`
  );
}

const TRAY_CSS = `
        * { box-sizing: border-box; }
        body { margin: 0; background: #0d1117; color: #e6edf3; font: 13px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; }
        header { position: sticky; top: 0; display: flex; align-items: center; gap: 8px; padding: 10px 12px; background: #161b22; border-bottom: 1px solid #30363d; }
        h1 { font-size: 14px; font-weight: 600; margin: 0; flex: 1; }
        .btn { font: inherit; color: #e6edf3; background: #21262d; border: 1px solid #30363d; border-radius: 6px; padding: 4px 10px; cursor: pointer; text-decoration: none; white-space: nowrap; }
        .btn:hover { background: #30363d; }
        #_err { color: #f85149; padding: 6px 12px; border-bottom: 1px solid #30363d; }
        #settings { padding: 10px 12px; background: #161b22; border-bottom: 1px solid #30363d; }
        #settings p { margin: 0 0 6px; color: #8b949e; }
        #settings .settings-gap { margin-top: 12px; }
        .todo-group td { padding: 8px 12px 4px; color: #8b949e; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; border-top: 1px solid #30363d; }
        .todo-order { margin: 0; padding: 0; list-style: none; }
        .todo-order li { display: flex; align-items: center; gap: 4px; padding: 2px 0; }
        .order-arrow { display: inline-block; width: 22px; font: inherit; color: #e6edf3; background: #21262d; border: 1px solid #30363d; border-radius: 4px; padding: 0; cursor: pointer; text-align: center; }
        span.order-arrow { visibility: hidden; }
        .share { display: flex; align-items: center; gap: 8px; padding: 2px 0; }
        .share span { width: 48px; }
        .share input { width: 64px; font: inherit; color: #e6edf3; background: #0d1117; border: 1px solid #30363d; border-radius: 6px; padding: 2px 6px; }
        .share input:invalid { border-color: #f85149; }
        .switch { display: block; padding: 2px 0; cursor: pointer; }
        .notice-why td { border-left: 3px solid #30363d; }
        .notice-why.blue td { border-left-color: #58a6ff; } .notice-why.red td { border-left-color: #f85149; }
        .notice-why.green td { border-left-color: #3fb950; } .notice-why.purple td { border-left-color: #bc8cff; }
        .event-line { position: relative; display: flex; align-items: baseline; gap: 8px; }
        .event-head { flex: 1; min-width: 0; display: flex; justify-content: space-between; gap: 8px; color: inherit; text-decoration: none; }
        .event-head:hover .event-kind { text-decoration: underline; }
        .event-kind { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .event-read { flex: none; }
        .event-convo { display: none; position: absolute; z-index: 20; top: 100%; left: 0; right: 0; max-height: 60vh; overflow: auto; padding: 6px 8px; font-size: 11px; line-height: 1.5; background: #161b22; border: 1px solid #30363d; border-radius: 6px; box-shadow: 0 4px 12px rgba(0,0,0,.5); }
        .event-line:hover .event-convo { display: block; }
        .event-convo .corr-entry { display: block; margin-bottom: 4px; color: #8b949e; }
        .event-convo .corr-entry.this { color: #e6edf3; }
        .event-convo .corr-author { color: #d29922; font-weight: 500; }
        .event-age { color: #8b949e; white-space: nowrap; }
        .event-row, .event-detail { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .event-detail { color: #8b949e; }
        .empty { padding: 24px 12px; color: #8b949e; text-align: center; }
        nav { display: flex; background: #161b22; border-bottom: 1px solid #30363d; }
        .pane-tab { flex: 1; font: inherit; color: #8b949e; background: none; border: none; border-bottom: 2px solid transparent; padding: 6px 0; cursor: pointer; }
        .pane-tab.active { color: #58a6ff; border-bottom-color: #58a6ff; }
        #todos { list-style: none; margin: 0; padding: 0; }
        .todo-check { cursor: pointer; margin: 0 4px 0 0; vertical-align: -1px; }
        .todo-done td { color: #8b949e; }
        .todo-done input { margin: 0 4px 0 0; vertical-align: -1px; }
        .todo-auto { font-size: 11px; color: #3fb950; }
        .todo-state { display: block; margin-top: 4px; color: #8b949e; font-style: italic; }
        .todo-state.failed { color: #f85149; font-style: normal; }
        #todos, table.feed { width: 100%; border-collapse: collapse; }
        #todos td, table.feed td { padding: 2px 12px; vertical-align: top; overflow-wrap: anywhere; }
        #todos tr.todo-step, table.feed tr.notice-why { padding: 8px 0 0; border-bottom: none; }
        #todos tr.todo-step td, table.feed tr.notice-why td { width: 100%; }
        #todos tr[data-testid="checkout-row"], table.feed tr:not(.notice-why) { padding: 2px 0 8px; }
        .todo-head { color: inherit; text-decoration: none; font-weight: 600; }
        .todo-head:hover { text-decoration: underline; }
        #todos .title-col, table.feed .title-col { color: #8b949e; }
        #todos .title-col a, #todos .ci-col a, table.feed .title-col a, table.feed .ci-col a { color: #58a6ff; text-decoration: none; }
        .status-col, .branch-col { position: relative; }
        /* This window has no correspondence lists for an archive to redraw. */
        table.feed [data-testid="archive-btn"] { display: none; }
        .feed-bar { margin: 0; padding: 6px 12px 0; text-align: right; }
        .old-toggle { display: block; width: 100%; font: inherit; text-align: left; color: #8b949e; background: #161b22; border: none; border-top: 1px solid #30363d; border-bottom: 1px solid #30363d; padding: 6px 12px; cursor: pointer; }
        .old-toggle:hover { color: #e6edf3; }
        #feed-old { opacity: .75; }
        .ci-col, .status-col, .branch-col { font-size: 11px; }${ROW_CSS}${PROMPT_CSS}${TERMINAL_CSS}${ARTIFACT_CSS}${DIALOG_CSS}${CHECKOUT_ACTIONS_CSS}
        /* One terminal fills this narrow window; the next is a swipe to the side. */
        .term-card { min-width: 100%; }
    `;
