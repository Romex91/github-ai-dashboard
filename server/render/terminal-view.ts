// Every tmux terminal of ONE checkout, side by side: the body of the terminals
// page (terminals-page-html.ts), with a back button to where the user came from.
//
// The one place it is still a dialog is the branch-change QUESTION, over the
// page that asked it: the terminals the change would end, and the yes. Its
// cross is the no.
//
// The server draws the frame — which terminals exist, what they are called,
// the buttons. What is INSIDE a terminal is the one thing on the page it does
// not draw: `<tmux-term>` is a custom element (public/terminal.ts) that opens
// the stream named in its attributes and hands the bytes to xterm.js.
import { ago, escapeHtml } from '../lib/helpers.ts';
import { parseCloneAddr, rowKey, type Attention, type PortForward, type ColumnLayouts, type Todo, type DashItem, type TerminalArtifacts, type TerminalList, type TmuxSession, type StatusClass, type DraftAside } from '../../shared/types.ts';
import { attr, attrs, checkoutRow, closeCross, ctxFor, href, jsString, promptGear, rowSlot } from './row-render.ts';
import { artifactUrl, terminalArtifactBlocks, terminalBar } from './artifact-view.ts';
import { addItem, checklistRows, checklistToggle, CHECKLIST_CSS, stepId, TERMINALS_PAGE } from './checklist-view.ts';

/**
 * Close the dialog AND drop its terminals. Hiding alone would leave every
 * `<tmux-term>` connected, each holding a tmux client open for a dialog nobody
 * sees; removing the elements is what lets go of them.
 */
const CLOSE = `$_termOpen = false; document.getElementById('term-list').replaceChildren()`;

/** The question's dialog as a page ships it: closed and empty, filled when a branch change has to ask. */
export function terminalHost(): string {
  return (
    `<div id="term-host" data-testid="term-host" style="display:none" data-show="$_termOpen">`
      + `<div class="dlg-overlay" data-testid="term-overlay" data-on:click="${attr(CLOSE)}"></div>`
      + `<div id="term-modal" class="term-modal" data-testid="term-modal"><div id="term-list"></div></div>`
    + `</div>`
  );
}

export interface TerminalDialog {
  /** The checkout, as a clone address. */
  addr: string;
  /** Where it is, as every dashboard shows it (`machine:~/path`). */
  shown: string;
  list: TerminalList;
  query: string;
  /** VS Code is installed: the checkout's open-in-VS Code button, as on its row. */
  vscode: boolean;
  /** How each kind of row lays out its columns: the checkout's row follows its kind's. */
  columnLayouts: ColumnLayouts;
  /** Offer to show terminal titles in VS Code (see vscode-settings.ts). */
  tabTitle?: boolean;
  /** The browser's back and forward keys go to the browser, not to the program in a terminal (terminal-keys.ts). */
  historyKeys: boolean;
  /** The checkout's row as the Checkouts tab draws it. Null for a checkout the lists do not hold. */
  checkout: DashItem | null;
  /** repo short name → the colour the dashboard gives it. */
  repoColors: Record<string, string>;
  /** The checkout's artifacts, by the terminal they came from. */
  terminalArtifacts: TerminalArtifacts;
  /** The checkouts whose status is red, the latest first: the button in the head and its list. */
  attention: Attention;
  /** The checkout's TODO, when it has a checklist: the header's TODOs button unfolds it. */
  todo: Todo | undefined;
  /** The ports the checkout shows the user (`scripts/ports`), and where each opens here. */
  ports: PortForward[];
  /** The prompts that check the agents in these terminals (the hooks'), each opened in its own editor from the gear under them. */
  hookPrompts: { id: string; title: string }[];
  /** Whether the dialog keeps its row current over a stream of its own. Off where a page must go quiet to be measured. */
  live: boolean;
  /**
   * Set when the dialog is a QUESTION: `branch` is about to be checked out in
   * this clone for the row `key`, and that would end these terminals and
   * delete `artifacts` artifacts and, with `log`, the agents' log.
   * `checkoutRow`: the row is the checkout itself (its "change branch"
   * dialog), not a PR checked out in it.
   */
  confirm?: { key: string; branch: string; artifacts: number; changes: number; log: boolean; checkoutRow?: boolean };
}

/** `$3` → `3`: tmux's session id as something an element id can hold. */
const domId = (session: TmuxSession): string => session.id.replace(/\W/g, '');

/** `$3` → `t3`: tmux's session id as a key of the `_termNames` signal. */
const nameKey = (id: string): string => `t${id.replace(/\W/g, '')}`;

/** Every terminal's name, by session id, as the `_termNames` signal the titles show: sent by the row's stream as names change. */
export function terminalNameSignals(names: Record<string, string>): string {
  return JSON.stringify({ _termNames: Object.fromEntries(Object.entries(names).map(([id, name]) => [nameKey(id), name])) });
}

/** The drafts put aside, as the `_drafts` signal their warnings read: '' for none. */
export function draftSignals(drafts: Record<string, DraftAside | null>): string {
  return JSON.stringify({ _drafts: Object.fromEntries(Object.entries(drafts).map(([id, draft]) => [nameKey(id), draft ? { on: true, room: draft.room, text: draftStart(draft.text) } : { on: false, room: false, text: '' }])) });
}

/** The beginning of a draft, on one line. */
const DRAFT_SHOWN = 40;
function draftStart(text: string): string {
  const line = [...text.replace(/\s+/g, ' ').trim()];
  return line.length > DRAFT_SHOWN ? `${line.slice(0, DRAFT_SHOWN).join('').trimEnd()}…` : line.join('');
}

/** The user put a draft aside (Ctrl+S): with a second one in the input box, their answers from the dashboard wait. The words are the user's (2026-12-24). */
function draftWarning(at: { clonePath: string; id: string }, query: string): string {
  const draft = `$_drafts.${nameKey(at.id)}`;
  const dialog = `draft-clear-${at.id.replace(/\W/g, '')}`;
  const named = `(${draft}.text ? ' "' + ${draft}.text + '"' : '')`;
  return (
    `<div class="term-draft" data-testid="term-draft" style="display:none" data-signals__ifmissing="${attr(`{_drafts: {${nameKey(at.id)}: {on: false, room: false, text: ''}}}`)}" data-show="${draft}.on">`
      + `<span class="term-draft-text" data-text="${attr(`'Draft message' + ${named} + ' may block some features of the dashboard.'`)}"></span>`
      + `<button class="inline-action term-draft-clear" data-testid="term-draft-clear" title="Delete the draft" data-on:click="document.getElementById('${dialog}').showModal()">clear</button>`
      + `<button class="inline-action" data-testid="term-draft-restore" data-attr:disabled="!${draft}.room" data-attr:title="${attr(`${draft}.room ? 'Put the draft back into the input box' : 'Send or clear the text in the input box first'`)}" data-on:click="@post('${href('/api/terminals/draft-restore', at, query)}')">restore draft</button>`
      + `<dialog class="term-draft-dialog" id="${dialog}" data-testid="term-draft-dialog">`
        + `<div class="dlg-title" data-text="${attr(`'Are you sure you want to delete the draft' + ${named} + '?'`)}"></div>`
        + `<div class="dlg-subtitle">It cannot be brought back. Text in the input box stays.</div>`
        + `<div class="dlg-footer">`
          + `<button class="dlg-btn" data-on:click="el.closest('dialog').close()">Cancel</button>`
          + `<button class="dlg-btn co-delete-confirm" data-testid="term-draft-confirm" data-on:click="${attr(`el.closest('dialog').close(); @post('${href('/api/terminals/draft-clear', at, query)}')`)}">Delete draft</button>`
        + `</div>`
      + `</dialog>`
    + `</div>`
  );
}

