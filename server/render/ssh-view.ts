// The ssh hosts of the Checkouts tab: one button saying how many machines the
// page is connected to and how they are doing, and the dialog that lists them,
// connects, disconnects and reconnects them.
//
// The dialog ships WITH the page, complete: the host list is known when the page
// is rendered, so opening it is `$_sshOpen = true` and no request. Connecting or
// disconnecting changes which rows exist, so the answer to either is a whole
// new document — the same `$_reload` the period selector uses. A host's state
// changing by itself (it went away, came back) reaches an open page with the
// Checkouts tab (patchCheckouts): the button and the dialog's list again.
import { escapeHtml } from '../lib/helpers.ts';
import { attr, chip, closeCross, href } from './row-render.ts';
import type { SshHost, SshState } from '../../shared/types.ts';

const cloneCount = (entry: SshHost): string => `${entry.clones} clone${entry.clones === 1 ? '' : 's'}`;

/**
 * Try an unreachable host again now, rather than at its next try by itself.
 * Its own busy flag: a walk takes seconds, and a second click would be a
 * second walk.
 */
function reconnectButton(entry: SshHost, query: string): string {
  const busy = `_sshRetry_${entry.host.replace(/\W/g, '_')}`;
  return (
    `<button class="dlg-btn ssh-reconnect" data-testid="ssh-reconnect" data-indicator="${busy}" data-attr:disabled="$${busy}"`
      + ` data-text="$${busy} ? 'Reconnecting…' : 'Reconnect'"`
      + ` data-on:click="@post('${href('/api/ssh/reconnect', { host: entry.host }, query)}')">Reconnect</button>`
  );
}

const SPINNER = '<span class="scan-spinner"></span>';
const STATE_WORDS: Record<SshState, string> = { ok: 'connected', connecting: 'connecting…', unreachable: 'unreachable, trying again by itself' };

/** All of the connected hosts at once: the worst of their states. */
function overall(connected: SshHost[]): SshState | null {
  if (!connected.length) return null;
  if (connected.some((entry) => entry.state === 'connecting')) return 'connecting';
  return connected.some((entry) => entry.state === 'unreachable') ? 'unreachable' : 'ok';
}

/** Next to the Checkouts heading: one button, the number of connected hosts in the colour of how they are; it opens the dialog. */
export function sshBar(hosts: SshHost[]): string {
  const connected = hosts.filter((entry) => entry.connected);
  const state = overall(connected);
  const title = connected.length
    ? connected.map((entry) => `${entry.host}: ${STATE_WORDS[entry.state ?? 'ok']}${entry.state === 'ok' ? `, ${cloneCount(entry)}` : ''}`).join('\n')
    : 'No ssh host connected';
  return (
    `<span id="ssh-bar" data-testid="ssh-bar">`
      + `<button class="${attr(['period-select', 'ssh-open', state && `ssh-${state}`].filter(Boolean).join(' '))}" data-testid="ssh-open" data-state="${attr(state ?? 'none')}"`
        + ` title="${attr(title)}" data-on:click="$_sshOpen = true">`
        + (state === 'connecting' ? `${SPINNER} ` : '')
        + `ssh · ${connected.length}`
      + `</button>`
    + `</span>`
  );
}

/** A connected host's state in its dialog row. */
function stateCell(entry: SshHost, query: string): string {
  if (entry.state === 'connecting') return `<span class="ssh-state" data-testid="ssh-state">${SPINNER} connecting…</span>`;
  if (entry.state === 'unreachable') return `<span title="Tried again by itself every 30 seconds">${chip('unreachable', 'red')}</span>${reconnectButton(entry, query)}`;
  return chip(cloneCount(entry), 'blue');
}

