// The terminals dialog: every tmux terminal of ONE checkout, side by side.
//
// It is modal on purpose. A page holds the terminals of one checkout at a time;
// to look at another checkout's, close this one first.
//
// The server draws the frame — which terminals exist, what they are called,
// the buttons. What is INSIDE a terminal is the one thing on the page it does
// not draw: `<tmux-term>` is a custom element (public/terminal.ts) that opens
// the stream named in its attributes and hands the bytes to xterm.js.
import { escapeHtml } from '../lib/helpers.ts';
import { parseCloneAddr, type Ide, type TerminalList, type TmuxSession } from '../../shared/types.ts';
import { attr, attrs, closeCross, href, ideActions, jsString, promptGear, toHomePath } from './row-render.ts';

/**
 * Close the dialog AND drop its terminals. Hiding alone would leave every
 * `<tmux-term>` connected, each holding a tmux client open for a dialog nobody
 * sees; removing the elements is what lets go of them.
 */
const CLOSE = `$_termOpen = false; document.getElementById('term-list').replaceChildren()`;

/** The dialog as the page ships it: closed and empty, filled by the first click on a row's tmux button. */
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
  list: TerminalList;
  query: string;
  /** The IDEs this machine has: the checkout's open-in-IDE buttons, as on its row. */
  ides: Ide[];
  /** The VS Code-family editors to offer terminal titles in (see vscode-settings.ts); none: no offer. */
  tabTitle?: string[];
  /**
   * Set when the dialog is a QUESTION: `branch` is about to be checked out in
   * this clone for the row `key`, and that would end these terminals and
   * delete `artifacts` artifacts and, with `log`, the agents' log.
   * `checkoutRow`: the row is the checkout itself (its "change branch"
   * dialog), not a PR checked out in it.
   */
  confirm?: { key: string; branch: string; artifacts: number; log: boolean; checkoutRow?: boolean };
}

/** `$3` → `3`: tmux's session id as something an element id can hold. */
const domId = (session: TmuxSession): string => session.id.replace(/\W/g, '');

function card(addr: string, session: TmuxSession, query: string): string {
  const at = { clonePath: addr, id: session.id };
  // data-ignore-morph: xterm.js builds its own DOM inside the element, and a
  // later patch of the dialog (a new terminal, a rename) must leave it alone.
  return (
    `<div class="term-card" id="term-card-${domId(session)}" data-testid="term-card">`
      + `<div class="term-title">`
        + `<span class="term-name" data-testid="term-name">${escapeHtml(session.name)}</span>`
        + promptGear({ id: 'terminalName', clonePath: addr, session: session.id }, query)
        + `<span class="inline-action" data-testid="term-rename" title="Have the AI name this terminal again, from what is on it now" data-on:click="@post('${href('/api/terminals/rename', at, query)}')">rename</span>`
        + `<span class="inline-action term-kill" data-testid="term-kill" title="End this terminal and everything running in it" data-on:click="@post('${href('/api/terminals/kill', at, query)}')">kill</span>`
      + `</div>`
      + `<tmux-term id="tmux-term-${domId(session)}" data-ignore-morph`
        + ` stream="${href('/api/terminals/stream', { clonePath: addr }, query)}" session="${attr(session.id)}"`
        + ` input="${href('/api/terminals/input', {}, query)}"`
        + ` resize="${href('/api/terminals/resize', {}, query)}"></tmux-term>`
    + `</div>`
  );
}

/** The dialog, emptied: what a patch leaves behind when the server closes it. Its terminals let go as their elements leave. */
export function terminalDialogClosed(): string {
  return `<div id="term-modal" class="term-modal" data-testid="term-modal"><div id="term-list"></div></div>`;
}

/**
 * A machine without tmux: say so, and give the one command that fixes it, to
 * run in a terminal on THIS machine — for an ssh host it is that command sent
 * over ssh (`-t`: sudo asks for a password, and needs a terminal to ask in).
 * The dashboard cannot run it, for the same password.
 */
