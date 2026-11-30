// The page the tray app's window shows (tray/main.mjs loads `/tray`): the TODO
// panel (three next steps for every PR that is checked out somewhere, from the
// in-depth judge), the event feed, newest first, a link that opens the full
// dashboard in the browser, and the switches for which kinds of event are
// shown and notified about.
//
// A page like any other: the same two scripts as the dashboard, every
// interaction a data-* expression, and the A/B suite captures it at the
// window's size (ab-tests/tray-window.abtest.ts). Nothing in tray/ draws.
import { escapeHtml } from '../lib/helpers.ts';
import { DASH_EVENT_KINDS, type DashEvent, type DashEventKind, type Todo } from '../../shared/types.ts';
import { KIND_LABELS, headline } from './notification-view.ts';
import { href, toHomePath } from './row-render.ts';

export interface TrayView {
  /** One per PR the in-depth judge was asked about, in the order to show them. */
  todos: Todo[];
  /** Oldest first, as the service hands them out, and already narrowed to `kinds`. */
  events: DashEvent[];
  /** The kinds switched on. */
  kinds: DashEventKind[];
  /** Rendered against this clock, so "5m ago" is the caller's now. */
  now: number;
  /** The page query — see pageQuery(). */
  query: string;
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

function feedItem(event: DashEvent, now: number): string {
  const detail = [event.checks.join(', '), event.statusText].filter(Boolean).join(' — ');
  // target=_blank: the tray shell hands every new window to the real browser.
  return `<li class="event ${TONE[event.kind]}" data-testid="event">
            <a href="${escapeHtml(event.url)}" target="_blank" rel="noopener">
                <span class="event-head"><span class="event-kind">${escapeHtml(headline(event))}</span><span class="event-age">${ago(now - event.at)}</span></span>
                <span class="event-row">${escapeHtml(`${event.repo.split('/').pop()}#${event.number}`)} ${escapeHtml(event.title)}</span>
                ${detail ? `<span class="event-detail">${escapeHtml(detail)}</span>` : ''}
            </a>
        </li>`;
}

function todoItem(todo: Todo): string {
  const where = `${todo.repo.split('/').pop()}#${todo.number}`;
  const state = todo.state === 'running' ? '<span class="todo-state">opus is reading the checkout…</span>'
    : todo.state === 'failed' ? '<span class="todo-state failed">in-depth judgement failed — see dev console</span>' : '';
  const steps = todo.steps.map((step) => `<li><span class="step-title">${escapeHtml(step.title)}</span><span class="step-detail">${escapeHtml(step.detail)}</span></li>`).join('\n                ');
  return `<li class="todo ${escapeHtml(todo.statusClass)}" data-testid="todo">
            <a class="todo-head" href="${escapeHtml(todo.url)}" target="_blank" rel="noopener">
                <span class="event-kind">${escapeHtml(where)} ${escapeHtml(todo.title)}</span>
                <span class="event-detail">${escapeHtml(toHomePath(todo.clone))}</span>
            </a>
            ${todo.statusText ? `<p class="todo-status">${escapeHtml(todo.statusText)}</p>` : ''}
            ${state}
            ${steps ? `<ol class="steps">
                ${steps}
            </ol>` : ''}
        </li>`;
}

/** The TODO panel: per checked-out PR, what the in-depth judge found and its three options for what to do next. */
function trayTodos(todos: Todo[]): string {
  const items = todos.map(todoItem).join('\n        ');
  return `<ul id="todos" data-testid="todos">
        ${items || '<li class="empty">Nothing to do yet. A pull request shows up here once its branch is checked out in a clone on this machine or on a connected ssh host.</li>'}
    </ul>`;
}

/** The list itself, under one id: the settings route patches it in place when a switch changes what it holds. */
export function trayFeed(view: TrayView): string {
  const empty = view.kinds.length
    ? 'Nothing has happened yet. New comments, CI results and review requests show up here.'
    : 'Every kind of event is switched off.';
  const items = [...view.events].reverse().map((event) => feedItem(event, view.now)).join('\n        ');
  return `<ul id="feed" data-testid="feed">
        ${items || `<li class="empty">${empty}</li>`}
    </ul>`;
}

function kindSwitch(kind: DashEventKind, on: boolean, query: string): string {
  const url = (value: number) => href('/api/event-settings', { kind, on: value }, query);
  return `<label class="switch"><input type="checkbox" data-testid="kind-${kind}"${on ? ' checked' : ''}
                data-on:change="@post(el.checked ? '${url(1)}' : '${url(0)}')"> ${escapeHtml(KIND_LABELS[kind])}</label>`;
}

export function buildTrayHtml(view: TrayView): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
    <script src="/public/error-banner.ts"></script>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>GitHub AI Dashboard</title>
    <style>
        * { box-sizing: border-box; }
        body { margin: 0; background: #0d1117; color: #e6edf3; font: 13px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; }
        header { position: sticky; top: 0; display: flex; align-items: center; gap: 8px; padding: 10px 12px; background: #161b22; border-bottom: 1px solid #30363d; }
        h1 { font-size: 14px; font-weight: 600; margin: 0; flex: 1; }
        .btn { font: inherit; color: #e6edf3; background: #21262d; border: 1px solid #30363d; border-radius: 6px; padding: 4px 10px; cursor: pointer; text-decoration: none; white-space: nowrap; }
        .btn:hover { background: #30363d; }
        #_err { color: #f85149; padding: 6px 12px; border-bottom: 1px solid #30363d; }
        #settings { padding: 10px 12px; background: #161b22; border-bottom: 1px solid #30363d; }
        #settings p { margin: 0 0 6px; color: #8b949e; }
        .switch { display: block; padding: 2px 0; cursor: pointer; }
        #feed { list-style: none; margin: 0; padding: 0; }
        .event { border-bottom: 1px solid #21262d; border-left: 3px solid #30363d; }
        .event.blue { border-left-color: #58a6ff; } .event.red { border-left-color: #f85149; }
        .event.green { border-left-color: #3fb950; } .event.purple { border-left-color: #bc8cff; }
        .event a { display: block; padding: 8px 12px; color: inherit; text-decoration: none; }
        .event a:hover { background: #161b22; }
        .event-head { display: flex; justify-content: space-between; gap: 8px; }
        .event-kind { font-weight: 600; }
        .event-age { color: #8b949e; white-space: nowrap; }
        .event-row, .event-detail { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .event-detail { color: #8b949e; }
        .empty { padding: 24px 12px; color: #8b949e; text-align: center; }
        nav { display: flex; background: #161b22; border-bottom: 1px solid #30363d; }
        .pane-tab { flex: 1; font: inherit; color: #8b949e; background: none; border: none; border-bottom: 2px solid transparent; padding: 6px 0; cursor: pointer; }
        .pane-tab.active { color: #58a6ff; border-bottom-color: #58a6ff; }
        #todos { list-style: none; margin: 0; padding: 0; }
        .todo { padding: 8px 12px 10px; border-bottom: 1px solid #21262d; border-left: 3px solid #30363d; }
        .todo.good { border-left-color: #3fb950; } .todo.warning { border-left-color: #d29922; } .todo.bad { border-left-color: #f85149; }
        .todo-head { display: block; color: inherit; text-decoration: none; }
        .todo-head:hover .event-kind { text-decoration: underline; }
        .todo-head .event-kind { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .todo-status { margin: 4px 0 0; }
        .todo-state { display: block; margin-top: 4px; color: #8b949e; font-style: italic; }
        .todo-state.failed { color: #f85149; font-style: normal; }
        .steps { margin: 6px 0 0; padding-left: 20px; }
        .steps li { margin-top: 4px; }
        .step-title { display: block; font-weight: 600; }
        .step-detail { display: block; color: #8b949e; }
    </style>
</head>
<body data-signals="{_settings: false, _pane: 'todo', _streamError: null}">
    <div hidden data-effect="$_streamError && console.error($_streamError)"></div>
    <main id="tray">
    <header>
        <h1>GitHub AI Dashboard</h1>
        <button class="btn" data-testid="settings-toggle" data-on:click="$_settings = !$_settings">Settings</button>
        <a class="btn" data-testid="open-dashboard" href="/${view.query ? `?${view.query}` : ''}" target="_blank" rel="noopener">Open dashboard</a>
    </header>
    <div id="_err" style="display:none">There are errors in dev console!!!</div>
    <div id="settings" data-testid="settings" data-show="$_settings" style="display:none">
        <p>Show and notify about:</p>
        ${DASH_EVENT_KINDS.map((kind) => kindSwitch(kind, view.kinds.includes(kind), view.query)).join('\n        ')}
    </div>
    <nav>
        <button class="pane-tab active" data-testid="pane-todo" data-class:active="$_pane === 'todo'" data-on:click="$_pane = 'todo'">TODO (${view.todos.filter((todo) => todo.state !== 'failed' && todo.steps.length).length})</button>
        <button class="pane-tab" data-testid="pane-feed" data-class:active="$_pane === 'feed'" data-on:click="$_pane = 'feed'">Feed (${view.events.length})</button>
    </nav>
    <div data-show="$_pane === 'todo'">
    ${trayTodos(view.todos)}
    </div>
    <div data-show="$_pane === 'feed'" style="display:none">
    ${trayFeed(view)}
    </div>
    </main>
    <script type="module" src="/public/vendor/datastar-1.0.3.js"></script>
</body>
</html>`;
}
