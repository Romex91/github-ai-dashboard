// What a page says about the main host: the line in the tray's Settings, a
// display's own page while it cannot show its main's — the main does not
// answer, or runs another version — and the page of two main hosts that met. Which machine is the main host is one line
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
 * main, for whichever machine looks. Nothing here changes it: a display
 * becomes the main host only while the main does not answer (mainDown).
 */
export function peerSetting({ me, main, displays }: PeerView): string {
  const shown = [...new Set([...displays, ...(me === main ? [] : [me])])];
  const body = me === main
    ? `<p>Main host: <b>${escapeHtml(main)}</b> ${shown.length ? ` Shown on: ${shown.map(escapeHtml).join(', ')}.` : ''}</p>`
    : `<p>Main host: <b>${escapeHtml(main)}</b>. <b>${escapeHtml(me)}</b> shows its dashboard.</p>`;
  return `<div id="peer-setting" data-testid="peer-setting">${body}</div>`;
}

/** A display whose main host does not answer, as its own page shows it. */
export interface MainDownView {
  /** The display: the machine this page is drawn by. */
  me: string;
  main: string;
  attempts: number;
  /** When it stopped answering, in ms; null while it is answering. */
  downSince: number | null;
  query: string;
}

/** After this many tries the user is asked whether this machine should become the main host. */
export const OFFER_AFTER = 6;

/** What the waiting page shows, by id: the retry count, then the choice to become main. */
export function mainDown({ me, main, attempts, downSince, query }: MainDownView): string {
  const since = downSince ? new Date(downSince).toTimeString().slice(0, 5) : '';
  const head = `<p data-testid="main-down">Main host <b>${escapeHtml(main)}</b> unreachable${since ? ` since ${since}` : ''} — retrying (attempt ${attempts + 1})…</p>`;
  const offer = attempts < OFFER_AFTER ? '' : `<div class="peer-card" data-testid="become-main-dialog">`
    + `<p>${escapeHtml(main)} hasn't answered since ${escapeHtml(since)}. Make ${escapeHtml(me)} the main host? ${escapeHtml(me)} takes every setting from the settings gist and does the work; ${escapeHtml(main)} shows ${escapeHtml(me)}'s dashboard once it is back.</p>`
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
export interface OtherVersionView { me: string; main: string; mine: string; theirs: string; query: string }

/** Whether version `a` (1.2.3) comes after `b`. */
const later = (a: string, b: string): boolean => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  const at = x.findIndex((part, i) => part !== y[i]);
  return at >= 0 && x[at]! > (y[at] ?? 0);
};

/** The older of the two is the one to update: this machine has a button for itself, the main is named. */
export function otherVersion({ me, main, mine, theirs, query }: OtherVersionView): string {
  const said = `<p>The main host <b>${escapeHtml(main)}</b> runs dashboard ${escapeHtml(theirs)}; ${escapeHtml(me)} runs ${escapeHtml(mine)}. It shows ${escapeHtml(main)}'s dashboard once both run the same version.</p>`;
  const act = later(mine, theirs)
    ? `<p data-testid="update-main">Update ${escapeHtml(main)}: it runs the older version.</p>`
    : `<div class="peer-choices"><button class="peer-recommended" data-testid="update-display" data-on:click="${attr(post('/api/display/install-update', {}, query))}">Update ${escapeHtml(me)}</button></div>`;
  return `<div id="main-down"><div class="peer-card" data-testid="other-version">${said}${act}</div></div>`;
}

export function otherVersionPage(view: OtherVersionView & { title: string }): string {
  return page(view.title, view.query, otherVersion(view));
}

/** Two main hosts met: this one and `other`. */
export interface PickMainView { me: string; other: string; query: string; title: string }

/** Every page of a paused machine, its displays' too: the user picks the main host, and the page reloads once it is picked. */
export function pickMainPage({ me, other, query, title }: PickMainView): string {
  const pick = (name: string, label: string, testid: string) => `<button data-testid="${testid}" data-on:click="${attr(post('/api/pick-main', { main: name }, query))}">${escapeHtml(label)}</button>`;
  return page(title, query, `<div class="peer-card" data-testid="pick-main">`
    + `<p><b>${escapeHtml(me)}</b> and <b>${escapeHtml(other)}</b> are both main hosts. Keep one:</p>`
    + `<div class="peer-choices">${pick(me, me, 'pick-this')}${pick(other, other, 'pick-other')}</div>`
    + `<p>Both are paused until you pick. The other one will show its dashboard.</p>`
    + `</div>`, '/api/paused-live');
}

/** A display's or a paused machine's own page. Its stream reloads it once the main's can be shown. */
function page(title: string, query: string, body: string, live = '/api/display-live'): string {
  return '<!DOCTYPE html>\n'
    + `<html lang="en"><head><script src="/public/error-banner.ts"></script><meta charset="UTF-8"/><title>${escapeHtml(title)}</title>${CSS}`
    + `<style>body{background:#0d1117;color:#c9d1d9;font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:24px}</style></head>`
    + `<body data-signals="{_reload: false, _waiting: false}">`
      + `<div hidden data-effect="$_reload && location.reload()"></div>`
      + `<div hidden data-init="@get('${href(live, {}, query)}', {retryMaxCount: Infinity})"></div>`
      + body
      + `<script type="module" src="/public/vendor/datastar-1.0.3.js"></script>`
    + `</body></html>`;
}