function installHint(addr: string, command: string): string {
  const { host } = parseCloneAddr(addr);
  // Only a command the model named is wrapped; "install tmux with this machine's package manager" is advice.
  const runnable = /^(sudo|brew) /.test(command);
  const line = host && runnable ? `ssh -t ${host} ${command}` : command;
  return (
    `<div class="term-empty" data-testid="term-install">`
      + `<p>tmux is not installed on <b>${escapeHtml(host ?? 'this machine')}</b>. ${host && runnable ? 'Run this in a terminal here' : 'Run this there'}, then click <b>tmux terminals</b> again:</p>`
      + `<code class="term-install-cmd" data-testid="term-install-cmd" title="Click to copy"`
        + ` data-on:click="navigator.clipboard.writeText(el.textContent).then(() => { el.classList.add('copied'); setTimeout(() => el.classList.remove('copied'), 1500) })">${escapeHtml(line)}</code>`
    + `</div>`
  );
}

/** What the question says would be lost: "these 2 terminals, 3 artifacts and the agents' log". */
function lostWork(sessions: number, artifacts: number, log: boolean): string {
  const parts = [
    sessions ? `${sessions === 1 ? 'this terminal' : `these ${sessions} terminals`}` : '',
    artifacts ? `${artifacts} artifact${artifacts === 1 ? '' : 's'}` : '',
    log ? `the agents' log` : '',
  ].filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] ?? '';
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
export function terminalDialog({ addr, list, query, ides, tabTitle = [], confirm }: TerminalDialog): string {
  const { sessions, install } = list;
  const head = confirm
    ? `<span class="term-path term-question" data-testid="term-question">Are you sure you want to ${confirm.checkoutRow ? 'change branch to' : 'checkout'} ${escapeHtml(confirm.branch)}?`
        + ` It ends ${escapeHtml(lostWork(sessions.length, confirm.artifacts, confirm.log))}.</span>`
        + closeCross('term-close', CLOSE)
    : `<span class="term-path" data-testid="term-path">tmux terminals in ${escapeHtml(toHomePath(addr))}</span>`
        + (install ? '' : `<span class="inline-action" data-testid="term-new" data-on:click="@post('${href('/api/terminals/new', { clonePath: addr }, query)}')">+ new terminal</span>`)
        + ideActions(ides, addr, query)
        + closeCross('term-close', CLOSE);
  const body = install ? installHint(addr, install)
    : sessions.length ? sessions.map((session) => card(addr, session, query)).join('')
      : `<p class="term-empty" data-testid="term-empty">No terminals in this checkout.</p>`;
  // A terminal that exits asks for the list again. Not under the question: the
  // answer would be the ordinary dialog, and the question would be gone.
  const again = confirm ? {} : { 'data-on:term-exit': `@get('${href('/api/terminals', { clonePath: addr }, query)}')` };
  return (
    `<div id="term-modal" class="term-modal" data-testid="term-modal"${attrs(again)}>`
      + `<div class="term-head">`
        + head
      + `</div>`
      + (confirm ? '' : tabTitleOffer(tabTitle, query))
      + `<div id="term-list" class="term-list" data-testid="term-list">`
        + body
      + `</div>`
      + (confirm ? confirmButton(addr, confirm, query) : '')
    + `</div>`
  );
}

/** The yes to the question, at the bottom right: below the terminals it ends, where the eye lands after reading them. */
function confirmButton(addr: string, confirm: NonNullable<TerminalDialog['confirm']>, query: string): string {
  const label = `terminate and ${confirm.checkoutRow ? 'change branch to' : 'checkout'} ${confirm.branch}`;
  const url = confirm.checkoutRow
    ? href('/api/checkout-branch', { key: confirm.key, branch: confirm.branch, terminate: 1 }, query)
    : href('/api/repo-sync', { key: confirm.key, action: 'checkout', clone: addr, branch: confirm.branch, terminate: 1 }, query);
  return (
    `<div class="term-foot">`
      + `<button class="term-confirm" data-testid="term-confirm" data-indicator="_termBusy" data-attr:disabled="$_termBusy"`
        + ` data-on:click="${attr(`$_termBusy || @post('${url}')`)}"`
        + ` data-text="$_termBusy ? 'terminating…' : ${jsString(label)}">${escapeHtml(label)}</button>`
    + `</div>`
  );
}

