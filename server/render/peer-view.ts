// Two dashboards that see each other: the "choose the main host" dialog, the
// note when they cannot pair, and the tray Settings section. The rule is
// peer-role.ts; this only draws what it decided.
import { escapeHtml } from '../lib/helpers.ts';
import { attr, href } from './row-render.ts';
import type { Pairing } from '../../shared/types.ts';

export interface PeerView {
  /** This machine's name. */
  me: string;
  version: string;
  state: Pairing | null;
  query: string;
}

const CSS = `<style>`
  + `.peer-modal{position:fixed;inset:0;z-index:900;background:rgba(1,4,9,.7);display:flex;align-items:center;justify-content:center}`
  + `.peer-card{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:18px 22px;max-width:520px;color:#c9d1d9;font-size:14px;line-height:1.45}`
  + `.peer-card h2{margin:0 0 8px;font-size:16px}`
  + `.peer-card .peer-choices{display:flex;flex-direction:column;gap:8px;margin-top:14px}`
  + `.peer-card button{font:inherit;padding:6px 12px;border-radius:6px;border:1px solid #30363d;background:#21262d;color:#c9d1d9;cursor:pointer;text-align:left}`
  + `.peer-card button.peer-recommended{background:#238636;border-color:#2ea043;color:#fff}`
  + `.peer-note{background:#3d2e00;border:1px solid #9e6a03;color:#e3b341;border-radius:6px;padding:6px 10px;margin:6px 0;font-size:13px}`
  + `</style>`;

const post = (path: string, params: Record<string, string>, query: string) => `@post('${href(path, params, query)}')`;

/**
 * What every page shows about the other dashboard, by id so a stream can
 * patch it: the dialog when nobody chose a main host yet, a note when the two
 * cannot pair, nothing otherwise.
 */
export function peerBox({ me, version, state, query }: PeerView): string {
  let inner = '';
  if (state?.kind === 'ask') {
    const other = escapeHtml(state.other);
    inner = `<div class="peer-modal" data-testid="peer-dialog"><div class="peer-card">`
      + `<h2>${other} also runs the dashboard</h2>`
      + `<p>Which machine is the main host? It runs gh, git and claude for both machines; the other shows its dashboard and runs nothing.</p>`
      + `<div class="peer-choices">`
        + state.choices.map((name, i) => `<button class="${i === 0 ? 'peer-recommended' : ''}" data-testid="peer-choose" data-on:click="${attr(post('/api/main-host', { main: name }, query))}">`
          + `${escapeHtml(name === me ? `${name} (this machine)` : name)}${i === 0 ? ' — recommended' : ''}</button>`).join('')
        + `<button data-testid="peer-decline" data-on:click="${attr(post('/api/main-host/decline', { other: state.other }, query))}">Not now: keep both on their own</button>`
      + `</div>`
      + (state.choices.length < 2 ? `<p style="color:#8b949e;font-size:12px">Only a machine that has the other connected over ssh can be the main host.</p>` : '')
    + `</div></div>`;
  } else if (state?.kind === 'versions') {
    inner = `<div class="peer-note" data-testid="peer-versions">${escapeHtml(state.other)} runs dashboard ${escapeHtml(state.theirs)}, this machine ${escapeHtml(state.mine)}: update the older one to pair them.</div>`;
  } else if (state?.kind === 'unreachable') {
    const rest = state.main === me ? state.other : me;
    inner = `<div class="peer-note" data-testid="peer-unreachable">${escapeHtml(state.main)} is the main host, but it has not connected ${escapeHtml(rest)} over ssh. `
      + `Connect ${escapeHtml(rest)} from ${escapeHtml(state.main)}'s ssh button, or pick another main host in the tray's Settings.</div>`;
  }
  // The version is for the eye in the dev tools; the box itself is empty when there is nothing to say.
  return `<div id="peer-box" data-version="${attr(version)}">${inner ? CSS + inner : ''}</div>`;
}

