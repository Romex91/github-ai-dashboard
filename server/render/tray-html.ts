// The page the tray app's window shows (tray/main.mjs loads `/tray`): the TODO
// panel (the next step for every PR that is checked out somewhere, from the
// in-depth judge, with a button that opens that checkout in VS Code), the event feed, newest first, a link that opens the full
// dashboard in the browser, the stream that keeps both lists current, and the switches for which kinds of event are
// shown and notified about.
//
// A page like any other: the same two scripts as the dashboard, every
// interaction a data-* expression, and the A/B suite captures it at the
// window's size (ab-tests/tray-window.abtest.ts). Nothing in tray/ draws.
import { peerSetting, type PeerView } from './peer-view.ts';
import { escapeHtml } from '../lib/helpers.ts';
import { DASH_EVENT_KINDS, TRAY_SHARE_MAX, TRAY_SHARE_MIN, type ArtifactRow, type ColumnLayouts, type ColumnWidthMap, type DashEvent, type DashEventKind, type DashItem, type HiddenCheckout, type Notice, type StackPlace, type TerminalActivities, type Todo, type TodoGroup, type TrayWindowShare } from '../../shared/types.ts';
import { KIND_LABELS, headline } from './notification-view.ts';
import { attr, attrs, columnWidthStyle, ctxFor, href, issueRow, itemRow, prRow, promptGear, ROW_CSS, stackLabel, terminalActivitySignals, type RowCtx } from './row-render.ts';
import { promptHost, PROMPT_CSS } from './prompt-view.ts';
import { terminalHost, TERMINAL_CSS } from './terminal-view.ts';
import { dialogHost, DIALOG_CSS } from './repo-picker-view.ts';
import { checkoutDialogHost, CHECKOUT_ACTIONS_CSS } from './checkout-actions-view.ts';
import { artifactFrameHost, checkoutWithArtifacts, ARTIFACT_CSS } from './artifact-view.ts';
import { columnsMenuHost, columnsMenuReopen, COLUMNS_MENU_CSS } from './column-menu-view.ts';
import { hostLoadValue, hostStyle, type PageHosts } from './host-view.ts';