/**
 * A one-time question: VS Code shows a tmux terminal's tab as "tmux" unless its
 * settings say to show the title the terminal sets — Claude Code's status.
 * Empty, it is the answered question: the same id, so an answer patches it away.
 */
export function tabTitleOffer(editors: string[], query: string): string {
  if (!editors.length) return `<div id="term-offer"></div>`;
  const answer = (yes: boolean) => `@post('${href('/api/vscode-tab-title', { answer: yes ? 'yes' : 'no' }, query)}')`;
  return (
    `<div id="term-offer" class="term-offer" data-testid="term-offer">`
      + `<span class="term-path">Show Claude's status in ${escapeHtml(editors.join(' and '))} tab titles instead of "tmux"?`
        + ` This sets <code>"terminal.integrated.tabs.title": "\${sequence}"</code> in its user settings.</span>`
      + `<span class="inline-action" data-testid="term-offer-yes" data-on:click="${attr(answer(true))}">turn on</span>`
      + `<span class="inline-action term-kill" data-testid="term-offer-no" data-on:click="${attr(answer(false))}">no thanks</span>`
    + `</div>`
  );
}

/** One event of a terminal's stream, as public/terminal.ts reads it. `data` must hold no newline. */
/**
 * One event on a dialog's terminal stream. Every frame names its terminal (a
 * tmux session id, which has no space in it), because one stream carries them all.
 */
export function terminalFrame(event: 'sid' | 'out' | 'exit' | 'fail', session: string, data: string): string {
  return `event: ${event}\ndata: ${session} ${data.replace(/\s+/g, ' ')}\n\n`;
}

export const TERMINAL_CSS = `
        .term-modal { position:fixed;top:3vh;left:2vw;right:2vw;bottom:3vh;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:12px;z-index:300;display:flex;flex-direction:column;gap:8px;font-size:12px;color:#c9d1d9;font-family:"JetBrains Mono",monospace; }
        .term-head { display:flex;align-items:center;gap:8px; }
        .term-path { flex:1;color:#8b949e;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
        .term-list { flex:1;min-height:0;display:flex;gap:8px;overflow-x:auto; }
        .term-card { flex:1 1 0;min-width:600px;display:flex;flex-direction:column;border:1px solid #30363d;border-radius:6px;overflow:hidden;background:#0d1117; }
        .term-title { display:flex;align-items:center;gap:6px;padding:4px 8px;background:#161b22;border-bottom:1px solid #30363d; }
        .term-name { flex:1;color:#e6edf3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
        .term-kill, .term-kill:hover { color:#f85149;border-color:#f85149;background:#2d1517; }
        .term-empty { margin:auto;color:#8b949e;text-align:center; }
        .term-question { color:#e6edf3;font-weight:600; }
        .term-foot { display:flex;justify-content:flex-end; }
        .term-confirm { font:inherit;font-size:13px;padding:6px 14px;border-radius:6px;border:1px solid #f85149;background:#da3633;color:#fff;cursor:pointer; }
        .term-confirm:hover { background:#f85149; }
        .term-confirm:disabled { opacity:0.6;cursor:wait; }
        .term-offer { display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid #30363d;border-radius:6px;background:#0d1117; }
        .term-offer .term-path { white-space:normal; }
        .term-install-cmd { display:inline-block;margin-top:6px;padding:6px 12px;background:#0d1117;border:1px solid #30363d;border-radius:6px;color:#e6edf3;font-size:13px;cursor:pointer; }
        .term-install-cmd.copied { border-color:#3fb950; }
        tmux-term { display:block;flex:1;min-height:0;padding:4px;overflow:hidden; }`;