/**
 * The top edge of the bar under every terminal (its artifacts and questions),
 * dragged to make the bar taller or shorter. One height for every terminal's
 * bar, kept in the browser (localStorage) for the next visit.
 */
const ARTS_GRIP = `<div class="term-arts-grip" data-testid="term-arts-grip" title="Drag to resize the artifacts and questions"`
  + ` data-signals__ifmissing="${attr(`{_artsH: +localStorage.getItem('termArtsH') || 0}`)}"`
  + ` data-on:pointerdown="${attr(`evt.preventDefault(); const bar = el.nextElementSibling, y0 = evt.clientY, h0 = bar.getBoundingClientRect().height;`
    + ` const move = (e) => { $_artsH = Math.max(40, Math.round(h0 + y0 - e.clientY)) };`
    + ` window.addEventListener('pointermove', move); window.addEventListener('pointerup', () => { window.removeEventListener('pointermove', move); localStorage.setItem('termArtsH', $_artsH) }, {once: true})`)}"></div>`;

function card(addr: string, session: TmuxSession, query: string, historyKeys: boolean, artifacts: string): string {
  const at = { clonePath: addr, id: session.id };
  // data-ignore-morph: xterm.js builds its own DOM inside the element, and a
  // later patch of the dialog (a new terminal, a rename) must leave it alone.
  return (
    // Its width, dragged at its right edge (CSS resize), kept in this browser for the next visit: a signal, so a redraw of the list keeps it too.
    `<div class="term-card" id="term-card-${domId(session)}" data-testid="term-card"`
      + ` data-signals__ifmissing="${attr(`{_termW: {${nameKey(session.id)}: localStorage.getItem('termW:${nameKey(session.id)}') || ''}}`)}"`
      + ` data-style:width="$_termW.${nameKey(session.id)}"`
      + ` data-on:pointerup="${attr(`el.style.width && el.style.width !== $_termW.${nameKey(session.id)} && ($_termW.${nameKey(session.id)} = el.style.width, localStorage.setItem('termW:${nameKey(session.id)}', el.style.width))`)}">`
      + `<div class="term-title">`
        // The name, or — after its ✎ — a field for a new one: Enter applies it, Escape or leaving the field gives up.
        // A name the user typed has no AI behind it, so no gear and no bad: a red cross gives the AI the naming back.
        + `<span class="term-label" data-show="${attr(`$_termRenaming !== '${domId(session)}'`)}">`
          // The name is the row stream's (terminalNameSignals): the same one the artifacts are grouped under.
          + `<span class="term-name" data-testid="term-name" data-signals="${attr(`{_termNames: {${nameKey(session.id)}: ${jsString(session.name)}}}`)}" data-text="$_termNames.${nameKey(session.id)}">${escapeHtml(session.name)}</span>`
          + `<span class="term-edit" data-testid="term-rename" role="button" title="Type a name for this terminal" data-on:click="${attr(`$_termName = $_termNames.${nameKey(session.id)}; $_termRenaming = '${domId(session)}'; setTimeout(() => document.getElementById('term-name-input-${domId(session)}').select())`)}">✎</span>`
          + (session.agentNamed ? ''
            : session.typed
            ? `<span class="term-untype" data-testid="term-untype" role="button" title="clear and use AI generated name" data-on:click="@post('${href('/api/terminals/autoname', at, query)}')">×</span>`
            : promptGear({ id: 'terminalName', clonePath: addr, session: session.id }, query))
        + `</span>`
        + `<input class="term-name-input" id="term-name-input-${domId(session)}" data-testid="term-name-input" style="display:none"`
          + ` data-show="${attr(`$_termRenaming === '${domId(session)}'`)}" data-bind:_term-name`
          + ` data-on:keydown="${attr(`evt.key === 'Enter' ? (@post('${href('/api/terminals/rename', at, query)}', {filterSignals: {include: /^_termName$/, exclude: /^$/}}), $_termRenaming = '') : evt.key === 'Escape' ? $_termRenaming = '' : null`)}"`
          + ` data-on:blur="$_termRenaming = ''">`
        + `<span class="inline-action term-kill" data-testid="term-kill" title="End this terminal and everything running in it" data-on:click="@post('${href('/api/terminals/kill', at, query)}')">terminate</span>`
      + `</div>`
      + draftWarning(at, query)
      + `<tmux-term id="tmux-term-${domId(session)}" data-ignore-morph`
        + ` stream="${href('/api/terminals/stream', { clonePath: addr }, query)}" session="${attr(session.id)}"`
        + ` input="${href('/api/terminals/input', {}, query)}"${historyKeys ? ' history-keys' : ''}`
        + ` resize="${href('/api/terminals/resize', {}, query)}" file="${href('/api/terminals/file', {}, query)}"><div class="term-note" data-testid="term-note">Loading...</div></tmux-term>`
      // What this terminal attached and answered, under it, in a bar its grip resizes.
      + ARTS_GRIP + artifacts
    + `</div>`
  );
}

/** The dialog, emptied: what a patch leaves behind when the server closes it. Its terminals let go as their elements leave. */
export function terminalDialogClosed(): string {
  return `<div id="term-modal" class="term-modal" data-testid="term-modal"><div id="term-list"></div></div>`;
}

/**
 * A plain link to the dashboard. Going back is the browser's own button.
 * Not Escape, and no cross: an agent at work in a terminal is not one key
 * away from being left.
 */
function dashboardButton(query: string): string {
  return `<a class="term-back" data-testid="term-back" href="${href('/', {}, query)}">← Open Dashboard</a>`;
}

/**
 * A machine without tmux: say so, and give the one command that fixes it, to
 * run in a terminal on THIS machine — for an ssh host it is that command sent
 * over ssh (`-t`: sudo asks for a password, and needs a terminal to ask in).
 * The dashboard cannot run it, for the same password.
 */
function installHint(addr: string, { command, dashboard }: { command: string; dashboard: string }): string {
  const { host } = parseCloneAddr(addr);
  // Only a command the model named is wrapped; "install tmux with its package manager" is advice.
  const runnable = /^(sudo|brew) /.test(command);
  const line = host && runnable ? `ssh -t ${host} ${command}` : command;
  return (
    `<div class="term-empty" data-testid="term-install">`
      + `<p>tmux is not installed on <b>${escapeHtml(host ?? dashboard)}</b>. ${host && runnable ? `Run this in a terminal on ${escapeHtml(dashboard)}` : 'Run this there'}, then click <b>tmux terminals</b> again:</p>`
      + `<code class="term-install-cmd" data-testid="term-install-cmd" title="Click to copy"`
        + ` data-on:click="navigator.clipboard.writeText(el.textContent).then(() => { el.classList.add('copied'); setTimeout(() => el.classList.remove('copied'), 1500) })">${escapeHtml(line)}</code>`
    + `</div>`
  );
}

