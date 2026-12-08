// The connected hosts of the Checkouts tab: one button saying how many machines
// the page is connected to and how they are doing, and the dialog that lists
// them — this machine, which runs the dashboard; the one whose screen shows the
// page, when that is another (a display, peer-link.ts); and the ssh hosts, which
// it connects, disconnects and reconnects. Every machine says its own name, so
// a page shown on one machine and run on another is never a riddle.
//
// The dialog ships WITH the page, complete: the host list is known when the page
// is rendered, so opening it is `$_sshOpen = true` and no request. Connecting or
// disconnecting changes which rows exist, so the answer to either is a whole
// new document — the same `$_reload` the period selector uses. A host's state
// changing by itself (it went away, came back) reaches an open page with the
// Checkouts tab (patchCheckouts): the button and the dialog's list again.
import { escapeHtml } from '../lib/helpers.ts';
import { attr, chip, closeCross, href } from './row-render.ts';
import { hostLoadLine, hostName, shownName } from './host-view.ts';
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

/** The ssh hosts connected, all at once: the worst of their states; null with none. */
function overall(hosts: SshHost[]): SshState | null {
  const connected = hosts.filter((entry) => entry.kind === 'ssh' && entry.connected);
  if (!connected.length) return null;
  if (connected.some((entry) => entry.state === 'connecting')) return 'connecting';
  return connected.some((entry) => entry.state === 'unreachable') ? 'unreachable' : 'ok';
}

/** What a machine is to this page, in words: the tooltip's and the dialog's. */
function roles(entry: SshHost): string[] {
  return [
    entry.kind === 'dashboard' && 'runs this dashboard',
    entry.kind === 'screen' && 'shows this dashboard',
    entry.viewer && 'your screen',
  ].filter((role): role is string => !!role);
}

/** A machine's name, and the ssh alias it is reached by when that is another word. */
const nameOf = (entry: SshHost): string => (entry.machine && entry.machine !== entry.host ? `${entry.machine} (${entry.host})` : entry.host);

/** The same, the name in the machine's colour. */
const coloredName = (entry: SshHost): string =>
  hostName(shownName(entry)) + (entry.machine && entry.machine !== entry.host ? ` (${escapeHtml(entry.host)})` : '');

/** Under a machine's row: its terminals and how busy it is, as the page's stream says it. */
const loadRow = (host: string | null): string => `<div class="ssh-load">${hostLoadLine(host)}</div>`;

/** Next to the Checkouts heading: one button, the number of connected machines (this one too) in the colour of how the ssh ones are; it opens the dialog. */
export function sshBar(hosts: SshHost[]): string {
  const connected = hosts.filter((entry) => entry.connected);
  const state = overall(hosts);
  const title = connected.map((entry) => `${nameOf(entry)}: ${[...roles(entry), entry.kind === 'ssh' && STATE_WORDS[entry.state ?? 'ok'], entry.kind !== 'screen' && entry.state === 'ok' && cloneCount(entry)].filter(Boolean).join(', ')}`).join('\n');
  return (
    `<span id="ssh-bar" data-testid="ssh-bar">`
      + `<button class="${attr(['period-select', 'ssh-open', state && `ssh-${state}`].filter(Boolean).join(' '))}" data-testid="ssh-open" data-state="${attr(state ?? 'none')}"`
        + ` title="${attr(title)}" data-on:click="$_sshOpen = true">`
        + (state === 'connecting' ? `${SPINNER} ` : '')
        + `Connected hosts · ${connected.length}`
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

/** This machine and the screen's: what they are to the page, and no button — neither is connected or left from here. */
function machineRow(entry: SshHost): string {
  return (
    `<li class="ssh-row ssh-row-machine" data-testid="ssh-row" data-kind="${attr(entry.kind)}">`
      + `<span class="ssh-name">${hostName(entry.machine)}</span>`
      + roles(entry).map((role) => chip(role, role === 'your screen' ? 'purple' : 'green')).join('')
      + (entry.kind === 'dashboard' ? chip(cloneCount(entry), 'blue') + loadRow(null) : '')
      + (entry.skillError ? `<div class="ssh-error" data-testid="ssh-skill-error" data-ghd-error title="Click to copy">The artifacts skill is not installed here: ${escapeHtml(entry.skillError)}</div>` : '')
    + `</li>`
  );
}

function hostRow(entry: SshHost, query: string, n: number): string {
  if (entry.kind !== 'ssh') return machineRow(entry);
  // One busy flag for the whole dialog: a connect walks the host's home
  // directory, which takes seconds, and a second click was a second walk.
  const action = entry.connected ? 'disconnect' : 'connect';
  const label = entry.connected ? 'Disconnect' : 'Connect';
  return (
    `<li class="ssh-row" data-testid="ssh-row" data-kind="ssh">`
      + `<span class="ssh-name">${coloredName(entry)}</span>`
      + (entry.viewer ? chip('your screen', 'purple') : '')
      + (entry.connected ? stateCell(entry, query) : '')
      + `<button class="${attr(['dlg-btn', !entry.connected && 'dlg-btn-primary'].filter(Boolean).join(' '))}" data-testid="ssh-${attr(action)}"`
        + ` data-indicator="_sshBusy${n}" data-attr:disabled="$_sshBusy"`
        + ` data-text="$_sshBusy${n} ? '${attr(entry.connected ? 'Disconnecting…' : 'Connecting…')}' : '${attr(label)}'"`
        + ` data-on:click="$_sshBusy = true; @post('${href(`/api/ssh/${action}`, { host: entry.host }, query)}').finally(() => { $_sshBusy = false })">${label}</button>`
      + (entry.connected ? loadRow(entry.host) : '')
      + (entry.error ? `<div class="ssh-error" data-ghd-error title="Click to copy">${escapeHtml(entry.error)}</div>` : '')
      + (entry.skillError ? `<div class="ssh-error" data-testid="ssh-skill-error" data-ghd-error title="Click to copy">The artifacts skill is not installed there: ${escapeHtml(entry.skillError)}</div>` : '')
    + `</li>`
  );
}

/** The dialog's hosts, patched again with the Checkouts tab as their states change. */
export function sshHostList(hosts: SshHost[], query: string): string {
  return (
    `<div id="ssh-host-list">`
      + `<ul class="dlg-clone-list">${hosts.map((entry, n) => hostRow(entry, query, n)).join('')}</ul>`
      + (hosts.some((entry) => entry.kind === 'ssh') ? '' : `<div class="dlg-empty">No hosts in ~/.ssh/config.</div>`)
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
        + `<div class="dlg-title">Connected hosts</div>`
        + `<div class="dlg-subtitle">The machine that runs this dashboard, the one you look at it on, and its ssh hosts. Clones on a connected host are listed with the local ones: on the Checkouts tab, on a PR's row and in its checkout dialog.</div>`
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
        .ssh-row-machine .ssh-name { font-weight:600; }
        .ssh-reconnect { font-size:11px;padding:1px 8px; }
        .ssh-state { font-size:11px;color:#d29922; }
        .ssh-open.ssh-ok { color:#3fb950;border-color:#238636; }
        .ssh-open.ssh-connecting { color:#d29922;border-color:#9e6a03; }
        .ssh-open.ssh-connecting .scan-spinner { border-color:#d29922;border-right-color:transparent; }
        .ssh-open.ssh-unreachable { color:#f85149;border-color:#da3633; }
        .ssh-load { width:100%; }
        .ssh-error { width:100%;font-size:10px;color:#f85149;white-space:pre-wrap; }`;