export interface TrayView {
  /** The machines, for their colours and the load line of the checkout dialogs. */
  pageHosts: PageHosts;
  /** What waits on me, in the order to show it; null until the lists are read. */
  todos: Todo[] | null;
  /** VS Code is installed: a TODO's checkout gets a button to open it there. */
  vscode: boolean;
  /** The column widths dragged in the tray's rows and its terminals page's (viewResize). */
  columnWidths: ColumnWidthMap;
  /** How each kind of row lays out its columns. */
  columnLayouts: ColumnLayouts;
  /** repo short name → the colour the dashboard gives it. */
  repoColors: Record<string, string>;
  /** This machine's name, as every dashboard names it, and the dashboard's version. */
  machine: string;
  version: string;
  /** Which machine is the main host, for the Settings section. */
  peer: PeerView;
  /** Every artifact attached to a checkout: a TODO shows its checkout's. */
  artifacts: ArtifactRow[];
  /** The artifacts server, where their links lead. */
  artifactsOrigin: string;
  /** One per notification I have not marked as read, the latest first, already narrowed to `kinds`. */
  fresh: Notice[];
  /** The same for what I did mark as read: the old notifications. */
  old: Notice[];
  /** The comments the AI judged not worth telling me, read or not. */
  unimportant: Notice[];
  /** The kinds switched on. */
  kinds: DashEventKind[];
  /** The window's size, in percent of the screen. */
  windowShare: TrayWindowShare;
  /** The TODO groups, in the order the list shows them. */
  todoOrder: TodoGroup[];
  /** Each stacked PR's place in its stack, by html_url: said after its title in a notification's row and a TODO's. */
  stacks: Record<string, StackPlace>;
  /** Pieces of a path that keep a checkout off the dashboard (the Settings field). */
  ignoredCheckouts: string[];
  /** The browser's back and forward keys leave a terminal (terminal-keys.ts). */
  historyKeys: boolean;
  /** The checkouts hidden from the Checkouts tab, each with its `unhide` in Settings. */
  hiddenCheckouts: HiddenCheckout[];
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
  /** The TV page (`/tv`) at this machine's name on the local network (`name.local`), for a TV's browser on the same wifi. */
  tvByName: string;
  /** The same at each of its addresses: for a TV whose browser cannot look a `.local` name up. */
  tvUrls: string[];
  /** Whose rows these are: the tray's, or the TV page's, which ask the server for nothing (rowAttrs). */
  rowView: 'tray' | 'tv';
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
 * What the AI made of a notification, shown while the pointer is over its
 * line: for a comment, the conversation it belongs to with the line's own
 * comment marked; and why the AI thinks it does or does not need me — with the gear of the prompt that
 * decided, so a wrong call is one click from the rule that made it.
 */
function threadTooltip(event: DashEvent, view: TrayView): string {
  const judged = event.judged;
  if (judged?.prompt !== 'needsMe' || judged.failed) return '';
  const own = judged.thread.findLastIndex((entry) => !!entry.url && entry.url === event.url);
  const mine = own >= 0 ? own : judged.thread.length - 1;
  return (
    `<span class="event-convo" data-testid="event-convo">`
      + judged.thread.map((entry, at) => (
        `<span class="corr-entry${at === mine ? ' this' : ''}">`
          + `<span class="corr-author">@${escapeHtml(entry.author)}:</span> ${escapeHtml(entry.text)}`
        + `</span>`
      )).join('')
      + `<span class="event-verdict" data-testid="event-verdict">${judged.important ? 'Needs me' : 'Not for me'}: ${escapeHtml(judged.text)}${promptGear({ id: 'needsMe', event: event.key }, view.query)}</span>`
    + `</span>`
  );
}

/**
 * The line that says why a notification is there — a comment is who said it,
 * word for word — and the gear and `bad` of the AI that read it, when one did;
 * when, and its own "mark as read" (not on an old one).
 */
function eventLine(event: DashEvent, view: TrayView, read: boolean): string {
  const judged = event.judged;
  const tools = judged && !judged.failed ? promptGear({ id: judged.prompt, event: event.key }, view.query) : '';
  return (
    `<div class="event-line" data-testid="event-line">`
      // target=_blank: the tray shell hands every new window to the real browser.
      + `<a class="event-head" href="${escapeHtml(event.url)}" target="_blank" rel="noopener"${attrs({ title: (!threadTooltip(event, view) && headline(event)) || undefined })}>`
        + `<span class="event-kind" data-testid="event-why">${escapeHtml(headline(event))}</span>`
      + `</a>`
      + tools
      + (judged?.failed ? `<span class="event-detail event-failed" data-testid="event-ai-failed" data-ghd-error title="Click to copy">AI could not read it — see dev console</span>` : '')
      + `<span class="event-age">${ago(view.now - event.at)}</span>`
      + (!read ? (`<span class="inline-action event-read" data-testid="mark-read" title="Mark as read: move this line to the read notifications"`
        + ` data-on:click="@post('${href('/api/events-read', { key: event.key }, view.query)}')">✓</span>`) : '')
      + threadTooltip(event, view)
    + `</div>`
  );
}

/**
 * One notification: why it is there, and under it the row it is about, exactly
 * as its tab on the dashboard draws it (itemRow) — the status, the branch, the
 * failing checks and the buttons. A row is drawn once per page (its cells are
 * patched by id): a later notification about the same row names it in a line
 * instead.
 */
/** A row's context in the tray: with its PR's place in a stack, which no stack group around it says here. */
function trayCtx(row: DashItem, view: TrayView): RowCtx {
  const stack = view.stacks[row.html_url];
  return { ...ctxFor(row, view.query, view.vscode, view.columnLayouts, view.rowView), ...(stack && { stack }) };
}

function notice({ event, row, drawn }: Notice, view: TrayView): string {
  const repo = event.repo.split('/').pop() ?? event.repo;
  return (
    `<tr class="notice-why ${attr(TONE[event.kind])}" data-testid="event">`
        + `<td colspan="6">`
          + eventLine(event, view, event.read || event.judged?.important === false)
          + (!drawn ? `<a class="event-row" data-testid="event-row-again" href="${escapeHtml(row.html_url)}" target="_blank" rel="noopener">${escapeHtml(`${repo}#${event.number}`)} ${escapeHtml(event.title)}${stackLabel(view.stacks[row.html_url])}</a>` : '')
        + `</td>`
      + `</tr>`
      + (drawn ? itemRow(row, trayCtx(row, view), view.repoColors[repo] || '#8b949e') : '')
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
  const ctx = trayCtx(todo.row, view);
  const fromTab = ['mine', 'review', 'assigned-issue', 'created-issue'].includes(todo.row.section);
  return fromTab ? itemRow(todo.row, ctx, color) : todo.row.isIssue ? issueRow(todo.row, ctx, color) : prRow(todo.row, ctx, color, true);
}

/**
 * A review request checked out nowhere: one box that checks it out to a free
 * clone (the model picked it), where the in-depth judge then suggests how to
 * review it. No free clone: what to do instead.
 */
function checkoutOffer(todo: Todo, view: TrayView): string {
  const to = todo.checkoutTo;
  if (!to) return '';
  return (
    `<tr class="todo-step" data-testid="todo-checkout">`
      + `<td colspan="6">`
        + `<label title="Check this PR's branch out there; then the in-depth judge suggests what to do next">`
          + `<input type="checkbox" class="todo-check" id="todo-checkout-${attr(stepId(todo.subject, to.addr))}" data-testid="todo-checkout-check"`
          + ` data-on:change="@post('${href('/api/todo-checkout', { subject: todo.subject, to: to.addr }, view.query)}')"/> `
          + `checkout to <code>${escapeHtml(to.host)}:${escapeHtml(to.path)}</code></label>`
      + `</td>`
    + `</tr>`
  );
}

/** A TODO whose step is not known yet: its box, and loading... where the text will be. */
function loadingStep(): string {
  return `<tr class="todo-step" data-testid="todo-loading"><td colspan="6"><input type="checkbox" class="todo-check" disabled/> <span class="todo-head loading">loading...</span></td></tr>`;
}

/**
 * A step done by hand — no AI names it: "Review PR manually", "Reply to @…".
 * A review no AI could read has the error whole under it, so I see why
 * without opening the console. Ticked, it is crossed out and the error goes.
 */
function manualStep(todo: Todo, view: TrayView): string {
  const title = todo.manual;
  if (title === undefined) return '';
  // Ticked: it is crossed out at the end of the group (doneItem), not here.
  if (todo.done.some((step) => step.title === title)) return '';
  return (
    `<tr class="todo-step" data-testid="todo-manual">`
      + `<td colspan="6">`
        + `<input type="checkbox" class="todo-check" id="todo-manual-${attr(stepId(todo.subject, title))}" data-testid="todo-manual-check" title="Done: I did it myself"`
        + ` data-on:change="@post('${href('/api/todo-manual-done', { subject: todo.subject, title }, view.query)}')"/> `
        + (todo.url ? `<a class="todo-head" href="${escapeHtml(todo.url)}" target="_blank" rel="noopener">${escapeHtml(title)}</a>` : `<span class="todo-head">${escapeHtml(title)}</span>`)
        + (todo.failure === undefined ? '' : `<pre class="todo-error" data-testid="todo-error" data-ghd-error title="Click to copy">The AI could not read this pull request:\n${escapeHtml(todo.failure)}</pre>`)
      + `</td>`
    + `</tr>`
  );
}

/** The row a TODO is about: its checkout's when it is checked out, the PR's or issue's otherwise. Drawn once on the page. */
function todoRow(todo: Todo, view: TrayView): string {
  if (todo.state === 'none' || (todo.state === 'loading' && !todo.steps.length && todo.row.section !== 'checkout')) return rowTodo(todo, view);
  const repo = todo.repo.split('/').pop() ?? todo.repo;
  const ctx = trayCtx(todo.row, view);
  return checkoutWithArtifacts(todo.row, ctx, view.repoColors[repo] || '#8b949e', view.artifacts, view.artifactsOrigin);
}

/** Whether a TODO still has a box for me to tick: otherwise all of it is done, and it is drawn at the end of its group. */
function pending(todo: Todo): boolean {
  if (todo.state !== 'none') return true;
  return !!todo.checkoutTo || (todo.manual !== undefined && !todo.done.some((step) => step.title === todo.manual));
}

/**
 * The steps of a TODO I ticked, crossed out, at the end of its group — the
 * latest first. Under them its row, when the TODO has nothing left for me;
 * one still pending has its row drawn above, with its next step, and a row is
 * drawn once per page: the steps then link to the PR.
 */
function doneItem(todo: Todo, view: TrayView): string {
  if (!todo.done.length) return '';
  const done = pending(todo) ? `<span class="todo-done-of">${escapeHtml(todo.title)}:</span> ` : '';
  return (
    todo.done.map((step) => (
        `<tr class="todo-step todo-done" data-testid="todo-done-step">`
          + `<td colspan="6">`
            + `<input type="checkbox" checked disabled/> `
            + (todo.url && done ? `<a href="${escapeHtml(todo.url)}" target="_blank" rel="noopener">${done}</a>` : done)
            + `<s>${escapeHtml(step.title)}</s>`
          + `</td>`
        + `</tr>`
      )).join('')
      + (pending(todo) ? '' : todoRow(todo, view))
  );
}

/** Every item of a checked-out TODO's checklist but the open one drawn as its head: ticked ones crossed out (the AI's marked), open ones with a box of their own. Folded behind the count until it is clicked. */
function checklistRows(todo: Todo, view: TrayView, head: string): string {
  if (!todo.checklist) return '';
  const shown = ` data-show="$_todoOpen.t${stepId(todo.subject, '')}" style="display:none"`;
  return todo.checklist.items.filter((item) => item.title !== head).map((item, index) => (
    `<tr class="todo-step todo-item"${shown} data-testid="todo-item">`
      + `<td colspan="6">`
        + (item.done
          ? `<input type="checkbox" checked disabled/> <s>${escapeHtml(item.title)}</s>${item.done === 'judge' ? ' <span class="todo-by" title="The AI saw it done">marked done by AI</span>' : ''}`
          : `<input type="checkbox" class="todo-check" data-testid="todo-item-check" title="Done" data-on:change="@post('${href('/api/todo-manual-done', { subject: todo.subject, title: item.title }, view.query)}')"/> ` + renameable(todo, view, item.title, index))
        + ` <button class="todo-remove" data-testid="todo-remove" title="Take it off this checklist" data-on:click="@post('${href('/api/todo-remove', { subject: todo.subject, title: item.title }, view.query)}')">×</button>`
        + (item.added === 'judge' ? ' <span class="todo-by" title="The AI added it: the default checklist lacked it">added by AI</span>' : '')
      + `</td>`
    + `</tr>`
  )).join('');
}

/** An open item's text: a click turns it into a box, Enter renames it on this PR's list only. */
function renameable(todo: Todo, view: TrayView, title: string, index: number): string {
  const field = `t${stepId(todo.subject, '')}i${index}`;
  const post = `@post('${href('/api/todo-rename', { subject: todo.subject, from: title, field }, view.query)}', {filterSignals: {include: /^_todoName\\.${field}$/, exclude: /^$/}})`;
  return (
    `<span data-signals="${attr(JSON.stringify({ _todoRen: { [field]: false }, _todoName: { [field]: title } }))}"></span>`
    + `<span class="todo-rename" data-testid="todo-rename" title="Click to rename" data-show="${attr(`!$_todoRen.${field}`)}" data-on:click="${attr(`$_todoRen.${field} = true`)}">${escapeHtml(title)}</span>`
    + `<input class="todo-rename-box" data-testid="todo-rename-box" data-show="${attr(`$_todoRen.${field}`)}" style="display:none" data-bind="_todoName.${field}"`
    + ` data-on:keydown="${attr(`evt.key === 'Enter' ? ${post} : evt.key === 'Escape' && ($_todoRen.${field} = false)`)}"/>`
  );
}

/**
 * A box under a checked-out TODO's step: an item typed there and Enter joins
 * the end of its checklist. Each box has a signal of its own, and only that one
 * is sent, so typing in one TODO never shows in another.
 */
function addItem(todo: Todo, view: TrayView): string {
  if (!todo.checklist) return '';
  const field = `t${stepId(todo.subject, '')}`;
  const post = `@post('${href('/api/todo-add', { subject: todo.subject, field }, view.query)}', {filterSignals: {include: /^_todoNew\\.${field}$/, exclude: /^$/}})`;
  return (
    `<tr class="todo-step todo-add-row" data-show="$_todoOpen.${field}" style="display:none">`
      + `<td colspan="6">`
        + `<input class="todo-add" data-testid="todo-add" placeholder="+ add a TODO item, Enter" data-bind="_todoNew.${field}"`
        + ` data-on:keydown="${attr(`evt.key === 'Enter' && ${post}`)}"/>`
      + `</td>`
    + `</tr>`
  );
}

/** A TODO that still has a box for me: the box, then its row. What I already ticked is in doneItem. */
function todoItem(todo: Todo, view: TrayView): string {
  if (!pending(todo)) return '';
  if (todo.state === 'none') return manualStep(todo, view) + checkoutOffer(todo, view) + todoRow(todo, view);
  // Not known yet, and not a checkout's (whose row is drawn below as one): the row it will be about.
  if (todo.state === 'loading' && !todo.steps.length && todo.row.section !== 'checkout') return loadingStep() + todoRow(todo, view);
  const step = todo.steps[0];
  const ctx = trayCtx(todo.row, view);
  const stepsPrompt = todo.group === 'review' ? 'reviewSteps' : 'nextSteps';
  return (
      // No step named yet: loading... while the judge reads, a box of my own once it has failed or named nothing.
      (!step ? (todo.state === 'loading' ? loadingStep() : manualStep(todo, view)) : (
        `<tr class="todo-step" data-testid="todo">`
          + `<td colspan="6">`
            /* Ticking it finishes the step: the server answers with the list redrawn, this step crossed out above the next one. */
            + `<input type="checkbox" class="todo-check" id="todo-check-${attr(stepId(todo.subject, step.title))}" data-testid="todo-check" title="Done: cross this step out and show the next one"`
            + ` data-on:change="@post('${href('/api/todo-done', { subject: todo.subject }, view.query)}')"/> `
            + (todo.url ? `<a class="todo-head" data-testid="todo-step" href="${escapeHtml(todo.url)}" target="_blank" rel="noopener" title="${escapeHtml(step.detail)}">${escapeHtml(step.title)}</a>` : `<span class="todo-head" data-testid="todo-step" title="${escapeHtml(step.detail)}">${escapeHtml(step.title)}</span>`)
            // A review request's steps come from the review prompt (the in-depth judge picks it for the same PRs).
            + (todo.checklist ? ` <button class="todo-count todo-toggle" data-testid="todo-count" title="Show the whole checklist" data-signals="${attr(`{_todoOpen: {t${stepId(todo.subject, '')}: false}}`)}" data-on:click="${attr(`$_todoOpen.t${stepId(todo.subject, '')} = !$_todoOpen.t${stepId(todo.subject, '')}`)}">${todo.checklist.done} of ${todo.checklist.total} done ▾</button>` : '')
            + promptGear(todo.url ? { id: stepsPrompt, url: todo.url } : { id: stepsPrompt, key: ctx.key }, view.query)
            + (todo.state === 'running' ? `<span class="todo-state" data-testid="todo-running">checking this again…</span>` : '')
            + (todo.state === 'failed' ? `<span class="todo-state failed" data-ghd-error title="Click to copy">in-depth judgement failed — see dev console</span>` : '')
          + `</td>`
        + `</tr>`))
      + (step ? checklistRows(todo, view, step.title) : '')
      + addItem(todo, view)
      + todoRow(todo, view)
  );
}

/**
 * The TODO panel, group by group in the order the settings give: what waits on
 * my reply, what I was asked to review, my own PRs. A checked-out one shows the
 * step to take next and its checkout's row; any other, its own row.
 */
export function trayTodos(view: TrayView): string {
  if (!view.todos) return `<p id="todos" data-testid="todos" class="empty">loading...</p>`;
  const all = view.todos;
  if (!all.length) return `<p id="todos" data-testid="todos" class="empty">Nothing waits on you: no unanswered correspondence, no review requests, no open pull requests of yours.</p>`;
  const groups = view.todoOrder.map((group) => [group, all.filter((todo) => todo.group === group)] as const).filter(([, todos]) => todos.length);
  return (
    `<table id="todos" class="cw-view" data-testid="todos"><tbody>`
      + groups.map(([group, todos]) => (
        `<tr class="todo-group" data-testid="todo-group-${attr(group)}"><td colspan="6">${escapeHtml(GROUP_LABELS[group])} (${todos.length})</td></tr>`
          + todos.map((todo) => todoItem(todo, view)).join('')
          // What I ticked comes after everything still to do.
          + todos.map((todo) => doneItem(todo, view)).join('')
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
  // The newest notification on the page: "mark all" never reaches past what was shown.
  const newest = Math.max(0, ...view.fresh.map((entry) => entry.event.at));
  return (
    `<div id="feed" data-testid="feed">`
      + (view.fresh.length ? `<p class="feed-bar"><span class="inline-action" data-testid="mark-all-read" data-on:click="@post('${href('/api/events-read', { upTo: newest }, view.query)}')">mark all as read</span></p>`
            + `<table class="feed cw-view"><tbody>${view.fresh.map((entry) => notice(entry, view)).join('')}</tbody></table>` : `<p class="empty">${!view.kinds.length ? 'Every kind of event is switched off.' : view.old.length ? 'Nothing new.' : 'Nothing happened in the last 7 days. New comments, CI results and review requests show up here.'}`
            + `</p>`)
    + `</div>`
  );
}

/** The TV page's notifications: what I have not read, then what I have, dimmed. No buttons: a TV is only looked at. */
export function tvFeed(view: TrayView): string {
  if (!view.fresh.length && !view.old.length) return `<p class="empty">Nothing happened in the last 7 days.</p>`;
  return (view.fresh.length ? `<table class="feed cw-view"><tbody>${view.fresh.map((entry) => notice(entry, view)).join('')}</tbody></table>` : `<p class="empty">Nothing new.</p>`)
    + (view.old.length ? `<div class="tv-old"><table class="feed cw-view"><tbody>${view.old.map((entry) => notice(entry, view)).join('')}</tbody></table></div>` : '');
}

/** What I marked as read, the latest first. Folded away by the page (`_old`), so under its own id: the fold is not patched. */
function trayOld(view: TrayView): string {
  return (
    `<div id="feed-old" data-testid="feed-old">`
      + (view.old.length ? `<table class="feed cw-view"><tbody>${view.old.map((entry) => notice(entry, view)).join('')}</tbody></table>` : `<p class="empty">Nothing marked as read yet.</p>`)
    + `</div>`
  );
}

/** The comments the AI judged not worth telling me: folded away (`_unimportant`), so a wrong call can be found, and its gear fixed. */
function trayUnimportant(view: TrayView): string {
  return (
    `<div id="feed-unimportant" data-testid="feed-unimportant">`
      + (view.unimportant.length ? `<table class="feed cw-view"><tbody>${view.unimportant.map((entry) => notice(entry, view)).join('')}</tbody></table>` : `<p class="empty">The AI has not set any comment aside.</p>`)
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

/** Off: a terminal takes Alt+← / Alt+→ (a shell's word jump). On: the browser does, and goes back or forward. */
function historyKeysSwitch(on: boolean, query: string): string {
  const url = (value: number) => href('/api/terminal-keys', { on: value }, query);
  return (
    `<p class="settings-gap">Terminals:</p>`
    + `<label class="switch" title="Alt+← / Alt+→ (Cmd+← / Cmd+→, Cmd+[ / Cmd+] on a Mac) go to the browser, not to the shell. Applies to terminals opened after the change.">`
      + `<input type="checkbox" data-testid="history-keys"${attrs({ checked: on })}`
        + ` data-on:change="@post(el.checked ? '${attr(url(1))}' : '${attr(url(0))}')"/>`
      + ` Back / forward keys leave the terminal`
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

const hiddenCount = (view: TrayView): string => `<span id="hidden-count">(${view.hiddenCheckouts.length})</span>`;

/** The hidden checkouts in Settings, each with its `unhide`: under its own id, as a hide on the dashboard changes it. */
function hiddenCheckoutsSetting(view: TrayView): string {
  return (
    `<ul id="hidden-checkouts" class="hidden-checkouts" data-testid="hidden-checkouts">`
      + (view.hiddenCheckouts.length
        ? view.hiddenCheckouts.map(({ id, label }) => `<li>${escapeHtml(label)} `
          + `<span class="inline-action" data-testid="checkout-unhide" data-on:click="@post('${href('/api/checkout-unhide', { id }, view.query)}')">unhide</span></li>`).join('')
        : `<li class="empty-inline">None. A checkout's <b>hide</b>, next to its path on the Checkouts tab, puts it here.</li>`)
    + `</ul>`
  );
}

const todoCount = (view: TrayView): string =>
  `<span id="todo-count">(${view.todos?.length ?? '…'})</span>`;
const feedCount = (view: TrayView): string => `<span id="feed-count">(${view.fresh.length})</span>`;
const oldCount = (view: TrayView): string => `<span id="old-count">(${view.old.length})</span>`;
const unimportantCount = (view: TrayView): string => `<span id="unimportant-count">(${view.unimportant.length})</span>`;

/**
 * Everything on the tray page that changes by itself, each piece under its own
 * id: what `/api/tray-live` patches. Only these — a tab or a pane carries
 * data-class / data-show state the page owns, which a patch would reset.
 */
export function trayLive(view: TrayView): string {
  return `${feedCount(view)}${oldCount(view)}${unimportantCount(view)}${todoCount(view)}${hiddenCount(view)}${trayFeed(view)}${trayOld(view)}${trayUnimportant(view)}${trayTodos(view)}${hiddenCheckoutsSetting(view)}${peerSetting(view.peer)}`;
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
        + hostStyle(view.pageHosts)
        + columnWidthStyle(view.columnWidths)
      + `</head>`
      /* The open tab outlives a reload — a branch change from a TODO reloads the page — as the dashboard's tab does. */
      + `<body data-signals="{_pane: ${attr(PANE_SIGNAL)}, _old: false, _hiddenOpen: false, _unimportant: false, _todoBusy: false, _promptOpen: false, _termOpen: false, _artOpen: false, _dialogOpen: false, _dialogFor: '', _dialogReady: false, _newClone: false, clonePath: '', _coOpen: false, _coFor: '', _coReady: false, _coBusy: false, coBranch: '', _promptFixed: localStorage.getItem('promptFixed') === 'true', _reload: false, _toastAt: '', _toastText: '', _toastN: 0, _streamError: null, _termActive: '${attr(activity._termActive)}', _termFrozen: '${attr(activity._termFrozen)}', _hostLoad: ${hostLoadValue(view.pageHosts)}}"`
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
            + `<button class="old-toggle" data-testid="unimportant-toggle" data-on:click="$_unimportant = !$_unimportant"><span data-text="$_unimportant ? '▾' : '▸'">▸</span> classified by AI as unimportant ${unimportantCount(view)}</button>`
            + `<div data-show="$_unimportant" style="display:none">`
              + trayUnimportant(view)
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
            + `<p class="settings-machine" data-testid="settings-machine">This machine: <b>${escapeHtml(view.machine)}</b> · dashboard ${escapeHtml(view.version)}</p>`
            + peerSetting(view.peer)
            + `<p class="settings-gap">Show and notify about:</p>`
            + DASH_EVENT_KINDS.map((kind) => kindSwitch(kind, view.kinds.includes(kind), view.query)).join('')
            + historyKeysSwitch(view.historyKeys, view.query)
            + `<p class="settings-gap">TODO order, the first group on top:</p>`
            + todoOrderSetting(view.todoOrder, view.query)
            + `<p class="settings-gap">Ignore checkouts whose path contains (comma-separated) — never listed or read, here or on the ssh hosts. Start a piece with a machine name to ignore it there only (<code>${escapeHtml(view.machine)}:~/scratch</code>):</p>`
            + `<input type="text" class="ignored-checkouts" data-testid="ignored-checkouts" placeholder="e.g. _control, _experiment" value="${attr(view.ignoredCheckouts.join(', '))}"`
              // href() ends in '?' or in the page query: the typed value goes after it.
              + ` data-on:change="@post('${attr(href('/api/ignored-checkouts', {}, view.query) + (view.query ? '&' : ''))}pieces=' + encodeURIComponent(el.value))"/>`
            + `<button class="old-toggle settings-fold" data-testid="hidden-toggle" data-on:click="$_hiddenOpen = !$_hiddenOpen"><span data-text="$_hiddenOpen ? '▾' : '▸'">▸</span> Show hidden checkouts ${hiddenCount(view)}</button>`
            + `<div data-show="$_hiddenOpen" style="display:none">${hiddenCheckoutsSetting(view)}</div>`
            + `<p class="settings-gap">Window size, in % of the screen:</p>`
            + shareInput('width', view.windowShare.width, view.query)
            + shareInput('height', view.windowShare.height, view.query)
            + `<p class="settings-gap">TV page — open it in a TV's browser on the same wifi (made for 4K: Checkouts, Notifications, TODO and the plugin tabs in four parts):</p>`
            // The address first: a TV's browser may not look `.local` names up at all (the user's answered ERR_NAME_NOT_RESOLVED).
            + view.tvUrls.map((url) => `<code class="tv-url" data-testid="tv-url">${escapeHtml(url)}</code>`).join('')
            + `<p>Or by name, which outlives a new address from the router, if the TV's browser can look a .local name up:</p>`
            + `<code class="tv-url" data-testid="tv-url-name">${escapeHtml(view.tvByName)}</code>`
            + `<a class="inline-action" data-testid="tv-preview" href="/tv${attr(view.query ? `?${view.query}` : '')}" target="_blank" rel="noopener">preview here</a>`
          + `</div>`
        + `</main>`
        + promptHost()
        + columnsMenuHost() + columnsMenuReopen(view.query)
        + terminalHost()
        + artifactFrameHost()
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

export const TRAY_CSS = `
        * { box-sizing: border-box; }
        body { margin: 0; background: #0d1117; color: #e6edf3; font: 13px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; }
        header { position: sticky; top: 0; display: flex; align-items: center; gap: 8px; padding: 10px 12px; background: #161b22; border-bottom: 1px solid #30363d; }
        h1 { font-size: 14px; font-weight: 600; margin: 0; flex: 1; }
        .btn { font: inherit; color: #e6edf3; background: #21262d; border: 1px solid #30363d; border-radius: 6px; padding: 4px 10px; cursor: pointer; text-decoration: none; white-space: nowrap; }
        .btn:hover { background: #30363d; }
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
        .settings-fold { margin-top: 12px; padding: 6px 0; border: none; background: none; }
        .hidden-checkouts { margin: 4px 0 0; padding: 0; list-style: none; }
        .hidden-checkouts li { padding: 3px 0; color: #c9d1d9; overflow-wrap: anywhere; }
        .hidden-checkouts .empty-inline { color: #8b949e; }
        .tv-url { display: block; margin: 0 0 6px; color: #e6edf3; font-size: 14px; user-select: all; }
        .notice-why td { border-left: 3px solid #30363d; }
        .notice-why.blue td { border-left-color: #58a6ff; } .notice-why.red td { border-left-color: #f85149; }
        .notice-why.green td { border-left-color: #3fb950; } .notice-why.purple td { border-left-color: #bc8cff; }
        .event-line { position: relative; display: flex; align-items: baseline; gap: 8px; }
        .event-head { flex: 1; min-width: 0; display: flex; color: inherit; text-decoration: none; }
        .event-head:hover .event-kind { text-decoration: underline; }
        .event-kind { min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .event-read, .event-line .prompt-tools { flex: none; }
        .event-verdict { display: block; margin-top: 6px; padding-top: 4px; border-top: 1px solid #30363d; color: #e6edf3; }
        .event-failed { color: #f85149; flex: none; }
        a.event-row { color: #8b949e; text-decoration: none; padding-bottom: 6px; }
        a.event-row:hover { text-decoration: underline; }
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
        .ignored-checkouts { width: 100%; max-width: 420px; box-sizing: border-box; }
        .stack-place { color: #a371f7; white-space: nowrap; }
        .todo-error { margin: 4px 0 0 20px; padding: 6px 8px; white-space: pre-wrap; word-break: break-word; color: #f85149; background: #2d1517; border-radius: 4px; font-size: 11px; max-height: 160px; overflow: auto; }
        .todo-done td { color: #8b949e; }
        .todo-done input { margin: 0 4px 0 0; vertical-align: -1px; }
        .todo-done-of { color: #8b949e; }
        .todo-state { display: block; margin-top: 4px; color: #8b949e; font-style: italic; }
        .todo-state.failed { color: #f85149; font-style: normal; }
        #todos, table.feed { width: 100%; border-collapse: collapse; }
        #todos td, table.feed td { padding: 2px 12px; vertical-align: top; overflow-wrap: anywhere; }
        #todos tr.todo-step, table.feed tr.notice-why { padding: 8px 0 0; border-bottom: none; }
        #todos tr.todo-step td, table.feed tr.notice-why td { width: 100%; }
        /* A notification's one line shrinks to the window, ellipsis and all, rather than widening the list. */
        table.feed { table-layout: fixed; }
        table.feed tr.notice-why td { min-width: 0; }
        #todos tr[data-testid="checkout-row"], table.feed tr:not(.notice-why) { padding: 2px 0 8px; }
        .todo-head { color: inherit; text-decoration: none; font-weight: 600; }
        .todo-item td { padding-left: 22px !important; color: #c9d1d9; }
        .todo-item s { color: #8b949e; }
        .todo-by { font-size: 11px; color: #8b949e; border: 1px solid #30363d; border-radius: 3px; padding: 0 3px; }
        .todo-toggle { background: transparent; border: 1px solid #30363d; border-radius: 4px; cursor: pointer; padding: 0 5px; }
        .todo-rename { cursor: text; }
        .todo-rename:hover { text-decoration: underline dotted #8b949e; }
        .todo-rename-box { width: 50%; background: transparent; border: 1px solid #58a6ff; border-radius: 4px; color: inherit; font: inherit; padding: 1px 4px; }
        .todo-remove { background: none; border: none; color: #8b949e; cursor: pointer; font-size: 13px; padding: 0 4px; visibility: hidden; }
        tr.todo-item:hover .todo-remove { visibility: visible; }
        .todo-remove:hover { color: #f85149; }
        .todo-count { color: #8b949e; font-size: 12px; margin-left: 4px; }
        .todo-add { margin-left: 22px; width: 60%; background: transparent; border: 1px dashed #30363d; border-radius: 4px; color: inherit; padding: 2px 6px; font: inherit; font-size: 12px; }
        .todo-head.loading { color: #8b949e; font-style: italic; font-weight: 400; }
        .todo-head:hover { text-decoration: underline; }
        #todos .title-col, table.feed .title-col { color: #8b949e; }
        #todos .title-col a, #todos .ci-col a, table.feed .title-col a, table.feed .ci-col a { color: #58a6ff; text-decoration: none; }
        .status-col, .branch-col { position: relative; }
        /* This window has no correspondence lists for an archive to redraw. */
        table.feed [data-testid="archive-btn"] { display: none; }
        .feed-bar { margin: 0; padding: 6px 12px 0; text-align: right; }
        .old-toggle { display: block; width: 100%; font: inherit; text-align: left; color: #8b949e; background: #161b22; border: none; border-top: 1px solid #30363d; border-bottom: 1px solid #30363d; padding: 6px 12px; cursor: pointer; }
        .old-toggle:hover { color: #e6edf3; }
        #feed-old, #feed-unimportant { opacity: .75; }
        .ci-col, .status-col, .branch-col { font-size: 11px; }${ROW_CSS}${PROMPT_CSS}${COLUMNS_MENU_CSS}${TERMINAL_CSS}${ARTIFACT_CSS}${DIALOG_CSS}${CHECKOUT_ACTIONS_CSS}
        /* One terminal fills this narrow window; the next is a swipe to the side. */
        .term-card { min-width: 100%; }
    `;