/**
 * The dialog for one checkout. Patched in by id, so a terminal that is already
 * on the page keeps its element — and its connection — when a neighbour is
 * added, renamed or killed.
 *
 * With `confirm` it is the same terminals under a question: checking out
 * another branch ends them, and the user gets to look at what they are doing
 * before agreeing.
 */
export function terminalDialog({ addr, shown, list, query, vscode, tabTitle = false, checkout, repoColors, terminalArtifacts, live, confirm, historyKeys, columnLayouts, attention, todo, ports, hookPrompts }: TerminalDialog): string {
  const { sessions, install } = list;
  const blocks = terminalArtifactBlocks(terminalArtifacts, query);
  const blockOf = (session: TmuxSession): string => blocks[`term-arts-${domId(session)}`] ?? terminalBar(session.id, [], query);
  const question = confirm && `Checkout ${confirm.branch}: what goes with the old branch?`;
  // No terminal to look at: the artifacts alone, in a small box.
  const small = !!confirm && !sessions.length;
  const head = confirm
    ? `<span class="term-path term-question" data-testid="term-question">${escapeHtml(question!)}</span>`
        + closeCross('term-close', CLOSE)
    : dashboardButton(query)
        + `<span class="term-path" data-testid="term-path">tmux terminals in ${escapeHtml(shown)}</span>`
        + todoView(todo, query)
        + portsView(addr, ports, query)
        + attentionView(attention, query);
  // Bottom right, where the eye lands after the terminals: the yes to the question. The VS Code button is the row's.
  const actions = confirm ? confirmButton(addr, confirm, sessions.length, query) : promptsGear(hookPrompts, query);
  // A new terminal: a tall box right after the last one, where the next card will stand.
  const newBox = confirm || install ? ''
    : `<div class="term-new" data-testid="term-new" role="button" title="Open a new terminal in this checkout" data-on:click="@post('${href('/api/terminals/new', { clonePath: addr }, query)}')">+ new terminal</div>`;
  // The artifacts' question shows the artifacts, as the terminals' shows the terminals.
  const body = small ? Object.values(blocks).join('')
    : install ? installHint(addr, install)
    : sessions.length ? sessions.map((session) => card(addr, session, query, historyKeys, blockOf(session))).join('')
      : `<p class="term-empty" data-testid="term-empty">No terminals in this checkout.</p>`;
  // A terminal that exits asks for the list again. Not under the question: the
  // answer would be the ordinary dialog, and the question would be gone.
  const again = confirm ? {} : { 'data-on:term-exit': `@get('${href('/api/terminals', { clonePath: addr }, query)}')` };
  return (
    // The artifacts alone are a short list: a small box around them, not the terminals' whole screen.
    `<div id="term-modal" class="term-modal${small ? ' term-modal-small' : ''}" data-testid="term-modal"${attrs(again)}>`
      + `<div class="term-head">`
        + head
      + `</div>`
      + (confirm ? '' : tabTitleOffer(tabTitle, query))
      // --terms: how many cards share the width at first, each at most 1000px or the window. Then each card's right edge drags (CSS resize).
      + `<div id="term-list" class="term-list" data-testid="term-list" style="--terms: ${Math.max(sessions.length, 1)}" data-signals="{_termRenaming: '', _termName: ''}">`
        + body
        + newBox
        // What the terminals that ended attached: a column of its own, right of the cards, there only while it holds something.
        + (small ? '' : blocks['term-arts-ended'])
      + `</div>`
      + `<div class="term-foot" data-testid="term-foot">`
        // A fixed height, so a long status or a pile of artifacts never pushes the
        // terminals up, and every cell scrolls on its own. Its top edge drags
        // (up: taller): the row sits at the bottom of the screen, where a CSS
        // resize corner has no room to be pulled down. The height is a page
        // signal: a redraw of the dialog (a terminal ends, one is added) keeps it.
        + `<div class="term-row-box" data-testid="term-row-box" data-signals__ifmissing="{_termRowH: 100}" data-style:height="$_termRowH + 'px'">`
          + `<div class="term-row-grip" data-testid="term-row-grip" title="Drag to resize the row" data-on:pointerdown="${attr(ROW_DRAG)}"></div>`
          + terminalRow(addr, { checkout, repoColors, query, vscode, columnLayouts })
        + `</div>`
        + `<span class="term-actions">${actions}</span>`
      + `</div>`
      // Its own stream: the row above as it changes — a status, a chip, an artifact. 'cleanup' ends it when the dialog is emptied or closed.
      // Open in a background tab too (`openWhenHidden`; Datastar closes a hidden tab's @get): its title turns red when the checkout needs the user.
      + (live ? `<div hidden id="term-row-live" data-init="@get('${href('/api/terminals/row', { clonePath: addr }, query)}', {requestCancellation: 'cleanup', retryMaxCount: Infinity, openWhenHidden: true})"></div>` : '')
    + `</div>`
  );
}

/** The gear under the terminals: a list of the prompts that check their agents, each opening its own editor. */
function promptsGear(prompts: { id: string; title: string }[], query: string): string {
  return `<span class="term-prompts" data-testid="term-prompts" data-signals__ifmissing="{_promptsOpen: false}">`
    + `<span class="term-prompts-gear" data-testid="term-prompts-gear" role="button" title="The prompts that check the agents in these terminals" data-on:click="$_promptsOpen = !$_promptsOpen">⚙</span>`
    + `<span class="term-prompts-list" data-testid="term-prompts-list" style="display:none" data-show="$_promptsOpen">`
      + prompts.map(({ id, title }) => `<span class="term-prompt" data-testid="term-prompt" role="button" data-on:click="${attr(`$_promptsOpen = false; @get('${href('/api/prompt-editor', { id }, query)}')`)}">${escapeHtml(title)}</span>`).join('')
    + `</span>`
  + `</span>`;
}

/** The grip's drag: the pointer held on it, the row as tall as it was plus how far up it moved; at least 40px, and the terminals keep 150. */
const ROW_DRAG = 'evt.preventDefault(); const y0 = evt.clientY, h0 = $_termRowH; el.setPointerCapture(evt.pointerId); '
  + 'el.onpointermove = (move) => { $_termRowH = Math.round(Math.max(40, Math.min(innerHeight - 150, h0 + y0 - move.clientY))) }; '
  + 'el.onpointerup = () => { el.onpointermove = null }';

/**
 * The checkout's row at the foot of its dialog: the same drawing as on the
 * Checkouts tab, chips and buttons, without its Artifacts column: each
 * terminal's artifacts are under its card (terminalArtifactBlocks). Under
 * a slot of its own: the tab or a TODO may hold the very same row on this page,
 * and a page holds an id once. Its stream (`/api/terminals/row`) hands it again whole.
 */
