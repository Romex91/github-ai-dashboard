// <tmux-term>: a live tmux terminal on the page.
//
// The second and last file in public/ (see CLAUDE.md), here for the same reason
// as the first: it cannot be an attribute. A terminal is a keyboard, a byte
// stream and a canvas, held open for as long as the element is on the page —
// state and lifetime that no data-* expression has.
//
// It is deliberately only the PIPE. The server decides which terminals exist
// and draws everything around them (server/render/terminal-view.ts); this
// element takes three URLs and its tmux session from its attributes and moves bytes:
//   stream  — an event stream: `sid` (this hold's id), `out` (base64 bytes to
//             draw), `size` (`<cols> <rows>` of the tmux pane, which the
//             terminal is drawn at: the window is as small as its smallest
//             client, VS Code's say, and its programs draw for that), `note` (markup for the element's `.term-note`: connecting,
//             or why it is still empty and when the server tries again),
//             `exit` (the terminal ended), `fail` (it is not there),
//             each `<session> <data>`. The terminals with the same `stream`
//             SHARE one: a browser holds at most six connections to a host, and
//             with a stream each, four terminals and the page's own streams
//             used them all — every keystroke then waited for a free one forever.
//   session — which tmux session this element shows
//   input   — POST what was typed, with ?sid=
//   resize  — POST ?sid=&cols=&rows= the ELEMENT's size, when it changes
//   file    — POST ?sid=&name= a file pasted or dropped onto the terminal; the
//             answer is where the server kept it, on the terminal's machine,
//             and that path is pasted into the terminal
// Shown in a frame (a decision report waiting after a pick), the first key typed
// tells the page around it, which then gives the frame the whole window: the
// same terminals, never drawn again, so the typing goes on uninterrupted.
// A hidden page holds no stream (see `visibilitychange` below): it lets go of
// its terminals, and takes them up again, from a clean screen, when shown.
// A terminal that ends says so with a bubbling `term-exit` event, which the
// dialog answers with an ordinary `@get` for its list.

// xterm.js and its fit addon, as the vendored bundles leave them on the page.
declare const Terminal: any;
declare const FitAddon: any;

// Loaded on the first terminal, not with the page: half a megabyte nobody
// should pay for to read a dashboard.
const XTERM_SCRIPTS = ['/public/vendor/xterm-6.0.0.js', '/public/vendor/xterm-addon-fit-0.11.0.js'];
let xterm: Promise<void> | null = null;
function loadXterm(): Promise<void> {
  xterm ??= (async () => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/public/vendor/xterm-6.0.0.css';
    document.head.append(css);
    for (const src of XTERM_SCRIPTS) {
      await new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error(`could not load ${src}`));
        document.head.append(script);
      });
    }
  })();
  return xterm;
}

/** What a stream's frames are handed to: one terminal's element. */
interface Member {
  size(): { cols: number; rows: number };
  on(event: 'sid' | 'out' | 'size' | 'note' | 'exit' | 'fail', data: string): void;
  /** The stream to the dashboard dropped; the browser is opening it again. */
  lost(): void;
  /** The page was hidden: the stream is let go of until it is shown again. */
  paused(): void;
}

/**
 * One stream, for every terminal that names it. When one joins or leaves, the
 * stream is opened again with the new set — on the next microtask, so a
 * dialog's terminals, which all connect in one patch, open it once. Opening
 * again attaches every terminal anew; each starts from a clean screen.
 */

/** In a frame, says once to the page around it that the user types here: it then gives the frame the whole window. */
let toldTyping = false;
function typingInFrame(): void {
  if (toldTyping || window.parent === window) return;
  toldTyping = true;
  window.parent.postMessage({ ghd: 'typing' }, '*');
}
class Hub {
  private readonly members = new Map<string, Member>();
  private source: EventSource | null = null;
  private queued = false;
  private readonly url: string;
  constructor(url: string) { this.url = url; }

