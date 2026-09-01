// The whole of the browser's own code.
//
// Everything else the page does is a Datastar `data-*` expression; this file
// exists because you cannot patch console.error, set window.onerror, or listen
// in the CAPTURE phase from an attribute. It routes every frontend failure to
// the sticky "There are errors in dev console" banner (#_err). See CLAUDE.md: no
// inline error rendering, no retry buttons.
//
// Loaded from <head> as a CLASSIC script, so it is installed before the datastar
// module is even fetched — the only way the script-error listener below can
// catch that module failing to load.
{
    const origError = console.error;
    const showBanner = () => { const banner = document.getElementById('_err'); if (banner) banner.style.display = ''; };
    console.error = (...args: unknown[]) => { origError.apply(console, args); showBanner(); setTimeout(showBanner, 0); };
    window.onerror = (msg, _src, _line, _col, err) => { origError.call(console, err || msg); showBanner(); setTimeout(showBanner, 0); };
    window.addEventListener('unhandledrejection', event => console.error(event.reason));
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
}