export function terminalRow(addr: string, { checkout, repoColors, query, vscode, columnLayouts }: Pick<TerminalDialog, 'checkout' | 'repoColors' | 'query' | 'vscode' | 'columnLayouts'>): string {
  const id = `term-row-${rowSlot(`terminals\0${addr}`)}`;
  if (!checkout) return terminalRowLoading(addr);
  const ctx = { ...ctxFor(checkout, query, vscode, columnLayouts, 'terminals'), i: rowSlot(`terminals\0${rowKey(checkout)}`) };
  const color = repoColors[checkout.repo.split('/').pop() ?? checkout.repo] || '#8b949e';
  return `<table class="term-row cw-view" id="${id}" data-testid="term-row"><tbody>${checkoutRow(checkout, ctx, color)}</tbody></table>`;
}

/** No row yet (after a restart the checkouts are still being walked, or the page draws it from its stream): the row's stream hands the real one over this, by id. */
export function terminalRowLoading(addr: string): string {
  return `<table class="term-row term-row-loading" id="term-row-${rowSlot(`terminals\0${addr}`)}" data-testid="term-row-loading"><tbody><tr><td>Loading...</td></tr></tbody></table>`;
}

/**
 * The answer to the question, at the bottom right: a tick per part of the
 * stretch of work that would end with the branch, and one button that says in
 * words what the ticks do. A part that holds nothing has no tick. The reset of
 * changed files starts unticked: nothing brings them back.
 */
function confirmButton(addr: string, confirm: NonNullable<TerminalDialog['confirm']>, sessions: number, query: string): string {
  const parts = [
    { signal: '_leaveTerminals', param: 'terminals', testid: 'leave-terminals', verb: 'delete', ticked: true, held: sessions > 0 || confirm.log,
      name: [sessions ? `${sessions} terminal${sessions === 1 ? '' : 's'}` : '', confirm.log ? `agents' log` : ''].filter(Boolean).join(' + ') },
    { signal: '_leaveArtifacts', param: 'artifacts', testid: 'leave-artifacts', verb: 'delete', ticked: true, held: confirm.artifacts > 0,
      name: `${confirm.artifacts} artifact${confirm.artifacts === 1 ? '' : 's'}` },
    { signal: '_leaveChanges', param: 'changes', testid: 'leave-changes', verb: 'reset', ticked: false, held: confirm.changes > 0,
      name: `${confirm.changes} git change${confirm.changes === 1 ? '' : 's'}` },
  ];
  const held = parts.filter((part) => part.held);
  const url = confirm.checkoutRow
    ? href('/api/checkout-branch', { key: confirm.key, branch: confirm.branch }, query)
    : href('/api/repo-sync', { key: confirm.key, action: 'checkout', clone: addr, branch: confirm.branch }, query);
  const answers = parts.map((part) => `'&${part.param}=' + ($${part.signal} ? 'end' : 'keep')`).join(' + ');
  // "delete 1 terminal and 1 artifact, reset 1 git change": one verb for its parts.
  const verbs = [...new Set(held.map((part) => part.verb))].map((verb) => {
    const own = held.filter((part) => part.verb === verb);
    return `(${own.map((part) => `$${part.signal}`).join(' || ')}) && '${verb} ' + [${own.map((part) => `$${part.signal} && ${jsString(part.name)}`).join(', ')}].filter(Boolean).join(' and ')`;
  });
  const ended = `[${verbs.join(', ')}].filter(Boolean).join(', ').replace(/^./, (first) => first.toUpperCase())`;
  const any = held.map((part) => `$${part.signal}`).join(' || ');
  return `<span class="term-leave" data-signals="{${parts.map((part) => `${part.signal}: ${part.held && part.ticked}`).join(', ')}}">`
    + held.map((part) => `<label data-testid="${part.testid}"><input type="checkbox" data-bind="${part.signal}"/> ${part.verb} ${escapeHtml(part.name)}</label>`).join('')
    + `<button class="term-keep" data-testid="term-confirm" data-class:term-confirm="${any}" data-indicator="_termBusy" data-attr:disabled="$_termBusy"`
      + ` data-on:click="${attr(`$_termBusy || @post('${url}' + ${answers})`)}"`
      + ` data-text="${attr(`$_termBusy ? 'switching…' : (${any}) ? ${ended} + ', checkout branch' : 'Keep everything, checkout branch'`)}">Checkout branch</button></span>`;
}

/**
 * A one-time question: VS Code shows a tmux terminal's tab as "tmux" unless its
 * settings say to show the title the terminal sets — Claude Code's status.
 * Empty, it is the answered question: the same id, so an answer patches it away.
 */
export function tabTitleOffer(offer: boolean, query: string): string {
  if (!offer) return `<div id="term-offer"></div>`;
  const answer = (yes: boolean) => `@post('${href('/api/vscode-tab-title', { answer: yes ? 'yes' : 'no' }, query)}')`;
  return (
    `<div id="term-offer" class="term-offer" data-testid="term-offer">`
      + `<span class="term-path">Show Claude's status in VS Code tab titles instead of "tmux"?`
        + ` This sets <code>"terminal.integrated.tabs.title": "\${sequence}"</code> in its user settings.</span>`
      + `<span class="inline-action" data-testid="term-offer-yes" data-on:click="${attr(answer(true))}">turn on</span>`
      + `<span class="inline-action term-kill" data-testid="term-offer-no" data-on:click="${attr(answer(false))}">no thanks</span>`
    + `</div>`
  );
}

/** One event of a terminal's stream, as public/terminal.ts reads it. `data` must hold no newline. */
/**
 * What a terminal shows over its empty screen while it connects: the `note`
 * frame's markup, which <tmux-term> puts in its `.term-note` until the screen
 * comes. The first attach says only Loading...; a retry keeps the last error on screen and names its number.
 */
export function terminalConnecting(attempt: number, lastReason: string): string {
  return attempt
    ? `<div class="term-note-error" data-ghd-error title="Click to copy">${escapeHtml(lastReason)}</div><div>Connecting again... <span class="term-note-count">(retry ${attempt})</span></div>`
    : 'Loading...';
}

/** An attach that failed or dropped, why, and when it is made again. */
/** In place of the older terminals view a newer one took the connections of: why, and how to take them back. */
export const tooManyViews = (most: number): string =>
  `<div id="term-modal" class="term-modal term-modal-small" data-testid="term-modal">`
    + `<p class="term-refused" data-testid="term-too-many-views"><b>Too many views of this checkout.</b> `
    + `A newer view of it opened: this browser keeps ${most} of them working, the newest, and this one let go of its terminals. `
    + `Reload this page to take them back: the oldest view then lets go instead.</p>`
    + `<button class="term-reload" data-testid="term-reload" data-on:click="location.reload()">Reload</button>`
  + `</div>`;

/** The same in a report's top row: one line, as tall as the row, for a dialog has no room there. */
export const tooManyRows = (most: number): string =>
  `<div id="term-modal" class="term-row-only term-row-refused" data-testid="term-row-refused">`
    + `<b>Too many views of this checkout.</b> <span>This browser keeps the newest ${most} up to date; this one stopped.</span>`
    + `<button class="term-reload" data-testid="term-reload" data-on:click="location.reload()">Reload</button>`
  + `</div>`;

