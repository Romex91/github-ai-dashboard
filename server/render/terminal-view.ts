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
import type { TmuxSession } from '../../shared/types.ts';
import { href, toHomePath } from './row-render.ts';

/**
 * Close the dialog AND drop its terminals. Hiding alone would leave every
 * `<tmux-term>` connected, each holding a tmux client open for a dialog nobody
 * sees; removing the elements is what lets go of them.
 */
const CLOSE = `$_termOpen = false; document.getElementById('term-list').replaceChildren()`;

const EMPTY_MODAL = `<div id="term-modal" class="term-modal" data-testid="term-modal"><div id="term-list"></div></div>`;

/** The dialog as the page ships it: closed and empty, filled by the first click on a row's tmux button. */
export function terminalHost(): string {
  return `<div id="term-host" data-testid="term-host" style="display:none" data-show="$_termOpen">
  <div class="dlg-overlay" data-testid="term-overlay" data-on:click="${CLOSE}"></div>
  ${EMPTY_MODAL}
</div>`;
}

export interface TerminalDialog {
  /** The checkout, as a clone address. */
  addr: string;
  sessions: TmuxSession[];
  query: string;
}

/** `$3` → `3`: tmux's session id as something an element id can hold. */
const domId = (session: TmuxSession): string => session.id.replace(/\W/g, '');

function card(addr: string, session: TmuxSession, query: string): string {
  const at = { clonePath: addr, id: session.id };
  // data-ignore-morph: xterm.js builds its own DOM inside the element, and a
  // later patch of the dialog (a new terminal, a rename) must leave it alone.
  return `<div class="term-card" id="term-card-${domId(session)}" data-testid="term-card">
      <div class="term-title">
        <span class="term-name" data-testid="term-name">${escapeHtml(session.name)}</span>
        <span class="inline-action" data-testid="term-rename" title="Have the AI name this terminal again, from what is on it now" data-on:click="@post('${href('/api/terminals/rename', at, query)}')">rename</span>
        <span class="inline-action term-kill" data-testid="term-kill" title="End this terminal and everything running in it" data-on:click="@post('${href('/api/terminals/kill', at, query)}')">kill</span>
      </div>
      <tmux-term id="tmux-term-${domId(session)}" data-ignore-morph
        stream="${href('/api/terminals/stream', at, query)}"
        input="${href('/api/terminals/input', {}, query)}"
        resize="${href('/api/terminals/resize', {}, query)}"></tmux-term>
    </div>`;
}

/**
 * The dialog for one checkout. Patched in by id, so a terminal that is already
 * on the page keeps its element — and its connection — when a neighbour is
 * added, renamed or killed.
 */
export function terminalDialog({ addr, sessions, query }: TerminalDialog): string {
  const list = href('/api/terminals', { clonePath: addr }, query);
  return `<div id="term-modal" class="term-modal" data-testid="term-modal" data-on:term-exit="@get('${list}')">
    <div class="term-head">
      <span class="term-path" data-testid="term-path">tmux terminals in ${escapeHtml(toHomePath(addr))}</span>
      <span class="inline-action" data-testid="term-new" data-on:click="@post('${href('/api/terminals/new', { clonePath: addr }, query)}')">+ new terminal</span>
      <span class="inline-action term-close" data-testid="term-close" data-on:click="${CLOSE}">close</span>
    </div>
    <div id="term-list" class="term-list" data-testid="term-list">
      ${sessions.length
    ? sessions.map((session) => card(addr, session, query)).join('\n      ')
    : '<p class="term-empty" data-testid="term-empty">No terminals in this checkout yet.</p>'}
    </div>
  </div>`;
}

/** One event of a terminal's stream, as public/terminal.ts reads it. `data` must hold no newline. */
export function terminalFrame(event: 'sid' | 'out' | 'exit' | 'fail', data: string): string {
  return `event: ${event}\ndata: ${data.replace(/\s+/g, ' ')}\n\n`;
}

export const TERMINAL_CSS = `
        .term-modal { position:fixed;top:3vh;left:2vw;right:2vw;bottom:3vh;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:12px;z-index:300;display:flex;flex-direction:column;gap:8px;font-size:12px;color:#c9d1d9;font-family:"JetBrains Mono",monospace; }
        .term-head { display:flex;align-items:center;gap:8px; }
        .term-path { flex:1;color:#8b949e;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
        .term-list { flex:1;min-height:0;display:flex;gap:8px;overflow-x:auto; }
        .term-card { flex:1 1 0;min-width:360px;display:flex;flex-direction:column;border:1px solid #30363d;border-radius:6px;overflow:hidden;background:#0d1117; }
        .term-title { display:flex;align-items:center;gap:6px;padding:4px 8px;background:#161b22;border-bottom:1px solid #30363d; }
        .term-name { flex:1;color:#e6edf3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
        .term-kill, .term-kill:hover { color:#f85149;border-color:#f85149;background:#2d1517; }
        .term-empty { margin:auto;color:#8b949e; }
        tmux-term { display:block;flex:1;min-height:0;padding:4px;overflow:hidden; }`;
