// The tray app: an icon in the menu bar / system tray, a small window on the
// dashboard, and a desktop notification for every event the server reports.
//
// It is a SHELL and nothing more. The window shows a page the server renders —
// `/tray`, from server/render/tray-html.ts — at a share of the screen the user
// picks in its Settings tab (/api/tray-window). The default share, on a laptop
// screen, is the `tray` viewport of abtests.config.ts (both read window.json),
// so what this window shows is A/B-tested like every other page, and nothing
// here draws content. What
// counts as an event, and how it is worded, is the server's too
// (/api/notifications).
//
// Run: npm run tray   (from the repo root; the dashboard server must be running)
import { app, BrowserWindow, Menu, Notification, Tray, nativeImage, screen, shell } from 'electron';

const SERVER = (process.env.GITHUB_STATUS_URL || `http://localhost:${process.env.PORT || 7777}`).replace(/\/$/, '');
const POLL_MS = 15_000;
/** A window opened after this long shows a page older than the server's last refresh could be. */
const STALE_MS = 5 * 60 * 1000;
const MAC = process.platform === 'darwin';
// Linux gets an ordinary window opened from the menu: its tray reports neither
// clicks nor where the icon is, so there is nothing to anchor a popover to.
const POPOVER = process.platform !== 'linux';

if (!app.requestSingleInstanceLock()) app.exit(0);
// Windows shows no notification from an app without one of these.
if (process.platform === 'win32') app.setAppUserModelId(process.execPath);

/**
 * The icon, drawn here because the repo ignores *.png: a ring, with a dot in it
 * while there is something unseen. A template image on macOS, so the menu bar
 * colours it; green elsewhere, which reads on a dark panel and a light one.
 */
function icon(unseen) {
  const px = 32;
  const sub = 4;
  const [r, g, b] = MAC ? [0, 0, 0] : [0x3f, 0xb9, 0x50];
  const bitmap = Buffer.alloc(px * px * 4);
  for (let y = 0; y < px; y++) {
    for (let x = 0; x < px; x++) {
      let hits = 0;
      for (let sy = 0; sy < sub; sy++) {
        for (let sx = 0; sx < sub; sx++) {
          const d = Math.hypot(x + (sx + 0.5) / sub - px / 2, y + (sy + 0.5) / sub - px / 2);
          if ((d >= 9.5 && d <= 13.5) || (unseen && d <= 5.5)) hits++;
        }
      }
      // BGRA with the alpha already multiplied in, which is what the bitmap is read as.
      const cover = hits / (sub * sub);
      bitmap.set([b * cover, g * cover, r * cover, 255 * cover].map(Math.round), (y * px + x) * 4);
    }
  }
  const image = nativeImage.createFromBitmap(bitmap, { width: px, height: px, scaleFactor: 2 });
  image.setTemplateImage(MAC);
  return image;
}