function hostRow(entry: SshHost, query: string, n: number): string {
  // One busy flag for the whole dialog: a connect walks the host's home
  // directory, which takes seconds, and a second click was a second walk.
  const action = entry.connected ? 'disconnect' : 'connect';
  const label = entry.connected ? 'Disconnect' : 'Connect';
  return (
    `<li class="ssh-row" data-testid="ssh-row">`
      + `<span class="ssh-name">${escapeHtml(entry.host)}</span>`
      + (entry.connected ? stateCell(entry, query) : '')
      + `<button class="${attr(['dlg-btn', !entry.connected && 'dlg-btn-primary'].filter(Boolean).join(' '))}" data-testid="ssh-${attr(action)}"`
        + ` data-indicator="_sshBusy${n}" data-attr:disabled="$_sshBusy"`
        + ` data-text="$_sshBusy${n} ? '${attr(entry.connected ? 'Disconnecting…' : 'Connecting…')}' : '${attr(label)}'"`
        + ` data-on:click="$_sshBusy = true; @post('${href(`/api/ssh/${action}`, { host: entry.host }, query)}').finally(() => { $_sshBusy = false })">${label}</button>`
      + (entry.error ? `<div class="ssh-error">${escapeHtml(entry.error)}</div>` : '')
      + (entry.skillError ? `<div class="ssh-error" data-testid="ssh-skill-error">The artifacts skill is not installed there: ${escapeHtml(entry.skillError)}</div>` : '')
    + `</li>`
  );
}

/** The dialog's hosts, patched again with the Checkouts tab as their states change. */
export function sshHostList(hosts: SshHost[], query: string): string {
  return (
    `<div id="ssh-host-list">`
      + (hosts.length ? `<ul class="dlg-clone-list">${hosts.map((entry, n) => hostRow(entry, query, n)).join('')}</ul>` : `<div class="dlg-empty">No hosts in ~/.ssh/config.</div>`)
    + `</div>`
  );
}

/**
 * The dialog. `style="display:none"` keeps it hidden until Datastar has loaded,
 * for the reason dialogHost() gives.
 *
 * The typed host goes up as the `sshHost` signal; a listed one rides the URL.
 */
export function sshDialog(hosts: SshHost[], query: string): string {
  const connect = `$sshHost.trim() && !$_sshBusy && ($_sshBusy = true, @post('${href('/api/ssh/connect', {}, query)}').finally(() => { $_sshBusy = false }))`;
  return (
    `<div id="ssh-dialog" data-testid="ssh-dialog" style="display:none" data-show="$_sshOpen">`
      + `<div class="dlg-overlay" data-testid="ssh-overlay" data-on:click="$_sshOpen = false"></div>`
      + `<div class="ssh-modal" data-testid="ssh-modal">`
        + closeCross('ssh-close', '$_sshOpen = false', { corner: true })
        + `<div class="dlg-title">SSH hosts</div>`
        + `<div class="dlg-subtitle">Clones on a connected host are listed with the local ones: on the Checkouts tab, on a PR's row and in its checkout dialog.</div>`
        + sshHostList(hosts, query)
        + `<div class="dlg-clone-input-row">`
          + `<input class="dlg-clone-input" data-testid="ssh-host-input" placeholder="user@host, or an alias from ~/.ssh/config"`
            + ` data-bind="sshHost" data-on:keydown="evt.key === 'Enter' && ${attr(connect)}"/>`
          + `<button class="dlg-btn dlg-btn-primary" data-testid="ssh-connect-typed"`
            + ` data-attr:disabled="!$sshHost.trim() || $_sshBusy" data-on:click="${attr(connect)}">Connect</button>`
        + `</div>`
      + `</div>`
    + `</div>`
  );
}

export const SSH_CSS = `
        .ssh-modal { position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:#161b22;border:1px solid #30363d;border-radius:8px;padding:20px;z-index:300;max-width:700px;width:90%;max-height:80vh;overflow-y:auto;font-size:12px;color:#c9d1d9;font-family:"JetBrains Mono",monospace; }
        .ssh-row { display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:6px 8px;border-radius:4px;margin-bottom:4px;background:#0d1117; }
        .ssh-name { flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
        .ssh-reconnect { font-size:11px;padding:1px 8px; }
        .ssh-state { font-size:11px;color:#d29922; }
        .ssh-open.ssh-ok { color:#3fb950;border-color:#238636; }
        .ssh-open.ssh-connecting { color:#d29922;border-color:#9e6a03; }
        .ssh-open.ssh-connecting .scan-spinner { border-color:#d29922;border-right-color:transparent; }
        .ssh-open.ssh-unreachable { color:#f85149;border-color:#da3633; }
        .ssh-error { width:100%;font-size:10px;color:#f85149;white-space:pre-wrap; }`;