export function terminalRetry(attempt: number, reason: string, waitMs: number): string {
  return `<div class="term-note-error" data-ghd-error title="Click to copy">${escapeHtml(reason)}</div>`
    + `<div>Retrying in ${Math.round(waitMs / 1000)}s <span class="term-note-count">(retry ${attempt})</span></div>`;
}

/**
 * One event on a dialog's terminal stream. Every frame names its terminal (a
 * tmux session id, which has no space in it), because one stream carries them all.
 */
export function terminalFrame(event: 'sid' | 'out' | 'size' | 'exit' | 'fail' | 'note', session: string, data: string): string {
  return `event: ${event}\ndata: ${session} ${data.replace(/\s+/g, ' ')}\n\n`;
}

/**
 * The checkouts whose status is red, in one place: a button that counts them,
 * and its list, the latest to turn red first, each with its terminals and
 * VS Code. Patched whole by the row's stream as statuses change.
 */
/**
 * The header's TODOs button: the checkout's checklist count, as on the tray's
 * TODO tab, which unfolds the same list — boxes to tick, items to rename,
 * remove and add. Its answers come back here (TERMINALS_PAGE), and the row's
 * stream redraws it when the judge changes the list.
 */
export function todoView(todo: Todo | undefined, query: string): string {
  if (!todo?.checklist) return `<span id="term-todo"></span>`;
  const view = { query: query ? `${TERMINALS_PAGE}&${query}` : TERMINALS_PAGE };
  const open = `$_todoOpen.t${stepId(todo.subject, '')}`;
  return (
    // A click anywhere outside the button and its list folds the list.
    `<span id="term-todo" class="term-todo" data-testid="term-todo" data-on:click__outside="${attr(`${open} = false`)}">`
      + checklistToggle(todo, todo.checklist, 'term-back', 'TODOs: ')
      + `<div class="term-attn-panel" data-testid="term-todo-panel" data-show="${attr(open)}" style="display:none">`
        + `<div class="term-attn-close">${closeCross('term-todo-close', `${open} = false`)}</div>`
        + `<table class="term-todo-table"><tbody>${checklistRows(todo, view, '')}${addItem(todo, view)}</tbody></table>`
      + `</div>`
    + `</span>`
  );
}

/** A port's link: where it opens on this machine, or why not yet. */
function portLink(port: PortForward, cls: string): string {
  const title = `${port.port} on the checkout's machine${port.url ? `, opens at ${port.url}` : ''}; asked by ${port.by}${port.error ? ` — ${port.error}` : ''}`;
  const label = port.url && port.url !== `http://localhost:${port.port}` ? `:${port.port} → ${new URL(port.url).port}` : `:${port.port}`;
  return port.state === 'open' && port.url
    ? `<a class="${cls}" data-testid="term-port-link" href="${attr(port.url)}" target="_blank" rel="noopener" title="${attr(title)}">${escapeHtml(label)} ↗</a>`
    : `<span class="${cls} term-port-${port.state}" data-testid="term-port-link" title="${attr(title)}">${escapeHtml(label)} ${port.state === 'opening' ? '…' : '✕'}</span>`;
}

/** The ✕ that stops showing a port. */
function portClose(addr: string, port: PortForward, query: string): string {
  return `<span class="term-port-x" data-testid="term-port-close" title="Stop forwarding ${port.port}" data-on:click="@post('${href('/api/terminals/ports', { clonePath: addr, port: String(port.port), action: 'close' }, query)}')">×</span>`;
}

/** The field a port is typed into; Enter forwards it. */
function portAdd(addr: string, query: string): string {
  return `<input class="term-port-input" data-testid="term-port-input" placeholder="+ port" title="Forward a port of the checkout here: type it, then Enter" inputmode="numeric" size="7" data-bind:_port-new`
    + ` data-on:keydown="${attr(`evt.key === 'Enter' && $_portNew.trim() ? (@post('${href('/api/terminals/ports', { clonePath: addr, action: 'forward' }, query)}', {filterSignals: {include: /^_portNew$/, exclude: /^$/}}), $_portNew = '') : null`)}">`;
}

/**
 * The ports the checkout shows the user (`scripts/ports`, or typed here): each
 * a link to where it opens on this machine — forwarded over ssh from a host —,
 * a ✕ to stop it, and a field to ask for one more. Patched whole by the row's
 * stream as agents ask for ports and their tunnels open.
 */
export function portsView(addr: string, ports: PortForward[], query: string): string {
  const chips = ports.map((port) => `<span class="term-port-chip">${portLink(port, 'term-port')}${portClose(addr, port, query)}</span>`).join('');
  return `<span id="term-ports" class="term-ports" data-testid="term-ports" data-signals__ifmissing="{_portNew: ''}">${chips}${portAdd(addr, query)}</span>`;
}

/**
 * The terminals page's tab title, `<project>:<task>`: `project` (projectOf in github-service.ts), then
 * its PR's title, or its branch while it has none. Led by a red dot while the
 * checkout needs the user (a red status), so a tab in the background says so.
 */
export function terminalsTabTitle(checkout: DashItem | null, project: string): string {
  const task = checkout?.title || checkout?._checkoutBranch || 'no branch';
  return `${project}:${task}`;
}

/** The checkout's status as its tab shows it, a dot for the tab's icon: red while it needs the user, green while it does not, grey with no status yet. */
export function tabStatus(checkout: DashItem | null): StatusClass | '' {
  return checkout?.ai?.statusClass ?? '';
}

/** The tab's icon for each status (tabStatus): a dot in the status's color, seen from a tab in the background. */
export const STATUS_ICONS: Record<StatusClass | '', string> = {
  bad: statusDot('#e5534b'), good: statusDot('#3fb950'), '': statusDot('#8b949e'),
};

function statusDot(color: string): string {
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="${color}"/></svg>`)}`;
}