  join(session: string, member: Member): void { this.members.set(session, member); this.reopen(); }
  leave(session: string): void { this.members.delete(session); this.reopen(); }
  /** Let go of the stream now: the page is being left. */
  close(): void { this.source?.close(); this.source = null; }
  /** Let go of the stream while the page is hidden. */
  pause(): void { this.close(); this.members.forEach((member) => member.paused()); }

  reopen(): void {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      this.source?.close();
      this.source = null;
      if (!this.members.size) { hubs.delete(this.url); return; }
      if (document.hidden) return;
      const target = new URL(this.url, location.href);
      for (const session of this.members.keys()) target.searchParams.append('id', session);
      const { cols, rows } = [...this.members.values()][0]!.size();
      target.searchParams.set('cols', String(cols));
      target.searchParams.set('rows', String(rows));
      const source = new EventSource(target.href);
      for (const event of ['sid', 'out', 'size', 'note', 'exit', 'fail'] as const) {
        source.addEventListener(event, (frame) => {
          const data = (frame as MessageEvent).data as string;
          const space = data.indexOf(' ');
          this.members.get(data.slice(0, space))?.on(event, data.slice(space + 1));
        });
      }
      source.onerror = () => {
        // CONNECTING is the browser retrying by itself (a server restart). CLOSED
        // is a refusal — a non-200 answer — which it never retries.
        if (source.readyState === EventSource.CLOSED) console.error(`terminal stream refused: ${this.url}`);
        else this.members.forEach((member) => member.lost());
      };
      this.source = source;
    });
  }
}
const hubs = new Map<string, Hub>();

// Leaving the terminals page (its back button): the streams are closed here
// first, or the browser drops them and `onerror` reports a refusal. A page the
// browser kept and shows again (forward) has no streams left: it loads anew.
addEventListener('pagehide', () => hubs.forEach((hub) => hub.close()));
addEventListener('pageshow', (event) => { if (event.persisted && hubs.size) location.reload(); });
// A tab in the background lets go of its terminals: a browser holds at most six
// connections to a host, and hidden tabs holding streams nobody watches left
// none for the keystrokes of the tab in front. Shown again, it takes them up anew.
document.addEventListener('visibilitychange', () => hubs.forEach((hub) => (document.hidden ? hub.pause() : hub.reopen())));

class TmuxTerm extends HTMLElement {
  stop: (() => void) | null = null;

  connectedCallback(): void {
    // A rejection here reaches `unhandledrejection`, and so the error banner.
    void this.start();
  }

  disconnectedCallback(): void {
    this.stop?.();
    this.stop = null;
  }

