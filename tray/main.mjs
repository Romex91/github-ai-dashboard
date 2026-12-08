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
// Linux's tray (StatusNotifierItem, GNOME's AppIndicator extension) reports a
// left click but not where the icon is: the window opens at the pointer, which
// is on the icon at that moment.
const LINUX = process.platform === 'linux';

if (!app.requestSingleInstanceLock()) app.exit(0);
// Windows shows no notification from an app without one of these.
if (process.platform === 'win32') app.setAppUserModelId(process.execPath);

/** Digits 3 pixels wide and 5 high, a row per string, for the count inside the ring. */
const GLYPHS = {
  0: ['###', '#.#', '#.#', '#.#', '###'], 1: ['.#.', '##.', '.#.', '.#.', '###'], 2: ['###', '..#', '###', '#..', '###'],
  3: ['###', '..#', '.##', '..#', '###'], 4: ['#.#', '#.#', '###', '..#', '..#'], 5: ['###', '#..', '###', '..#', '###'],
  6: ['###', '#..', '###', '#.#', '###'], 7: ['###', '..#', '.#.', '.#.', '.#.'], 8: ['###', '#.#', '###', '#.#', '###'],
  9: ['###', '#.#', '###', '..#', '###'], '+': ['...', '.#.', '###', '.#.', '...'],
};

/** Whether the pixel at (x, y) of a `px`-wide icon is part of `text`, centred: one character large, two smaller. */
function inText(text, x, y, px) {
  const scale = text.length === 1 ? 3 : 2;
  const width = (text.length * 4 - 1) * scale;
  const left = Math.floor((px - width) / 2);
  const top = Math.floor((px - 5 * scale) / 2);
  const col = Math.floor((x - left) / scale);
  const row = Math.floor((y - top) / scale);
  if (x < left || y < top || row > 4 || col >= text.length * 4 || col % 4 === 3) return false;
  return GLYPHS[text[Math.floor(col / 4)]][row][col % 4] === '#';
}

/**
 * The icon, drawn here because the repo ignores *.png: a ring; while
 * notifications came that the window was hidden for, a disc with their number
 * cut out of it (9+ past nine), which reads at menu-bar size where digits in
 * the ring's hole touched the ring. A
 * template image on macOS, so the menu bar colours it — there the number is
 * the title next to it instead, which only macOS draws; green elsewhere, which
 * reads on a dark panel and a light one.
 */
function icon(unseen) {
  const text = MAC || !unseen ? '' : unseen > 9 ? '9+' : String(unseen);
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
          if (text ? d <= 13.5 : (d >= 9.5 && d <= 13.5) || (MAC && unseen && d <= 5.5)) hits++;
        }
      }
      if (text && inText(text, x, y, px)) hits = 0;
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
  /** Notifications that came while the window was hidden: the number on the icon. */
  let unseen = 0;

  const win = new BrowserWindow({
    // Sized by fit() before it is first shown. The share is of the PAGE, which is what the A/B viewport measures.
    useContentSize: true,
    show: false,
    frame: false,
    resizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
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
  // So does a checkout's terminals page: the window hides the moment it loses
  // focus, so a terminal in it could not be typed into. Every such link, however
  // it was drawn (the tray page, a row patched later, a dialog), lands here.
  win.webContents.setWindowOpenHandler(({ url }) => { openInBrowser(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event, url) => {
    if (isDashboard(url) && new URL(url).pathname !== '/terminals') return;
    event.preventDefault();
    openInBrowser(url);
  });
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });
  win.on('blur', () => { hiddenAt = Date.now(); win.hide(); });

  const tray = new Tray(icon(0));
  /** The count on the icon, or beside it in the macOS menu bar. */
  function showUnseen() {
    tray.setImage(icon(unseen));
    if (MAC) tray.setTitle(unseen ? String(unseen) : '');
  }
  tray.setToolTip('GitHub AI Dashboard');

  /** Under the icon when the bar is at the top (macOS), above it when at the bottom (Windows), and always on screen. */
  /** Where the icon is: its bounds, or on Linux, which does not say, the pointer at the last click on it. */
  let clickedAt = null;
  const iconBounds = () => (LINUX ? { ...(clickedAt ?? screen.getCursorScreenPoint()), width: 0, height: 0 } : tray.getBounds());
  function placeByTray() {
    const at = iconBounds();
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
    const { workArea } = screen.getDisplayMatching(iconBounds());
    win.setContentSize(Math.round(workArea.width * share.width / 100), Math.round(workArea.height * share.height / 100));
    placeByTray();
  }
  /** A server that is down keeps the window at the size it had: it opens anyway, on the "cannot reach" page. */
  const fitOrReport = () => fit().catch((err) => console.error('sizing the tray window failed:', err.cause?.message ?? err.message));

  // A size field in the Settings tab was saved: resize now, not at the next opening.
  win.webContents.session.webRequest.onCompleted({ urls: ['*://*/api/tray-window*'] }, ({ method, url, statusCode }) => {
    if (method === 'POST' && statusCode === 200 && isDashboard(url)) void fitOrReport();
  });

  /** At once, at the size it last had: the share of the screen is asked for after (fit), and a change resizes it in place. */
  function show() {
    if (loadFailed || Date.now() - loadedAt > STALE_MS) load();
    placeByTray();
    win.show();
    win.focus();
    unseen = 0;
    showUnseen();
    void fitOrReport();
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
    if (!win.isVisible()) { unseen += 1; showUnseen(); }
  }

  const menu = Menu.buildFromTemplate([
    { label: 'Show window', click: show },
    { label: 'Open dashboard in browser', click: () => openInBrowser(SERVER) },
    { type: 'separator' },
    { label: 'Send a test notification', click: () => notify({ title: 'GitHub AI Dashboard', body: 'Notifications work.', url: SERVER }) },
    { label: 'Open dev console', click: () => win.webContents.openDevTools({ mode: 'detach' }) },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]);
  if (LINUX) {
    // Ubuntu 22.04's tray (appindicator extension 42) opens an app's menu on a single left click and
    // never tells the app; its double click, which should, does not (Launchpad bug 1990882). So the
    // left click opens this menu, "Show window" first, as Slack's and Discord's do there. A tray that
    // sends Activate (KDE, a newer extension) comes to 'click', and opens the window at the pointer.
    tray.setContextMenu(menu);
    tray.on('click', () => { clickedAt = screen.getCursorScreenPoint(); toggle(); });
  } else {
    tray.on('click', toggle);
    tray.on('right-click', () => tray.popUpContextMenu(menu));
  }
  app.on('second-instance', () => { void show(); });
  // The window is only ever hidden, so this fires on quit alone; the default would quit on Windows and Linux anyway.
  app.on('window-all-closed', () => app.quit());
  // Every quit — the menu, a logout, a signal — lets the window close instead of hiding it.
  app.on('before-quit', () => { quitting = true; });

  // What happened while the app runs pops up, once each: the server lists the
  // unread notifications that happened after `started`, and one already shown is skipped.
  const started = Date.now();
  const shown = new Set();
  let lastFailure = '';
  async function poll() {
    const res = await fetch(`${SERVER}/api/notifications?since=${started}`);
    if (!res.ok) throw new Error(`${SERVER}/api/notifications answered ${res.status} — is the server older than the tray app?`);
    const { notifications } = await res.json();
    lastFailure = '';
    // The server is back: replace the "cannot reach" page.
    if (loadFailed) load();
    for (const notification of notifications) {
      if (shown.has(notification.key)) continue;
      shown.add(notification.key);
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
});