export function attentionView({ rows, idle, voice, focus }: Attention, query: string): string {
  const n = rows.length;
  const now = Date.now();
  // Only while nothing needs me: unmuted, the dashboard says out loud (say / spd-say) when something comes to need me. Muted by default.
  const speaker = n || idle ? '' : `<button class="term-voice" data-testid="term-voice" title="${voice ? 'Nothing needs you. You will hear when something does. Click to mute' : 'Nothing needs you. Muted: click to hear when something does'}"`
    + ` data-on:click="@post('${href('/api/voice', { on: voice ? '0' : '1' }, query)}')">${voice ? '🔊' : '🔇'}</button>`;
  return (
    // A click anywhere outside the button and its list folds the list.
    `<span id="term-attn" class="term-attn-wrap" data-signals__ifmissing="{_attnOpen: false, _focusOpen: false}" data-on:click__outside="$_attnOpen = false">`
      + speaker
      + focusDialog(focus, query)
      + (n ? `<button class="term-attn" data-testid="term-attn" title="${attr(`${n} checkout${n === 1 ? ' needs' : 's need'} you`)}" data-on:click="$_attnOpen = !$_attnOpen">Pending Decisions · ${rows.reduce((sum, row) => sum + Math.max(1, row.asks.length), 0)}</button>`
        + `<div class="term-attn-panel" data-testid="term-attn-panel" data-show="$_attnOpen" style="display:none">`
          + `<div class="term-attn-close">${focusButton(focus)}${closeCross('term-attn-close', '$_attnOpen = false')}</div>`
          // One line per decision: the question, and under it where and how long ago. Nothing else (decisions-rows, 2026-12-14).
          + `<table class="term-attn-table">`
            + rows.flatMap(({ row, since, asks }) => (asks.length ? asks : [null]).map((ask) => (
              `<tr data-testid="term-attn-row"><td>`
                // A decision opens its report, with Pick and Next on it (docs/overhaul-spec.md, part 6). Without one, the red status leads to the terminals.
                + (ask
                  ? `<a class="term-attn-ask" data-testid="term-attn-ask" href="${attr(artifactUrl(ask.checkout, ask.id, ask.open))}">${escapeHtml(ask.question)}</a>`
                  : `<a class="term-attn-status" data-testid="term-attn-status" href="${attr(href('/terminals', { clonePath: row._checkoutPath! }, query))}">${escapeHtml(row.ai!.statusText)}</a>`)
                + `<div class="term-attn-where">${escapeHtml(row._checkoutDisplayPath ?? row._checkoutPath ?? '')} · ${escapeHtml(row._checkoutBranch ?? '')} · ${ago(now - since)}</div>`
              + `</td></tr>`
            ))).join('')
          + `</table>`
        + `</div>`
      : idle?.checkoutTo ? idleOffer(idle, idle.checkoutTo, query) : '')
    + `</span>`
  );
}

/** Opens the projects to be told about: in Pending Decisions, and in the dashboard's nav. Says how many are watched when not all. */
export function focusButton(focus: Attention['focus']): string {
  const watched = focus.projects.filter((project) => project.watched).length;
  return `<button class="term-focus" data-testid="focus-button" data-on:click="$_focusOpen = true; $_attnOpen = false">`
    + `focus on projects${focus.all ? '' : ` · ${watched} of ${focus.projects.length}`}</button>`;
}

/** The same button in the dashboard's nav, patched by the page's stream as its count moves. */
export function navFocus(focus: Attention['focus']): string {
  // The dashboard's rows follow the checks on a reload, once the dialog closes: not on every check, which would close it.
  return `<span id="nav-focus" class="nav-focus" data-signals__ifmissing="{_focusMoved: false}">${focusButton(focus)}`
    + `<span hidden data-effect="$_focusMoved && !$_focusOpen && location.reload()"></span></span>`;
}

/**
 * The checked-out projects, a check each: Pending Decisions and the voice tell me only about the checked ones.
 * `page`: in the tray's TODO, whose stream and checks patch the panel alone (`tray-focus-panel`), never the dialog's
 * shell: its display is the page's own (open or closed), and a patch would reset it.
 */
export function focusDialog(focus: Attention['focus'], query: string, page?: 'tray'): string {
  return (
    `<div class="focus-dialog" data-testid="focus-dialog" data-show="$_focusOpen" style="display:none">`
      + `<div class="dlg-overlay" data-on:click="$_focusOpen = false"></div>`
      + focusPanel(focus, query, page)
    + `</div>`
  );
}

/** The dialog's panel: the projects and their checks. */
export function focusPanel(focus: Attention['focus'], query: string, page?: 'tray'): string {
  const url = (params: Record<string, string>): string => href('/api/focus', page ? { ...params, page } : params, query);
  return (
      `<div class="focus-panel"${page ? ' id="tray-focus-panel"' : ''}>`
        + `<div class="focus-head"><b>Focus on projects</b>`
          + `<button class="term-focus" data-testid="focus-all"${focus.all ? ' disabled' : ''} data-on:click="@post('${url({ all: '1', on: '1' })}')">Watch all</button>`
          + `<button class="term-focus" data-testid="focus-none"${focus.projects.every((project) => !project.watched) ? ' disabled' : ''} data-on:click="@post('${url({ all: '1', on: '0' })}')">Clear all</button>`
          + closeCross('focus-close', '$_focusOpen = false')
        + `</div>`
        + `<p class="focus-note">The dashboard, the TODO list, Pending Decisions and the voice show only the checked projects.</p>`
        + (focus.projects.length ? focus.projects.map(({ repo, checkouts, watched }) => `<label class="focus-row" data-testid="focus-row">`
          + `<input type="checkbox" data-testid="focus-check"${watched ? ' checked' : ''}`
            + ` data-on:change="@post(el.checked ? '${attr(url({ repo, on: '1' }))}' : '${attr(url({ repo, on: '0' }))}')"/>`
          + ` ${escapeHtml(repo)} <span class="focus-count">${checkouts} checkout${checkouts === 1 ? '' : 's'}</span>`
        + `</label>`).join('') : `<p class="focus-note">No checkouts yet.</p>`)
      + `</div>`
  );
}

/** Nothing requires action, and a machine has no terminal open: a pull request waiting on me, checked out there with one click. */
function idleOffer(todo: Todo, to: NonNullable<Todo['checkoutTo']>, query: string): string {
  const pr = `${todo.repo.split('/').pop()}#${todo.url.split('/').pop()}`;
  return `<button class="term-idle" data-testid="term-idle" title="${attr(`${todo.title}: check its branch out to ${to.host}:${to.path}, which has no terminal open`)}"`
    + ` data-on:click="@post('${href('/api/idle-checkout', { subject: todo.subject, to: to.addr }, query)}')">`
    + `${todo.group === 'review' ? 'Review' : 'Check out'} ${escapeHtml(pr)} on ${escapeHtml(to.host)}</button>`;
}