const openInBrowser = (url) => { if (/^https?:\/\//.test(url)) void shell.openExternal(url); };
const isDashboard = (url) => url === SERVER || url.startsWith(`${SERVER}/`);

// NOT `await app.whenReady()`: Electron holds "ready" back until this module has
// finished loading, so a top-level await on it waits for itself. The app then
// hangs before ready: a Dock icon that bounces for ever and no tray icon.
app.whenReady().then(() => {
  // A tray app has no business in the Dock.
  app.dock?.hide();

  let quitting = false;
  let loadedAt = 0;
  let loadFailed = false;
  let hiddenAt = 0;
  let unseen = false;

  const win = new BrowserWindow({
    // Sized by fit() before it is first shown. The share is of the PAGE, which is what the A/B viewport measures.
    useContentSize: true,
    show: false,
    frame: !POPOVER,
    resizable: false,
    fullscreenable: false,
    skipTaskbar: POPOVER,
    alwaysOnTop: POPOVER,
    autoHideMenuBar: true,
    title: 'GitHub AI Dashboard',
    backgroundColor: '#0d1117',
  });

  function load() {
    loadedAt = Date.now();
    loadFailed = false;
    // A failure is did-fail-load's to report; the rejection says the same thing twice.
    win.loadURL(`${SERVER}/tray`).catch((err) => console.error(`loading ${SERVER}/tray failed:`, err.message));
  }

  win.webContents.on('did-fail-load', (_event, _code, reason, url, isMainFrame) => {
    if (!isMainFrame || !isDashboard(url)) return;
    loadFailed = true;
    const text = `Cannot reach the dashboard at ${SERVER} (${reason}). Start it with ./enable.sh — this window reloads by itself.`;
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<body style="background:#0d1117;color:#8b949e;font:13px system-ui;padding:24px">${text}</body>`)}`);
  });
  // A link that leaves the server belongs in the real browser, not in the tray window.
  win.webContents.setWindowOpenHandler(({ url }) => { openInBrowser(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event, url) => {
    if (isDashboard(url)) return;
    event.preventDefault();
    openInBrowser(url);
  });
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });
  if (POPOVER) win.on('blur', () => { hiddenAt = Date.now(); win.hide(); });

  const tray = new Tray(icon(false));
  tray.setToolTip('GitHub AI Dashboard');

  /** Under the icon when the bar is at the top (macOS), above it when at the bottom (Windows), and always on screen. */
  function placeByTray() {
    const at = tray.getBounds();
    const { workArea } = screen.getDisplayMatching(at);
    const [width, height] = win.getSize();
    const clamp = (value, min, max) => Math.round(Math.min(Math.max(value, min), max));
    const below = at.y < workArea.y + workArea.height / 2;
    win.setPosition(
      clamp(at.x + at.width / 2 - width / 2, workArea.x, workArea.x + workArea.width - width),
      clamp(below ? at.y + at.height + 4 : at.y - height - 4, workArea.y, workArea.y + workArea.height - height),
    );
  }

  /** The share of the screen the Settings tab asks for, of the display the window opens on. */
  async function fit() {
    const res = await fetch(`${SERVER}/api/tray-window`);
    if (!res.ok) throw new Error(`${SERVER}/api/tray-window answered ${res.status} — is the server older than the tray app?`);
    const share = await res.json();
    const { workArea } = screen.getDisplayMatching(POPOVER ? tray.getBounds() : win.getBounds());
    win.setContentSize(Math.round(workArea.width * share.width / 100), Math.round(workArea.height * share.height / 100));
    if (POPOVER) placeByTray();
  }
  /** A server that is down keeps the window at the size it had: it opens anyway, on the "cannot reach" page. */
  const fitOrReport = () => fit().catch((err) => console.error('sizing the tray window failed:', err.cause?.message ?? err.message));

  // A size field in the Settings tab was saved: resize now, not at the next opening.
  win.webContents.session.webRequest.onCompleted({ urls: ['*://*/api/tray-window*'] }, ({ method, url, statusCode }) => {
    if (method === 'POST' && statusCode === 200 && isDashboard(url)) void fitOrReport();
  });

  async function show() {
    if (loadFailed || Date.now() - loadedAt > STALE_MS) load();
    await fitOrReport();
    if (POPOVER) placeByTray();
    win.show();
    win.focus();
    unseen = false;
    tray.setImage(icon(false));
  }

  function toggle() {
    if (win.isVisible()) { win.hide(); return; }
    // Clicking the icon while the window is up blurs it first, which hides it:
    // without this the same click would then open it again.
    if (Date.now() - hiddenAt > 300) show();
  }

  const live = new Set();
  function notify({ title, body, url }) {
    const notification = new Notification({ title, body });
    // Held until it is gone: a notification nothing refers to is collected, and its click with it.
    live.add(notification);
    notification.on('click', () => { live.delete(notification); openInBrowser(url); });
    notification.on('close', () => live.delete(notification));
    notification.show();
    // The page in the window predates whatever this is about.
    loadedAt = 0;
    if (!win.isVisible()) { unseen = true; tray.setImage(icon(true)); }
  }

  const menu = Menu.buildFromTemplate([
    { label: 'Show window', click: show },
    { label: 'Open dashboard in browser', click: () => openInBrowser(SERVER) },
    { type: 'separator' },
    { label: 'Send a test notification', click: () => notify({ title: 'GitHub AI Dashboard', body: 'Notifications work.', url: SERVER }) },
    { label: 'Open dev console', click: () => win.webContents.openDevTools({ mode: 'detach' }) },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]);
  if (POPOVER) {
    tray.on('click', toggle);
    tray.on('right-click', () => tray.popUpContextMenu(menu));
  } else {
    tray.setContextMenu(menu);
  }
  app.on('second-instance', () => { void show(); });
  // The window is only ever hidden, so this fires on quit alone; the default would quit on Windows and Linux anyway.
  app.on('window-all-closed', () => app.quit());

  // Ids rise with the clock (see DashEvent.id), so "now" means "nothing before I started".
  let since = Date.now();
  let lastFailure = '';
  async function poll() {
    const res = await fetch(`${SERVER}/api/notifications?since=${since}`);
    if (!res.ok) throw new Error(`${SERVER}/api/notifications answered ${res.status} — is the server older than the tray app?`);
    const { notifications } = await res.json();
    lastFailure = '';
    // The server is back: replace the "cannot reach" page.
    if (loadFailed) load();
    for (const notification of notifications) {
      since = Math.max(since, notification.id);
      notify(notification);
    }
  }
  /** Once per distinct failure, not once per poll: a stopped server would otherwise write four lines a minute. */
  function reportPollFailure(err) {
    const message = err.cause?.message ?? err.message;
    if (message !== lastFailure) console.error('notification poll failed:', message);
    lastFailure = message;
  }
  setInterval(() => { poll().catch(reportPollFailure); }, POLL_MS);

  load();
  if (!POPOVER) void show();
});
