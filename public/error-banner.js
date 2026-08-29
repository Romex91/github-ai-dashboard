// Routes every frontend failure to the sticky "There are errors in dev console"
// banner (#_err). See CLAUDE.md: no inline error rendering, no retry buttons.
//
// Loaded by BOTH pages — the shell (public/index.html) and the dashboard the
// shell document.writes in — because each is a fresh document that re-runs its
// own scripts. It used to be a copy-pasted inline <script> in each; a real file
// means istanbul instruments it once and nyc can annotate it.
{
    const origError = console.error;
    const showBanner = () => { const banner = document.getElementById('_err'); if (banner) banner.style.display = ''; };
    console.error = (...args) => { origError.apply(console, args); showBanner(); setTimeout(showBanner, 0); };
    window.onerror = (msg, src, line, col, err) => { origError.call(console, err || msg); showBanner(); setTimeout(showBanner, 0); };
    window.addEventListener('unhandledrejection', event => console.error(event.reason));
}

// The banner's own click handler. Lived in an onclick= attribute, which no
// coverage report can see.
function explainErrorBanner() {
    alert('Check the browser dev console for error details');
}