export const TERMINAL_CSS = `
        .term-modal { position:fixed;top:3vh;left:2vw;right:2vw;bottom:3vh;overflow-y:auto;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:12px;z-index:300;display:flex;flex-direction:column;gap:8px;font-size:12px;color:#c9d1d9;font-family:"JetBrains Mono",monospace; }
        .term-head { display:flex;align-items:center;gap:8px; }
        .term-attn { color:#f85149;background:#21262d;border:1px solid #f85149;border-radius:6px;padding:3px 10px;cursor:pointer;white-space:nowrap;font:inherit; }
        .term-attn:hover { background:#2d1a1d; }
        .term-voice { background:none;border:none;cursor:pointer;font-size:14px;padding:0 6px;vertical-align:middle; }
        .term-idle { color:#3fb950;background:#21262d;border:1px solid #3fb950;border-radius:6px;padding:3px 10px;cursor:pointer;white-space:nowrap;font:inherit; }
        .term-attn-table { border-collapse:collapse;width:100%;table-layout:fixed; }
        .term-focus { color:#58a6ff;background:rgba(31,111,235,0.12);border:1px solid rgba(56,139,253,0.45);border-radius:6px;padding:3px 12px;cursor:pointer;white-space:nowrap;font:inherit;font-size:12px;font-weight:500;margin-right:8px; }
        .term-focus:hover:not([disabled]) { background:rgba(31,111,235,0.22);border-color:#58a6ff; }
        .term-focus[disabled] { opacity:.5;cursor:default; }
        .focus-panel { position:fixed;top:12vh;left:max(10vw, calc(50vw - 300px));right:max(10vw, calc(50vw - 300px));max-height:70vh;overflow:auto;background:#161b22;border:1px solid #30363d;border-radius:8px;z-index:410;padding:12px;font-size:13px;font-weight:normal;color:#c9d1d9;font-family:"JetBrains Mono",monospace; }
        .focus-dialog .dlg-overlay { position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:405; }
        .focus-head { display:flex;align-items:center;gap:8px; }
        .focus-head b { flex:1; }
        .focus-note { color:#8b949e;margin:6px 0 10px; }
        .focus-row { display:block;padding:4px 0;cursor:pointer; }
        .focus-count { color:#8b949e;font-size:11px; }
        .term-attn-table td { padding:6px 8px;border-top:1px solid #30363d;vertical-align:top; }
        /* One color for every row: a question to pick and a status to answer in its terminal both need the user (user, 2026-12-14). */
        .term-attn-ask, .term-attn-status { font-size:13px;text-decoration:none; }
        .term-attn-where { color:#8b949e;overflow-wrap:anywhere; }
        .term-attn-panel { position:fixed;top:10vh;left:max(10vw, calc(50vw - 400px));right:max(10vw, calc(50vw - 400px));max-height:75vh;overflow:auto;background:#161b22;border:1px solid #30363d;border-radius:8px;box-shadow:0 0 0 100vmax rgba(0,0,0,.6);z-index:400;padding:8px; }
        /* Stays at the top while the list scrolls under it. */
        .term-attn-close { position:sticky;top:-8px;z-index:1;text-align:right;padding:4px 8px;margin:-8px -8px 0;background:#161b22; }
        /* On its own page the frame is the whole window. */
        .term-page .term-modal { top:0;left:0;right:0;bottom:0;border:0;border-radius:0; }
        .term-back { color:#e6edf3;background:#21262d;border:1px solid #30363d;border-radius:6px;padding:3px 10px;text-decoration:none;white-space:nowrap; }
        .term-back:hover { border-color:#58a6ff; }
        .term-path { flex:1;color:#8b949e;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
        /* Right after the heading, not at the far right: the heading gives up its stretch to the space after the button. */
        .term-path:has(+ .term-todo) { flex:0 1 auto; }
        .term-todo { margin-right:auto; }
        .term-todo .term-back { cursor:pointer;font:inherit; }
        .term-ports { display:flex;align-items:center;gap:6px; }
        .term-port-chip { display:inline-flex;align-items:center;gap:4px;background:#21262d;border:1px solid #30363d;border-radius:6px;padding:2px 4px 2px 8px; }
        .term-port { color:#58a6ff;text-decoration:none;white-space:nowrap; }
        .term-port:hover { text-decoration:underline; }
        .term-port-opening { color:#8b949e; }
        .term-port-failed { color:#f85149; }
        .term-port-x { cursor:pointer;color:#8b949e;padding:0 4px; }
        .term-port-x:hover { color:#f85149; }
        .term-port-input { font:inherit;color:#e6edf3;background:#0d1117;border:1px solid #30363d;border-radius:6px;padding:2px 6px; }
        .term-port-input:focus { border-color:#58a6ff;outline:none; }
        .term-todo-table { border-collapse:collapse;width:100%; }
        .term-todo-table td { padding:4px 8px; }${CHECKLIST_CSS}
        .term-list { flex:1;min-height:0;display:flex;gap:8px;overflow-x:auto; }
        .term-card { flex:0 0 auto;width:min(1000px, 100%, max(600px, calc((100% - 52px) / var(--terms, 1) - 8px)));min-width:300px;resize:horizontal;display:flex;flex-direction:column;border:1px solid #30363d;border-radius:6px;overflow:hidden;background:#0d1117; }
        .term-title { display:flex;align-items:center;gap:6px;padding:4px 8px;background:#161b22;border-bottom:1px solid #30363d; }
        .term-draft { display:flex;align-items:center;gap:8px;padding:3px 8px;background:#2b2111;border-bottom:1px solid #30363d;color:#d29922;font-size:12px; }
        .term-draft-text { min-width:0;margin-right:auto;overflow-wrap:anywhere; }
        .term-draft .inline-action { flex:none; }
        .term-draft .inline-action:disabled { opacity:0.45;cursor:default; }
        .term-draft-clear, .term-draft-clear:hover { color:#f85149;border-color:#f85149;background:#2d1517; }
        .term-draft-dialog { background:#161b22;border:1px solid #30363d;border-radius:8px;padding:20px;max-width:min(520px, 90vw); }
        .term-draft-dialog::backdrop { background:rgba(0,0,0,0.6); }
        .term-label { display:flex;align-items:center;gap:6px;min-width:0;margin-right:auto; }
        .term-name-input { flex:1;min-width:0;margin-right:auto;font:inherit;color:#e6edf3;background:#0d1117;border:1px solid #58a6ff;border-radius:3px;padding:1px 4px; }
        .term-edit { cursor:pointer;color:#8b949e; }
        .term-label .prompt-tools { margin-left:0; }
        .term-edit:hover { color:#58a6ff; }
        .term-untype { cursor:pointer;color:#f85149;font-weight:700;padding:0 2px; }
        .term-untype:hover { color:#ff7b72; }
        .term-name { flex:0 1 auto;min-width:0;color:#e6edf3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
        .term-kill, .term-kill:hover { color:#f85149;border-color:#f85149;background:#2d1517; }
        .term-empty { margin:auto;color:#8b949e;text-align:center; }
        .term-refused { margin:20px;color:#f85149;font-size:15px;line-height:1.5; }
        .term-reload { margin:0 20px 20px;align-self:flex-start;padding:6px 18px;color:#e6edf3;background:#238636;border:0;border-radius:6px;font:inherit;cursor:pointer; }
        .term-row-refused { display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;min-height:68px;color:#f85149;font-size:14px; }
        .term-row-refused .term-reload { margin:0;align-self:center; }
        .term-question { color:#e6edf3;font-weight:600; }
        .term-foot { display:flex;align-items:flex-end;gap:12px; }
        .term-row-box { flex:1;min-width:0;height:100px;display:flex;flex-direction:column;overflow:hidden; }
        .term-modal.term-modal-small { top:20vh;bottom:auto;left:50%;right:auto;transform:translateX(-50%);width:min(760px,92vw);max-height:60vh; }
        /* Gives way when the dialog is full, and scrolls: the buttons under it stay on screen. */
        .term-modal-small .term-list { flex:0 1 auto;flex-direction:column;overflow-y:auto; }
        .term-modal-small .term-row-box { display:none; }
        .term-modal-small .term-arts, .term-modal-small .term-arts-ended { flex:none;max-height:none; }
        .term-row-grip { flex:none;height:5px;cursor:ns-resize;border-top:2px solid #fff;touch-action:none; }
        .term-row-grip:hover { border-top-color:#58a6ff; }
        .term-row { border-collapse:collapse; }
        .term-row-loading tr, .term-row-loading td { display:flex;align-items:center;justify-content:center;width:100%;height:100%;color:#8b949e; }
        .term-row-box .term-row-loading { display:block; }
        .term-row-box .term-row-loading > tbody { display:block;height:100%; }
        .term-row-box table.term-row { flex:1;min-height:0; }
        .term-row-box .term-row > tbody, .term-row-box .term-row tr { height:100%; }
        .term-row td { padding:2px 6px;vertical-align:top;overflow-x:hidden;overflow-y:auto; }
        /* A styled scrollbar is a classic one: drawn whenever the cell overflows, and only then. macOS hid the overlay one until the wheel moved, so a cut-off cell looked whole. */
        .term-row td::-webkit-scrollbar { width:8px; }
        .term-row td::-webkit-scrollbar-track { background:#21262d; }
        .term-row td::-webkit-scrollbar-thumb { background:#fff;border-radius:4px; }
        /* The column divider, kept clear of the scrollbar. Elsewhere it is the cell's ::after at its right edge, but in a cell that scrolls,
           that is where the scrollbar sits: it covered the divider, the divider scrolled with the text, and a press meant for one did the other.
           Here the divider is a line painted on a transparent right border. A scrollbar is drawn inside the border, so the 7px the drag
           listens on (viewResize in row-render.ts) stay the divider's, and a border's background does not scroll.
           A border takes no cursor of its own: viewResize's pointermove shows col-resize over it. */
        @media (min-width: 901px) {
          .term-row tr[data-cw] > td:not(:last-child) { border-right:7px solid transparent;background-image:linear-gradient(#484f58,#484f58);background-repeat:no-repeat;background-origin:border-box;background-size:1px 70%;background-position:right center; }
          .term-row tr[data-cw] > td:not(:last-child)::after { display:none; }
        }
        /* The Checkouts tab's own column widths, in a narrower table: a long repo name or path breaks rather than runs into its neighbour. */
        .term-row .repo-col, .term-row .title-col { overflow-wrap:anywhere; }
        /* The row's button that opens this very dialog: only the table needs it. */
        .term-row [data-testid="tmux-action"] { display:none; }
        .term-actions { margin-left:auto;display:flex;align-items:center;gap:8px;white-space:nowrap; }
        /* A question's answers name the branch: long ones go under each other, and break, before they leave the dialog. */
        .term-actions:has(.term-confirm) { flex-wrap:wrap;justify-content:flex-end;white-space:normal;min-width:0; }
        .term-prompts { position:relative; }
        .term-prompts-gear { cursor:pointer;color:#8b949e;font-size:16px; }
        .term-prompts-gear:hover { color:#e6edf3; }
        .term-prompts-list { position:absolute;right:0;bottom:calc(100% + 6px);display:flex;flex-direction:column;background:#161b22;border:1px solid #30363d;border-radius:6px;padding:4px;z-index:20;min-width:240px; }
        .term-prompt { padding:5px 10px;cursor:pointer;color:#c9d1d9;border-radius:4px; }
        .term-prompt:hover { background:#21262d;color:#58a6ff; }
        .term-leave { display:flex;align-items:center;gap:16px;font-size:13px; }
        .term-leave label { display:flex;align-items:center;gap:6px;cursor:pointer;color:#e6edf3; }
        .term-confirm { font:inherit;font-size:13px;padding:6px 14px;border-radius:6px;border:1px solid #f85149;background:#da3633;color:#fff;cursor:pointer; }
        .term-confirm:hover { background:#f85149; }
        .term-confirm:disabled { opacity:0.6;cursor:wait; }
        .term-keep { font:inherit;font-size:13px;padding:6px 14px;border-radius:6px;border:1px solid #30363d;background:#21262d;color:#c9d1d9;cursor:pointer; }
        .term-keep:hover { border-color:#8b949e; }
        .term-keep:disabled { opacity:0.6;cursor:wait; }
        .term-keep.term-confirm { border-color:#f85149;background:#da3633;color:#fff; }
        .term-offer { display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid #30363d;border-radius:6px;background:#0d1117; }
        .term-offer .term-path { white-space:normal; }
        .term-install-cmd { display:inline-block;margin-top:6px;padding:6px 12px;background:#0d1117;border:1px solid #30363d;border-radius:6px;color:#e6edf3;font-size:13px;cursor:pointer; }
        .term-install-cmd.copied { border-color:#3fb950; }
        tmux-term { display:block;flex:1;min-height:0;padding:4px;overflow:hidden;position:relative; }
        .term-arts { flex:0 0 auto;height:30%;overflow-y:auto;padding:4px 8px;border-top:1px solid #30363d;font-size:12px; }
        .term-arts-ended:empty { display:none; }
        .term-new { flex:0 0 44px;align-self:stretch;display:flex;align-items:center;justify-content:center;writing-mode:vertical-rl;border:1px solid #30363d;border-radius:6px;background:#21262d;color:#8b949e;font-size:12px;cursor:pointer;user-select:none; }
        .term-new:hover { color:#e6edf3;border-color:#8b949e;background:#30363d; }
        .term-arts-grip { flex:0 0 6px;cursor:row-resize;touch-action:none;border-top:1px solid #30363d;background:#161b22; }
        .term-arts-grip:hover { background:#30363d; }
        /* Artifacts and questions side by side, each scrolling on its own; the grip between them shares the room. */
        .term-arts { display:flex;gap:0;overflow:hidden; }
        .term-arts-none { color:#484f58;font-style:italic; }
        .term-arts-files, .term-questions { flex:1 1 0;min-width:0;overflow-y:auto; }
        .term-arts-files { flex:0 0 50%; }
        .term-arts-split { flex:0 0 7px;cursor:col-resize;touch-action:none;margin:0 6px;border-left:1px solid #30363d; }
        .term-arts-split:hover { border-left-color:#8b949e; }
        .term-arts-ended { flex:0 0 320px;overflow-y:auto;padding:8px;border:1px solid #30363d;border-radius:6px;font-size:12px;background:#0d1117; }
        /* The cards share what the column leaves. */
        /* The cards share what the + new terminal box (44px) and the ended column (320px) leave, each with its 8px gap. */
        .term-list:has(> .term-arts-ended:not(:empty)) .term-card { width:min(1000px, 100%, max(600px, calc((100% - 380px) / var(--terms, 1) - 8px))); }
        /* Over the terminal until its screen comes (terminal.ts hides it): Loading..., or why it is still empty and when it tries again.
           Clicks go through to the terminal, but not on an error: that one copies itself (error-banner.ts). */
        /* Over a terminal's top right while a pasted or dropped file goes up (public/terminal.ts). */
        .term-upload-cover { position:absolute;inset:0;z-index:21;display:flex;align-items:center;justify-content:center;background:rgba(13,17,23,0.8);color:#58a6ff;font-size:16px;pointer-events:none; }
        .term-note { position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:16px;text-align:center;background:#0d1117;color:#8b949e;pointer-events:none; }
        .term-note[hidden] { display:none; }
        .term-note-error { color:#f85149;max-width:80%;overflow-wrap:anywhere;pointer-events:auto; }
        .term-note-count { color:#d29922; }`;