  async start(): Promise<void> {
    await loadXterm();
    if (!this.isConnected || this.stop) return;

    // minimumContrastRatio: text too dark for the dark background is drawn
    // lighter. A program set to a light theme — Claude Code's "light" writes
    // its questions in palette black (38;5;16) — is otherwise black on black.
    // The server's `.term-note` (terminal-view.ts): Loading... until the screen
    // comes, then whatever the stream says while the terminal is empty.
    const note = this.querySelector<HTMLElement>('.term-note')!;
    const say = (text: string): void => { note.textContent = text; note.hidden = false; };
    const term = new Terminal({ fontSize: 12, cursorBlink: true, scrollback: 5000, minimumContrastRatio: 4.5, theme: { background: '#0d1117' } });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    // The browser's back and forward keys, when the server's `history-keys` says
    // they are the browser's (tray Settings): xterm leaves them alone and the
    // browser goes back or forward. No browser API names its own shortcuts, so
    // these are the usual ones: Alt+arrow elsewhere, Cmd+arrow or Cmd+[ ] on a Mac.
    const historyKeys = this.hasAttribute('history-keys');
    const IS_MAC = /Mac/.test(navigator.platform);
    term.attachCustomKeyEventHandler((event: KeyboardEvent) => {
      // Ctrl+Shift+V is the browser's own paste as plain text, so text only: an image comes by Ctrl+V, Cmd+V or a drop, which need no clipboard permission (reading the clipboard here asked for one on every checkout's host name).
      if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'v') return false;
      // Ctrl+V off a Mac is the browser's paste too (a Mac pastes with Cmd+V): left to xterm it is the ^V byte, which Claude Code takes for its own image paste.
      if (!IS_MAC && event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'v') return false;
      if (!historyKeys) return true;
      const only = (held: boolean): boolean => held && [event.altKey, event.metaKey, event.ctrlKey, event.shiftKey].filter(Boolean).length === 1;
      const history = (only(event.altKey) && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'))
        || (only(event.metaKey) && ['ArrowLeft', 'ArrowRight', '[', ']'].includes(event.key));
      return !history;
    });
    term.open(this);
    // The up-and-down wheel belongs to the terminal while the pointer is on it.
    // xterm scrolls its own lines; at the top or the bottom it lets the event
    // through, and the page behind the dialog scrolled instead. A sideways swipe
    // is let through: it scrolls the dialog's row of terminals.
    this.addEventListener('wheel', (event) => {
      if (Math.abs(event.deltaY) >= Math.abs(event.deltaX)) event.preventDefault();
    }, { passive: false });

    const url = (attribute: string, params: Record<string, string | number>): string => {
      const target = new URL(this.getAttribute(attribute)!, location.href);
      for (const [name, value] of Object.entries(params)) target.searchParams.set(name, String(value));
      return target.href;
    };

    // One request at a time, in the order things happened: two keystrokes
    // posted side by side can arrive swapped.
    let sid = '';
    let stopped = false;
    let ended = false;
    let sent: Promise<void> = Promise.resolve();
    const post = (attribute: string, params: Record<string, string | number>, body?: string): void => {
      const done = sent.then(async () => {
        // Nothing to say before the stream names this hold, or once the element has let go of it.
        if (!sid || stopped) return;
        const target = url(attribute, { ...params, sid });
        const res = await fetch(target, { method: 'POST', body });
        if (!res.ok) throw new Error(`${target} answered ${res.status}: ${await res.text()}`);
      });
      // `done` is left to reject, and that is what reaches the banner. The QUEUE
      // carries on behind it: one refused keystroke must not drop every later one.
      sent = done.then(undefined, () => undefined);
    };

    // Two sizes. The element's (`box`) is what this page asks tmux for. The
    // pane's (`pane`, from the stream) is what the terminal is drawn at: with a
    // VS Code terminal on the same session the window can be smaller than the
    // box, and a program drawing for the smaller size into the larger one lands
    // askew — lines doubled, text left behind.
    let pane: { cols: number; rows: number } | null = null;
    let told = '';
    const box = (): { cols: number; rows: number } => {
      const fits = fit.proposeDimensions() as { cols: number; rows: number } | undefined;
      return fits && fits.cols > 0 && fits.rows > 0 ? { cols: fits.cols, rows: fits.rows } : { cols: term.cols, rows: term.rows };
    };
    const sendSize = (): void => post('resize', box());
    const layout = (): void => {
      const mine = box();
      if (`${mine.cols}x${mine.rows}` !== told) {
        told = `${mine.cols}x${mine.rows}`;
        sendSize();
      }
      const want = pane ?? mine;
      if (term.cols !== want.cols || term.rows !== want.rows) term.resize(want.cols, want.rows);
    };
    layout();

    const session = this.getAttribute('session')!;
    const streamUrl = this.getAttribute('stream')!;
    const hub = hubs.get(streamUrl) ?? new Hub(streamUrl);
    hubs.set(streamUrl, hub);
    hub.join(session, {
      size: box,
      on: (event, data) => {
        if (event === 'sid') {
          // Also after a reconnect, which is a new hold: start from a clean
          // screen and say how large this terminal is now.
          sid = data;
          pane = null;
          told = '';
          term.reset();
          layout();
        } else if (event === 'size') {
          const [cols = 0, rows = 0] = data.split(' ').map(Number);
          pane = { cols, rows };
          layout();
        } else if (event === 'out') {
          note.hidden = true;
          term.write(Uint8Array.from(atob(data), (char) => char.charCodeAt(0)));
        } else if (event === 'note') {
          note.innerHTML = data;
          note.hidden = false;
        } else if (event === 'exit') {
          sid = '';
          // Out of the shared stream at once. Once its last terminal ends, the
          // server ends the stream, and the browser opens it again by itself,
          // naming this session: under the checkout question (which keeps its
          // terminals on screen while the checkout kills them) that reconnect
          // failed with "No terminal $7".
          ended = true;
          say('This terminal has ended.');
          hub.leave(session);
          this.dispatchEvent(new CustomEvent('term-exit', { bubbles: true }));
        } else {
          sid = '';
          // Why it failed, as an error: a click copies it (error-banner.ts).
          const error = Object.assign(document.createElement('div'), { className: 'term-note-error', title: 'Click to copy', textContent: data });
          error.dataset.ghdError = '';
          note.replaceChildren(error);
          note.hidden = false;
          console.error(`terminal failed: ${data}`);
        }
      },
      lost: () => say('Lost the connection to the dashboard. Reconnecting...'),
      // Its hold ends with the stream: nothing is posted for it until the next `sid`.
      paused: () => { sid = ''; },
    });

    term.onData((data: string) => post('input', {}, data));
    // A key pressed, not bytes the terminal answers by itself (onData carries those too): the user types.
    term.onKey(typingInFrame);

    // A file pasted or dropped here — a screenshot above all — goes to the
    // terminal's machine, and its path is pasted: Claude Code there attaches an
    // image pasted as its path. Its own image paste reads the clipboard of the
    // machine IT runs on, which is not this browser's when the terminal is on
    // another machine. Text is left to xterm.
    const listening = new AbortController();
    // What is going on, over the whole terminal (dimmed) from the first moment until it is done: a big screenshot over ssh takes seconds.
    const busy = async (text: string, work: (shown: HTMLElement) => Promise<void>): Promise<void> => {
      const shown = Object.assign(document.createElement('div'), { className: 'term-upload-cover', textContent: text });
      this.append(shown);
      try {
        await work(shown);
      } finally {
        // Gone whether it worked or not; a failure goes on to the error popup.
        shown.remove();
      }
    };
    const send = async (files: File[], shown: HTMLElement): Promise<void> => {
      const paths: string[] = [];
      for (const [n, file] of files.entries()) {
        shown.textContent = `Uploading ${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)${files.length > 1 ? ` — ${n + 1} of ${files.length}` : ''}…`;
        const target = url('file', { sid, name: file.name });
        const res = await fetch(target, { method: 'POST', body: file });
        if (!res.ok) throw new Error(`${target} answered ${res.status}: ${await res.text()}`);
        paths.push(await res.text());
      }
      term.paste(`${paths.join(' ')} `);
    };
    // Capturing, so xterm's own paste on its textarea never sees it.
    this.addEventListener('paste', (event) => {
      const files = [...(event.clipboardData?.files ?? [])];
      if (!files.length) return;
      event.preventDefault();
      event.stopPropagation();
      void busy('Uploading…', (shown) => send(files, shown));
    }, { capture: true, signal: listening.signal });
    this.addEventListener('dragover', (event) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    }, { signal: listening.signal });
    this.addEventListener('drop', (event) => {
      const files = [...(event.dataTransfer?.files ?? [])];
      if (!files.length) return;
      event.preventDefault();
      void busy('Uploading…', (shown) => send(files, shown));
    }, { signal: listening.signal });

    const observer = new ResizeObserver(layout);
    observer.observe(this);
    term.focus();

    this.stop = () => {
      stopped = true;
      observer.disconnect();
      listening.abort();
      if (!ended) hub.leave(session);
      term.dispose();
    };
  }
}

customElements.define('tmux-term', TmuxTerm);
