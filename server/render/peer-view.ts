// What a page says about the main host: the line in the tray's Settings, and
// a display's own page while it cannot show its main's — the main does not
// answer, or runs another version. Which machine is the main host is one line
// of the settings gist (settings-sync.ts); this only draws it.
import { escapeHtml } from '../lib/helpers.ts';
import { attr, href } from './row-render.ts';

export interface PeerView {
  /** The machine whose screen the page is drawn for. */
  me: string;
  /** The main host: the machine that drew the page. */
  main: string;
  /** The other dashboards that show the main's, as far as the main sees them. */
  displays: string[];
  query: string;
}

const CSS = `<style>`
  + `.peer-card{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:18px 22px;max-width:520px;color:#c9d1d9;font-size:14px;line-height:1.45}`
  + `.peer-card .peer-choices{display:flex;flex-direction:column;gap:8px;margin-top:14px}`
  + `.peer-card button{font:inherit;padding:6px 12px;border-radius:6px;border:1px solid #30363d;background:#21262d;color:#c9d1d9;cursor:pointer;text-align:left}`
  + `.peer-card button.peer-recommended{background:#238636;border-color:#2ea043;color:#fff}`
  + `</style>`;

const post = (path: string, params: Record<string, string>, query: string) => `@post('${href(path, params, query)}')`;

/**
 * The tray Settings section: which machine is the main host. Drawn by the
 * main, for whichever machine looks: on a display, a button makes that
 * machine the main host (it takes the settings from the gist, and this one
 * becomes its display).
 */
export function peerSetting({ me, main, displays, query }: PeerView): string {
  const shown = [...new Set([...displays, ...(me === main ? [] : [me])])];
  const body = me === main
    ? `<p>Main host: <b>${escapeHtml(main)}</b> (this machine).${shown.length ? ` Shown on: ${shown.map(escapeHtml).join(', ')}.` : ''}</p>`
    : `<p>Main host: <b>${escapeHtml(main)}</b>. This machine shows its dashboard.</p>`
      + `<p><span class="inline-action" data-testid="become-main-setting" data-on:click="${attr(post('/api/display/become-main', {}, query))}">make ${escapeHtml(me)} the main host</span></p>`;
  return `<div id="peer-setting" data-testid="peer-setting">${body}</div>`;
}

/** A display whose main host does not answer, as its own page shows it. */
export interface MainDownView {
  main: string;
  attempts: number;
  /** When it stopped answering, in ms; null while it is answering. */
  downSince: number | null;
  query: string;
}

/** After this many tries the user is asked whether this machine should become the main host. */
export const OFFER_AFTER = 6;

/** What the waiting page shows, by id: the retry count, then the choice to become main. */
export function mainDown({ main, attempts, downSince, query }: MainDownView): string {
  const since = downSince ? new Date(downSince).toTimeString().slice(0, 5) : '';
  const head = `<p data-testid="main-down">Main host <b>${escapeHtml(main)}</b> unreachable${since ? ` since ${since}` : ''} — retrying (attempt ${attempts + 1})…</p>`;
  const offer = attempts < OFFER_AFTER ? '' : `<div class="peer-card" data-testid="become-main-dialog">`
    + `<p>${escapeHtml(main)} hasn't answered since ${escapeHtml(since)}. Become the main host? This machine takes every setting from the settings gist and does the work; ${escapeHtml(main)} shows this machine's dashboard once it is back.</p>`
    + `<div class="peer-choices">`
      + `<button class="peer-recommended" data-testid="become-main" data-on:click="${attr(post('/api/display/become-main', {}, query))}">Become the main host</button>`
      + `<button data-testid="keep-waiting" data-on:click="$_waiting = true">Keep waiting</button>`
    + `</div></div>`;
  return `<div id="main-down">${head}<div data-show="!$_waiting">${offer}</div></div>`;
}

/** The whole page a display serves in place of the main's while the main does not answer. Reloads once it does. */
export function mainDownPage(view: MainDownView & { title: string }): string {
  return page(view.title, view.query, mainDown(view));
}

/** A display on another version than its main's: it shows nothing of the main's until it is updated. */
export interface OtherVersionView { main: string; mine: string; theirs: string; query: string }

export function otherVersion({ main, mine, theirs, query }: OtherVersionView): string {
  return `<div id="main-down"><div class="peer-card" data-testid="other-version">`
    + `<p>The main host <b>${escapeHtml(main)}</b> runs dashboard ${escapeHtml(theirs)}; this machine runs ${escapeHtml(mine)}. It shows ${escapeHtml(main)}'s dashboard once both run the same version.</p>`
    + `<div class="peer-choices"><button class="peer-recommended" data-testid="update-display" data-on:click="${attr(post('/api/display/install-update', {}, query))}">Update this machine</button></div>`
    + `</div></div>`;
}

export function otherVersionPage(view: OtherVersionView & { title: string }): string {
  return page(view.title, view.query, otherVersion(view));
}

/** A display's own page: what it says while it cannot show the main's. The stream reloads it once it can. */
function page(title: string, query: string, body: string): string {
  return '<!DOCTYPE html>\n'
    + `<html lang="en"><head><script src="/public/error-banner.ts"></script><meta charset="UTF-8"/><title>${escapeHtml(title)}</title>${CSS}`
    + `<style>body{background:#0d1117;color:#c9d1d9;font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:24px}</style></head>`
    + `<body data-signals="{_reload: false, _waiting: false}">`
      + `<div hidden data-effect="$_reload && location.reload()"></div>`
      + `<div hidden data-init="@get('${href('/api/display-live', {}, query)}', {retryMaxCount: Infinity})"></div>`
      + body
      + `<script type="module" src="/public/vendor/datastar-1.0.3.js"></script>`
    + `</body></html>`;
}