/** The tray Settings section: which machine is the main host, and what this one does. */
export function peerSetting({ me, version, state, query }: PeerView): string {
  const body = (() => {
    if (!state) return `<p class="settings-hint">No other dashboard seen. When a machine connected over ssh runs one too, the two pick a main host here.</p>`;
    if (state.kind === 'versions') return `<p>${escapeHtml(state.other)}: dashboard ${escapeHtml(state.theirs)}; this machine: ${escapeHtml(version)}. They pair once both run the same version.</p>`;
    const both = [me, state.other];
    const main = state.kind === 'paired' || state.kind === 'unreachable' ? state.main : null;
    const picks = both.map((name) => `<label class="peer-pick"><input type="radio" name="peer-main" data-testid="peer-main-${attr(name)}"${name === main ? ' checked' : ''}`
      + ` data-on:change="${attr(post('/api/main-host', { main: name }, query))}"> ${escapeHtml(name === me ? `${name} (this machine)` : name)}</label> `).join('');
    const said = state.kind === 'paired'
      ? (state.main === me ? `${state.other} shows this machine's dashboard.` : `This machine shows ${state.main}'s dashboard.`)
      : state.kind === 'declined' ? 'Not paired: you chose to keep both on their own.'
      : state.kind === 'elsewhere' ? `Not paired with each other: ${state.main} is the main host.`
      : state.kind === 'ask' ? 'Not paired yet: pick the main host.'
      : `${state.main} cannot reach the other machine over ssh.`;
    return `<p>Main host: ${picks}</p><p class="settings-hint" data-testid="peer-state">${escapeHtml(said)}`
      + ` <span class="inline-action" data-testid="peer-ask-again" data-on:click="${attr(post('/api/main-host/ask-again', {}, query))}">ask again</span></p>`;
  })();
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

/** After this many tries the user is asked whether this machine should do the work itself. */
export const OFFER_AFTER = 6;

/** What the waiting page shows, by id: the retry count, then the choice to become main. */
export function mainDown({ main, attempts, downSince, query }: MainDownView): string {
  const since = downSince ? new Date(downSince).toTimeString().slice(0, 5) : '';
  const head = `<p data-testid="main-down">Main host <b>${escapeHtml(main)}</b> unreachable${since ? ` since ${since}` : ''} — retrying (attempt ${attempts + 1})…</p>`;
  const offer = attempts < OFFER_AFTER ? '' : `<div class="peer-card" data-testid="become-main-dialog">`
    + `<p>${escapeHtml(main)} hasn't answered since ${escapeHtml(since)}. This machine can do the work itself until it is back.</p>`
    + `<label><input type="checkbox" data-bind="_forever" data-testid="become-main-forever"> and make this machine the main host from now on</label>`
    + `<div class="peer-choices">`
      + `<button class="peer-recommended" data-testid="become-main" data-on:click="${attr(`@post('${href('/api/display/become-main', {}, query)}' + '&forever=' + $_forever)`)}">Become main</button>`
      + `<button data-testid="keep-waiting" data-on:click="$_waiting = true">Keep waiting</button>`
    + `</div></div>`;
  return `<div id="main-down">${head}<div data-show="!$_waiting">${offer}</div></div>`;
}

/** The whole page a display serves in place of the main's while the main does not answer. Reloads once it does. */
export function mainDownPage(view: MainDownView & { title: string }): string {
  return '<!DOCTYPE html>\n'
    + `<html lang="en"><head><script src="/public/error-banner.ts"></script><meta charset="UTF-8"/><title>${escapeHtml(view.title)}</title>${CSS}`
    + `<style>body{background:#0d1117;color:#c9d1d9;font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:24px}</style></head>`
    + `<body data-signals="{_reload: false, _waiting: false, _forever: false}">`
      + `<div hidden data-effect="$_reload && location.reload()"></div>`
      + `<div hidden data-init="@get('${href('/api/display-live', {}, view.query)}', {retryMaxCount: Infinity})"></div>`
      + mainDown(view)
      + `<script type="module" src="/public/vendor/datastar-1.0.3.js"></script>`
    + `</body></html>`;
}
