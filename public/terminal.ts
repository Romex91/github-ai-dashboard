// <tmux-term>: a live tmux terminal on the page.
//
// The second and last file in public/ (see CLAUDE.md), here for the same reason
// as the first: it cannot be an attribute. A terminal is a keyboard, a byte
// stream and a canvas, held open for as long as the element is on the page —
// state and lifetime that no data-* expression has.
//
// It is deliberately only the PIPE. The server decides which terminals exist
// and draws everything around them (server/render/terminal-view.ts); this
// element takes three URLs from its attributes and moves bytes:
//   stream  — an event stream: `sid` (this hold's id), `out` (base64 bytes to
//             draw), `exit` (the terminal ended), `fail` (it could not attach)
//   input   — POST what was typed, with ?sid=
//   resize  — POST ?sid=&cols=&rows= when the element changes size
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

    const term = new Terminal({ fontSize: 12, cursorBlink: true, scrollback: 5000, theme: { background: '#0d1117' } });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(this);
    fit.fit();
    // The wheel belongs to the terminal while the pointer is on it. xterm scrolls
    // its own lines; at the top or the bottom it lets the event through, and the
    // page behind the dialog scrolled instead.
    this.addEventListener('wheel', (event) => event.preventDefault(), { passive: false });

    const url = (attribute: string, params: Record<string, string | number>): string => {
      const target = new URL(this.getAttribute(attribute)!, location.href);
      for (const [name, value] of Object.entries(params)) target.searchParams.set(name, String(value));
      return target.href;
    };

    // One request at a time, in the order things happened: two keystrokes
    // posted side by side can arrive swapped.
    let sid = '';
    let stopped = false;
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

    const source = new EventSource(url('stream', { cols: term.cols, rows: term.rows }));
    source.addEventListener('sid', (event) => {
      // Also after a reconnect, which is a new hold: start from a clean screen
      // and say how large this terminal is now.
      sid = (event as MessageEvent).data;
      term.reset();
      post('resize', { cols: term.cols, rows: term.rows });
    });
    source.addEventListener('out', (event) => {
      term.write(Uint8Array.from(atob((event as MessageEvent).data), (char) => char.charCodeAt(0)));
    });
    source.addEventListener('exit', () => {
      source.close();
      this.dispatchEvent(new CustomEvent('term-exit', { bubbles: true }));
    });
    source.addEventListener('fail', (event) => {
      source.close();
      console.error(`terminal failed: ${(event as MessageEvent).data}`);
    });
    source.onerror = () => {
      // CONNECTING is the browser retrying by itself (a server restart). CLOSED
      // is a refusal — a non-200 answer — which it never retries.
      if (source.readyState === EventSource.CLOSED) console.error(`terminal stream refused: ${this.getAttribute('stream')}`);
    };

    term.onData((data: string) => post('input', {}, data));
    term.onResize(({ cols, rows }: { cols: number; rows: number }) => post('resize', { cols, rows }));
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(this);
    term.focus();

    this.stop = () => {
      stopped = true;
      observer.disconnect();
      source.close();
      term.dispose();
    };
  }
}

customElements.define('tmux-term', TmuxTerm);
