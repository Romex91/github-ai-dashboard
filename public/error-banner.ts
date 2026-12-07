// The whole of the browser's own code that is not the terminal.
//
// Everything else the page does is a Datastar `data-*` expression; this file
// exists because you cannot patch console.error, set window.onerror, listen in
// the CAPTURE phase, or hear every request of the page from an attribute. It
// does three things for every page that loads it (the dashboard, the tray, the
// terminals page), so no button has to do them on its own:
//
// 1. Every frontend failure goes to console.error, which raises the sticky
//    "There are errors in dev console" marker (#_err) AND a popup that says
//    what failed, on top of every dialog, until the user closes it (the
//    marker opens it again). A server
//    failure reaches it the same way: handlePost sends it as `_streamError`,
//    which the page logs. See CLAUDE.md: no inline error rendering, no retry
//    buttons.
// 2. A control whose request is still running (a click's @post or @get) has a
//    spinner next to it until the answer is in, whatever the button says.
// 3. A request the server answered with an error status, or that never
//    reached the server after all of Datastar's retries, is reported as such.
// 4. Every error text copies itself on a click, and says "copied" where it
//    was clicked: a line of the popup, or anything the server marked with
//    `data-ghd-error` (a failed row's status, a terminal that cannot connect,
//    an ssh host's error). An error is read to be pasted somewhere.
//
// Loaded from <head> as a CLASSIC script, so it is installed before the datastar
// module is even fetched — the only way the script-error listener below can
// catch that module failing to load.
{
    const origError = console.error;
    const showBanner = () => { const banner = document.getElementById('_err'); if (banner) banner.style.display = ''; };

    // --- 1. the popup ---------------------------------------------------------
    // Built here, not in each page's markup: one popup, the same on every page.
    // The latest messages, newest last; a few is enough to read, the console has all.
    const KEPT = 5;
    const messages: string[] = [];
    const text = (arg: unknown): string => {
        if (arg instanceof Error) return arg.message;
        if (typeof arg === 'string') return arg;
        // eslint-disable-next-line no-restricted-syntax -- inside the error reporter: a circular object would throw out of console.error itself and lose the failure it reports
        try { return JSON.stringify(arg); } catch { return String(arg); }
    };
    const showPopup = () => {
        if (!document.body) return;
        let popup = document.getElementById('_errPopup');
        if (!popup) {
            popup = document.createElement('div');
            popup.id = '_errPopup';
            popup.setAttribute('role', 'alert');
            popup.dataset.testid = 'error-popup';
            const close = document.createElement('button');
            close.className = '_errClose';
            close.dataset.testid = 'error-popup-close';
            close.title = 'Close';
            close.textContent = '✕';
            // Hidden, not emptied: the red marker (#_err) brings the same messages back.
            close.addEventListener('click', () => { popup!.style.display = 'none'; });
            const title = document.createElement('div');
            title.className = '_errTitle';
            title.textContent = 'Something failed';
            const list = document.createElement('div');
            list.className = '_errList';
            popup.append(close, title, list);
            document.body.append(popup);
        }
        popup.style.display = '';
        const list = popup.querySelector('._errList')!;
        list.replaceChildren(...messages.map((message) => {
            const line = document.createElement('div');
            line.className = '_errLine';
            line.title = 'Click to copy';
            line.textContent = message;
            return line;
        }));
    };
    const report = (args: unknown[]) => {
        messages.push(args.map(text).join(' ').trim() || 'Unknown error');
        messages.splice(0, Math.max(0, messages.length - KEPT));
        showBanner(); setTimeout(showBanner, 0);
        // Before <body> exists (a failure while the page loads), at the first moment it does.
        if (document.body) showPopup(); else document.addEventListener('DOMContentLoaded', showPopup, { once: true });
    };
    console.error = (...args: unknown[]) => { origError.apply(console, args); report(args); };
    window.onerror = (msg, _src, _line, _col, err) => { origError.call(console, err || msg); report([err || msg]); };
    window.addEventListener('unhandledrejection', event => console.error(event.reason));
    // The red "errors" marker every page has: a click shows the popup again.
    document.addEventListener('click', (event) => { if (messages.length && event.target instanceof Element && event.target.closest('#_err')) showPopup(); });
    // A <script> that fails to load fires `error` ON THE ELEMENT: it does not
    // bubble, never reaches window.onerror, and the page then renders fine with
    // everything that file drove dead and the banner hidden. Capture is the only
    // phase that sees it.
    //
    // SCRIPT only, deliberately: a failed webfont or stylesheet fires here too,
    // and raising the banner over a 404'd font is the cry-wolf that stops people
    // reading the banner that matters.
    window.addEventListener('error', event => {
        const target = event.target;
        if (target !== window && target instanceof HTMLScriptElement) {
            console.error('Failed to load script: ' + target.src);
        }
    }, true);

    // --- 4. a click copies an error ----------------------------------------------
    // Not when the click ends a selection of part of it: that part is what is wanted.
    document.addEventListener('click', (event) => {
        const error = event.target instanceof Element && event.target.closest('[data-ghd-error], #_errPopup ._errLine');
        if (!(error instanceof HTMLElement) || getSelection()?.toString()) return;
        const copied = error.innerText.trim();
        // The clipboard API is only there on a secure origin: localhost, or https. A dashboard opened by
        // another machine's address (http://linux-fast:7777) copies the old way, through a selected field.
        // A refusal of either reaches the popup: a rejection, or execCommand answering false.
        if (navigator.clipboard) void navigator.clipboard.writeText(copied);
        else {
            const field = Object.assign(document.createElement('textarea'), { value: copied });
            field.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
            document.body.append(field);
            field.select();
            if (!document.execCommand('copy')) console.error('Could not copy the error: the browser refused.');
            field.remove();
        }
        let tip = document.getElementById('_copied');
        if (!tip) {
            tip = document.createElement('div');
            tip.id = '_copied';
            tip.dataset.testid = 'error-copied';
            tip.textContent = 'copied';
            document.body.append(tip);
        }
        tip.style.left = `${event.clientX}px`;
        tip.style.top = `${event.clientY}px`;
        tip.style.display = '';
        clearTimeout(Number(tip.dataset.timer));
        tip.dataset.timer = String(setTimeout(() => { tip!.style.display = 'none'; }, 1200));
    });

    // --- 2. and 3. requests -----------------------------------------------------
    // Datastar announces every request on the document: `started` and
    // `finished` around it, `error` for an error status, `retries-failed` when
    // the server could not be reached at all.
    //
    // Only what a person set off gets the spinner: an element with a handler for
    // a click, a change, a key or a submit — a button, a link, or a span or a
    // list item that acts as one. An element that opens a request by itself
    // (data-init, data-on:intersect: the page's live stream, a row asking for
    // its verdict) is not something anyone is waiting on, and a stream never
    // finishes.
    const BY_A_PERSON = /^data-on:(click|dblclick|change|input|keydown|keyup|submit)\b/;
    const holder = (el: unknown): Element | null => {
        if (!(el instanceof Element) || !el.getAttributeNames().some((name) => BY_A_PERSON.test(name))) return null;
        // A form field draws no ::after of its own: a checkbox's or radio's label, or the row a text field or a select sits in.
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return el.closest('label') ?? el.parentElement;
        return el;
    };
    const running = new WeakMap<Element, number>();
    const mark = (el: Element, by: number) => {
        const now = Math.max(0, (running.get(el) ?? 0) + by);
        running.set(el, now);
        if (now) el.setAttribute('data-ghd-busy', ''); else el.removeAttribute('data-ghd-busy');
    };
    document.addEventListener('datastar-fetch', (event) => {
        const { type, el, argsRaw } = (event as CustomEvent<{ type: string; el: unknown; argsRaw: Record<string, string> }>).detail;
        const control = holder(el);
        if (type === 'started' && control) mark(control, 1);
        else if (type === 'finished' && control) mark(control, -1);
        else if (type === 'error') console.error(`The dashboard answered a request with HTTP ${argsRaw?.status ?? '?'}${argsRaw?.message ? `: ${argsRaw.message}` : ''}`);
        else if (type === 'retries-failed') console.error('Could not reach the dashboard server: the request was given up after several tries. Is it running?');
    });

    // The popup's and the spinner's look: here with them, so every page has it.
    const style = document.createElement('style');
    style.textContent = `
        #_errPopup { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); z-index: 2147483000; width: min(720px, calc(100vw - 24px)); max-height: 50vh; overflow-y: auto;
            background: #2d1214; border: 1px solid #f85149; border-radius: 8px; box-shadow: 0 8px 24px rgba(0,0,0,.6); padding: 10px 36px 10px 14px; color: #ffdcd7; font: 12px/1.45 "JetBrains Mono", ui-monospace, monospace; }
        #_errPopup ._errTitle { font-weight: 700; color: #f85149; margin-bottom: 4px; }
        #_errPopup ._errLine { white-space: pre-wrap; overflow-wrap: anywhere; padding: 4px 0; border-top: 1px solid #5a1e22; }
        #_errPopup ._errLine:first-child { border-top: none; }
        #_errPopup ._errLine, [data-ghd-error] { cursor: copy; }
        #_copied { position: fixed; z-index: 2147483001; transform: translate(-50%, -140%); pointer-events: none; background: #1a3a1a; border: 1px solid #3fb950;
            border-radius: 4px; padding: 2px 8px; color: #3fb950; font: 11px/1.4 -apple-system, BlinkMacSystemFont, sans-serif; white-space: nowrap; }
        #_errPopup ._errClose { position: absolute; top: 6px; right: 8px; background: none; border: none; color: #ffdcd7; font-size: 14px; cursor: pointer; }
        [data-ghd-busy]::after { content: ''; display: inline-block; width: 9px; height: 9px; margin-left: 6px; vertical-align: -1px;
            border: 1.5px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: _ghd-spin .7s linear infinite; }
        @keyframes _ghd-spin { to { transform: rotate(360deg); } }`;
    document.head.append(style);
}
