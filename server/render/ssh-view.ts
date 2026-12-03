// The ssh hosts of the Checkouts tab: a line saying which machines the page is
// connected to, and the dialog that connects and disconnects them.
//
// The dialog ships WITH the page, complete: the host list is known when the page
// is rendered, so opening it is `$_sshOpen = true` and no request. Connecting or
// disconnecting changes which rows exist, so the answer to either is a whole
// new document — the same `$_reload` the period selector uses.
import { escapeHtml } from '../lib/helpers.ts';
import { attr, chip, closeCross, href } from './row-render.ts';
import type { SshHost } from '../../shared/types.ts';

const cloneCount = (entry: SshHost): string => `${entry.clones} clone${entry.clones === 1 ? '' : 's'}`;

/**
 * Try an unreachable host again now. Its own busy flag: a walk takes seconds,
 * and a second click would be a second walk. Shared by the line and the dialog.
 */
function reconnectButton(entry: SshHost, query: string): string {
  const busy = `_sshRetry_${entry.host.replace(/\W/g, '_')}`;
  return (
    `<button class="dlg-btn ssh-reconnect" data-testid="ssh-reconnect" data-indicator="${busy}" data-attr:disabled="$${busy}"`
      + ` data-text="$${busy} ? 'Reconnecting…' : 'Reconnect'"`
      + ` data-on:click="@post('${href('/api/ssh/reconnect', { host: entry.host }, query)}')">Reconnect</button>`
  );
}

/** The line next to the Checkouts heading: the button, then one chip per connected host. */
export function sshBar(hosts: SshHost[], query: string): string {
  const chips = hosts.filter((entry) => entry.connected).map((entry) => entry.error
    ? `<span title="${escapeHtml(entry.error)}">${chip(`${escapeHtml(entry.host)} · unreachable`, 'red')}</span> ${reconnectButton(entry, query)}`
    : chip(`${escapeHtml(entry.host)} · ${cloneCount(entry)}`, 'blue')).join(' ');
  return (
    `<span id="ssh-bar" data-testid="ssh-bar">`
      + `<button class="period-select" data-testid="ssh-open" data-on:click="$_sshOpen = true">ssh hosts…</button>`
      + (chips ? ` ${chips}` : '')
    + `</span>`
  );
}

function hostRow(entry: SshHost, query: string, n: number): string {
  // One busy flag for the whole dialog: a connect walks the host's home
  // directory, which takes seconds, and a second click was a second walk.
  const action = entry.connected ? 'disconnect' : 'connect';
  const label = entry.connected ? 'Disconnect' : 'Connect';
  return (
    `<li class="ssh-row" data-testid="ssh-row">`
      + `<span class="ssh-name">${escapeHtml(entry.host)}</span>`
      + (entry.connected ? (entry.error ? chip('unreachable', 'red') + reconnectButton(entry, query) : chip(cloneCount(entry), 'blue')) : '')
      + `<button class="${attr(['dlg-btn', !entry.connected && 'dlg-btn-primary'].filter(Boolean).join(' '))}" data-testid="ssh-${attr(action)}"`
        + ` data-indicator="_sshBusy${n}" data-attr:disabled="$_sshBusy"`
        + ` data-text="$_sshBusy${n} ? '${attr(entry.connected ? 'Disconnecting…' : 'Connecting…')}' : '${attr(label)}'"`
        + ` data-on:click="$_sshBusy = true; @post('${href(`/api/ssh/${action}`, { host: entry.host }, query)}').finally(() => { $_sshBusy = false })">${label}</button>`
      + (entry.error ? `<div class="ssh-error">${escapeHtml(entry.error)}</div>` : '')
      + (entry.skillError ? `<div class="ssh-error" data-testid="ssh-skill-error">The artifacts skill is not installed there: ${escapeHtml(entry.skillError)}</div>` : '')
    + `</li>`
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
        + (hosts.length ? `<ul class="dlg-clone-list">${hosts.map((entry, n) => hostRow(entry, query, n)).join('')}</ul>` : `<div class="dlg-empty">No hosts in ~/.ssh/config.</div>`)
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
        .ssh-error { width:100%;font-size:10px;color:#f85149;white-space:pre-wrap; }`;
