// Hands the server-rendered data to the dashboard's browser JS.
//
// The server emits it as <script type="application/json" id="__dash-data">
// rather than an inline assignment, so no executable code ships inside the
// HTML — see the `dashData` comment in dashboard-html.js. This file is the one
// statement that turns that payload into `window.__DASH`, and it must load
// before dashboard.js and repo-picker.js, which read it.
window.__DASH = JSON.parse(document.getElementById('__dash-data').textContent);
