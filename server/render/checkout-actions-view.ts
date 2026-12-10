// What a row of the Checkouts table can do to the checkout itself: change
// its branch, or delete it from disk. Both open a dialog in
// #co-host, which the server fills; both buttons sit in the row's status cell.
import { escapeHtml } from '../lib/helpers.ts';
import { attr, chip, closeCross, href, jsString } from './row-render.ts';
import { hostLoadLine, hostName } from './host-view.ts';
import { parseCloneAddr, type CheckoutBranches } from '../../shared/types.ts';

/**
 * Ask for one of the dialogs. ONE URL per kind with the row in a header, for
 * the reason pickerGet() gives: two rows clicked in a row must not answer in
 * either order. The loading state shows at once; `$_coFor` keeps a late answer
 * for another row hidden.
 */
function dialogGet(kind: 'branch' | 'delete', key: string, query: string): string {
  return `$_coFor = ${jsString(key)}; $_coReady = false; $_coOpen = true; `
    + `@get('${href('/api/checkout-dialog', { kind }, query)}', {headers: {'x-row-key': '${encodeURIComponent(key).replace(/'/g, '%27')}'}})`;
}

/** The two buttons a checkout row's status cell carries. */
export function checkoutActions(key: string, query: string): string {
  return `<span class="action-btn co-branch-btn" data-testid="co-branch-btn" data-on:click="${attr(dialogGet('branch', key, query))}">change branch</span> `
    + `<span class="action-btn co-delete-btn" data-testid="co-delete-btn" data-on:click="${attr(dialogGet('delete', key, query))}">delete checkout</span>`;
}

const LOADING = `<div class="dlg-title">Loading…</div><div style="padding:12px 0"><span class="dlg-spinner"></span></div>`;

/** The host, as the page ships it: hidden, holding only the loading state. */
export function checkoutDialogHost(): string {
  return host('', '');
}

function host(key: string, body: string): string {
  const mine = `$_coReady && $_coFor === ${jsString(key)}`;
  return (
    `<div id="co-host" data-testid="co-host" style="display:none" data-show="$_coOpen">`
      + `<div class="dlg-overlay" data-on:click="$_coOpen = false"></div>`
      + `<div class="dlg-modal" data-testid="co-modal">`
        + `<div data-show="!(${attr(mine)})">${LOADING}</div>`
        + (body && `<div style="display:none" data-show="${attr(mine)}">${closeCross('co-cancel', '$_coOpen = false', { corner: true })}${body}</div>`)
      + `</div>`
    + `</div>`
  );
}

/** `machine:/path`, the machine in its colour: the path in full, because this is what gets deleted. */
function fullPath(addr: string, name: string): string {
  return `${hostName(name)}:${escapeHtml(parseCloneAddr(addr).path)}`;
}

/** Under a dialog's title: how busy the checkout's machine is. */
function machineLoad(addr: string): string {
  return `<div class="dlg-subtitle">${hostLoadLine(parseCloneAddr(addr).host)}</div>`;
}

/**
 * The "change branch" dialog: a filter that is also where an unlisted branch is typed
 * (Enter changes to it), then every branch with its button. The one the
 * checkout is on has none.
 */
/** `fetching`: the list is the checkout's own refs, and origin is being fetched; the next patch replaces this one. */
export function branchDialog({ key, addr, name, found, query, fetching }: { key: string; addr: string; name: string; found: CheckoutBranches; query: string; fetching: boolean }): string {
  const typed = `@post('${href('/api/checkout-branch', { key }, query)}')`;
  const rows = found.branches.map((name) => {
    const shown = `!$coBranch.trim() || ${jsString(name)}.includes($coBranch.trim())`;
    const action = name === found.current ? chip('current', 'blue')
      : `<button class="dlg-btn dlg-btn-primary" data-testid="co-branch-pick" data-attr:disabled="$_coBusy" data-indicator="_coBusy"`
          + ` data-on:click="${attr(`@post('${href('/api/checkout-branch', { key, branch: name }, query)}')`)}">Change to it</button>`;
    return `<li class="dlg-clone-row" data-testid="co-branch-row" data-show="${attr(shown)}">`
      + `<span class="dlg-clone-path" title="${escapeHtml(name)}">${escapeHtml(name)}</span>${action}</li>`;
  }).join('');
  return host(key, (
    `<div class="dlg-title">Change branch in ${fullPath(addr, name)}</div>`
      + machineLoad(addr)
      + `<div class="dlg-subtitle">On ${escapeHtml(found.current ?? '(detached)')}. Changing the branch asks first whether to keep this checkout's terminals and agent log, then its artifacts.</div>`
      + `<div class="dlg-clone-input-row">`
        + `<input class="dlg-clone-input" data-testid="co-branch-input" data-bind="coBranch" placeholder="filter, or type a branch name and press Enter"`
          + ` data-effect="$_coReady && queueMicrotask(() => el.focus())"`
          + ` data-on:keydown="${attr(`evt.key === 'Enter' && $coBranch.trim() && !$_coBusy && ${typed}`)}"/>`
      + `</div>`
      + `<div class="dlg-section">Branches${fetching ? ` <span data-testid="co-fetching"><span class="dlg-spinner"></span> fetching from origin…</span>` : ''}</div>`
      + `<ul class="dlg-clone-list">${rows}</ul>`
  ));
}

/** "Are you sure?" before a checkout is deleted from disk, saying what goes with it. */
export function deleteDialog({ key, addr, name, changedFiles, query }: { key: string; addr: string; name: string; changedFiles: number; query: string }): string {
  return host(key, (
    `<div class="dlg-title" data-testid="co-delete-question">Are you sure you want to permanently delete ${fullPath(addr, name)}?</div>`
      + machineLoad(addr)
      + `<div class="dlg-subtitle">`
        + (changedFiles ? `<span style="color:#f85149">${changedFiles} uncommitted file${changedFiles !== 1 ? 's' : ''} will be lost.</span> ` : '')
        + `Unpushed commits and stashes go too. Its terminals are ended.`
      + `</div>`
      + `<div class="dlg-footer">`
        + `<button class="dlg-btn" data-testid="co-delete-cancel" data-on:click="$_coOpen = false">Cancel</button>`
        + `<button class="dlg-btn co-delete-confirm" data-testid="co-delete-confirm" data-indicator="_coBusy" data-attr:disabled="$_coBusy"`
          + ` data-text="$_coBusy ? 'Deleting…' : 'Delete permanently'"`
          + ` data-on:click="${attr(`@post('${href('/api/checkout-delete', { key }, query)}')`)}">Delete permanently</button>`
      + `</div>`
  ));
}

export const CHECKOUT_ACTIONS_CSS = `
        .co-delete-btn, .co-branch-btn { color:#f85149;border-color:#da3633; }
        .co-delete-btn:hover, .co-branch-btn:hover { color:#ff7b72;border-color:#f85149;background:#3d0a0a; }
        .dlg-btn.co-delete-confirm { background:#da3633;border-color:#da3633;color:#fff; }
        .dlg-btn.co-delete-confirm:hover { background:#f85149;border-color:#f85149;color:#fff; }`;
