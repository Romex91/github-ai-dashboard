// What a row of the Checkouts table can do to the checkout itself: change
// its branch, or delete it from disk. Both open a dialog in
// #co-host, which the server fills; both buttons sit in the row's status cell.
import { escapeHtml } from '../lib/helpers.ts';
import { attr, CARET_AT_END, chip, closeCross, href, jsString, rowSlot } from './row-render.ts';
import { hostLoadLine, hostName } from './host-view.ts';
import { parseCloneAddr, type CheckoutBranches, type CheckoutLoss } from '../../shared/types.ts';

/** A worktree is deleted for its branch: the checkout `key` changes to `branch` right after. */
export interface ThenChange { key: string; branch: string }

/**
 * Ask for one of the dialogs. ONE URL per kind with the row in a header, for
 * the reason pickerGet() gives: two rows clicked in a row must not answer in
 * either order. The loading state shows at once; `$_coFor` keeps a late answer
 * for another row hidden.
 */
function dialogGet(kind: 'branch' | 'delete', key: string, query: string, then?: ThenChange): string {
  return `$_coFor = ${jsString(key)}; $_coReady = false; $_coOpen = true; `
    + `@get('${href('/api/checkout-dialog', { kind, ...(then && { then: then.key, branch: then.branch }) }, query)}', {headers: {'x-row-key': '${encodeURIComponent(key).replace(/'/g, '%27')}'}})`;
}

/** The two buttons a checkout row's status cell carries. */
export function checkoutActions(key: string, linked: boolean, query: string): string {
  return `<span class="action-btn co-branch-btn" data-testid="co-branch-btn" data-on:click="${attr(dialogGet('branch', key, query))}">change branch</span> `
    + `<span class="action-btn co-delete-btn" data-testid="co-delete-btn" data-on:click="${attr(dialogGet('delete', key, query))}">${linked ? 'delete worktree' : 'delete checkout'}</span>`;
}

const LOADING = `<div class="dlg-title">Loading…</div><div style="padding:12px 0"><span class="dlg-spinner"></span></div>`;

/** The host, as the page ships it: hidden, holding only the loading state. Next to it, what takes the page to a checkout just made (openCheckout in server.ts): the whole tab, from a report's frame too. */
export function checkoutDialogHost(): string {
  return host('', '') + `<div hidden data-effect="$_goTo && open($_goTo, '_top')"></div>`;
}

function host(key: string, body: string): string {
  const mine = `$_coReady && $_coFor === ${jsString(key)}`;
  return (
    `<div id="co-host" data-testid="co-host" style="display:none" data-show="$_coOpen">`
      + `<div class="dlg-overlay" data-on:click="$_coOpen = false"></div>`
      + `<div class="dlg-modal" data-testid="co-modal">`
        + `<div data-show="!(${attr(mine)})">${closeCross('co-cancel-loading', '$_coOpen = false', { corner: true })}${LOADING}</div>`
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

/** What the list's "new branch" row does: Enter and its button are one. */
const ASK_NEW_WORKTREE = '$_coTreeNew = true, $_coTree = $coBranch.trim()';

/** Where the worktree of the branch `$_coTree` goes: a free folder is suggested, and the user may type another. */
function worktreePath(key: string, query: string): string {
  const create = `@post('${href('/api/branch-worktree', { key }, query)}&branch=' + encodeURIComponent($_coTree) + ($_coTreeNew ? '&fresh=1' : ''))`;
  return `<div data-testid="co-worktree-area" style="display:none" data-show="$_coTree">`
    + `<div class="dlg-section">New worktree for <span data-text="$_coTree"></span>, in the folder</div>`
    + `<div class="dlg-clone-input-row">`
      + `<input class="dlg-clone-input" data-testid="co-worktree-path" data-bind="coPath" data-effect="$_coTree && ${CARET_AT_END}"`
        + ` data-on:keydown="${attr(`evt.key === 'Enter' && $coPath.trim() && !$_coBusy && ${create}`)}"/>`
      + `<button class="dlg-btn dlg-btn-primary" data-testid="co-worktree-create" data-indicator="_coBusy" data-attr:disabled="!$coPath.trim() || $_coBusy"`
        + ` data-text="$_coBusy ? 'Creating…' : 'Create worktree'" data-on:click="${attr(create)}">Create worktree</button>`
    + `</div></div>`;
}

/**
 * The dialog's branches, each with its button. `fetching`: these are the
 * checkout's own refs, and origin is being fetched; the next patch replaces
 * this list alone. The row is in its id, so a late one lands in no other dialog.
 */
export function branchList({ key, found, query, fetching }: { key: string; found: CheckoutBranches; query: string; fetching: boolean }): string {
  const rows = found.branches.map(({ name, at, taken, deleteKey }) => {
    const shown = `!$coBranch.trim() || ${jsString(name)}.includes($coBranch.trim())`;
    const action = name === found.current ? chip('current', 'blue')
      // Another worktree is on it: deleting that one is what frees it.
      : taken ? (deleteKey === null ? '' : `<button class="dlg-btn co-delete-confirm" data-testid="co-branch-delete-worktree" data-attr:disabled="$_coBusy"`
          + ` data-on:click="${attr(dialogGet('delete', deleteKey, query, { key, branch: name }))}">Delete that worktree, checkout branch</button>`)
      : `<button class="dlg-btn" data-testid="co-branch-worktree" data-attr:disabled="$_coBusy"`
          + ` data-on:click="${attr(`$_coTreeNew = false; $_coTree = ${jsString(name)}`)}">Create worktree…</button>`
        + `<button class="dlg-btn dlg-btn-primary" data-testid="co-branch-pick" data-attr:disabled="$_coBusy" data-indicator="_coBusy"`
          + ` data-on:click="${attr(`@post('${href('/api/checkout-branch', { key, branch: name }, query)}')`)}">Checkout branch</button>`;
    return `<li class="dlg-clone-row co-branch-row" data-testid="co-branch-row" data-show="${attr(shown)}">`
      + `<span class="dlg-clone-path" title="${escapeHtml(name)}">${escapeHtml(name)}</span>`
      + action
      + at.map(({ addr, shown }) => `<div class="co-elsewhere" data-testid="co-branch-elsewhere">${chip(`already checked out in ${escapeHtml(shown)}`, 'yellow')}`
        + ` <a class="inline-action" data-testid="co-branch-terminals" href="${href('/terminals', { clonePath: addr }, query)}">terminals</a></div>`).join('')
      + `</li>`;
  }).join('');
  return (
    `<div id="co-branches-${rowSlot(key)}" data-computed:_co-is-new="${attr(`$coBranch.trim() && !${JSON.stringify(found.branches.map(({ name }) => name)).replace(/</g, '\\u003c')}.includes($coBranch.trim())`)}">`
      + `<div class="dlg-section">Branches${fetching ? ` <span data-testid="co-fetching"><span class="dlg-spinner"></span> fetching from origin…</span>` : ''}</div>`
      + `<ul class="dlg-clone-list">${rows}`
        + `<li class="dlg-clone-row" data-testid="co-new-row" style="display:none" data-show="$_coIsNew">`
          + `<span class="dlg-clone-path">new branch <b data-text="$coBranch.trim()"></b>, from GitHub's latest main or master</span>`
          + `<button class="dlg-btn dlg-btn-primary" data-testid="co-new-worktree" data-attr:disabled="$_coBusy"`
            + ` data-on:click="${attr(ASK_NEW_WORKTREE)}">Create worktree…</button></li>`
      + `</ul>`
    + `</div>`
  );
}

/**
 * The "change branch" dialog: a filter that is also where an unlisted branch is typed
 * (Enter changes to it), then every branch with its button. The one the
 * checkout is on has none.
 */
export function branchDialog({ key, addr, name, found, query, fetching }: { key: string; addr: string; name: string; found: CheckoutBranches; query: string; fetching: boolean }): string {
  const typed = `@post('${href('/api/checkout-branch', { key }, query)}')`;
  return host(key, (
    `<div class="dlg-title">Change branch in ${fullPath(addr, name)}</div>`
      + machineLoad(addr)
      + `<div class="dlg-subtitle">On ${escapeHtml(found.current ?? '(detached)')}. Changing the branch asks first which of this checkout's terminals, agent log and artifacts to delete.</div>`
      + `<div class="dlg-clone-input-row">`
        + `<input class="dlg-clone-input" data-testid="co-branch-input" data-bind="coBranch" placeholder="filter, or type a branch name, also a new one"`
          + ` data-effect="$_coReady && queueMicrotask(() => el.focus())"`
          + ` data-on:keydown="${attr(`evt.key === 'Enter' && $coBranch.trim() && !$_coBusy && ($_coIsNew ? (${ASK_NEW_WORKTREE}) : ${typed})`)}"/>`
      + `</div>`
      + worktreePath(key, query)
      + branchList({ key, found, query, fetching })
  ));
}

/** "Are you sure?" before a checkout is deleted from disk, saying what goes with it. */
export function deleteDialog({ key, addr, name, loss: { changedFiles, linked, dependents, inside }, query, then }: { key: string; addr: string; name: string; loss: CheckoutLoss; query: string; then?: ThenChange }): string {
  const label = then ? `Delete it, checkout ${then.branch}` : 'Delete permanently';
  const commits = !linked ? 'Unpushed commits and stashes go too.'
    : linked.branch ? `The branch ${escapeHtml(linked.branch)}, its commits and the stashes stay in ${escapeHtml(linked.mainAt)}.`
      : `It is on no branch: commits made there and on no other branch go too. Branches and stashes stay in ${escapeHtml(linked.mainAt)}.`;
  return host(key, (
    `<div class="dlg-title" data-testid="co-delete-question">Are you sure you want to permanently delete ${linked ? 'the worktree ' : ''}${fullPath(addr, name)}?</div>`
      + machineLoad(addr)
      + `<div class="dlg-subtitle">`
        + (changedFiles ? `<span style="color:#f85149">${changedFiles} uncommitted file${changedFiles !== 1 ? 's' : ''} will be lost.</span> ` : '')
        + `${commits} Its terminals are ended and its artifacts, reports, agent log and TODO list are deleted.`
      + `</div>`
      + (inside.length ? `<div class="dlg-subtitle" data-testid="co-delete-inside">`
        + `<span style="color:#f85149">${inside.length === 1 ? 'This worktree is in its folder and is' : `These ${inside.length} worktrees are in its folder and are`} deleted too:</span>`
        + `<ul>${inside.map((tree) => `<li>${escapeHtml(tree.shown)}${tree.changedFiles ? ` <span style="color:#f85149">${tree.changedFiles} uncommitted file${tree.changedFiles !== 1 ? 's' : ''} will be lost.</span>` : ''}</li>`).join('')}</ul>`
        + `${inside.length === 1 ? 'Its' : 'Their'} terminals are ended and ${inside.length === 1 ? 'its' : 'their'} artifacts, reports, agent log and TODO list are deleted.</div>` : '')
      + (dependents.length ? `<div class="dlg-subtitle" data-testid="co-delete-dependents">`
        + `<span style="color:#f85149">${dependents.length === 1 ? 'This worktree keeps its commits here and stops' : `These ${dependents.length} worktrees keep their commits here and stop`} working:</span>`
        + `<ul>${dependents.map((shown) => `<li>${escapeHtml(shown)}</li>`).join('')}</ul>`
        + `Their terminals are ended and their artifacts, reports, agent log and TODO list are deleted. Their files stay on disk.</div>` : '')
      + `<div class="dlg-footer">`
        + `<button class="dlg-btn" data-testid="co-delete-cancel" data-on:click="$_coOpen = false">Cancel</button>`
        + `<button class="dlg-btn co-delete-confirm" data-testid="co-delete-confirm" data-indicator="_coBusy" data-attr:disabled="$_coBusy"`
          + ` data-text="${attr(`$_coBusy ? 'Deleting…' : ${jsString(label)}`)}"`
          + ` data-on:click="${attr(`@post('${href('/api/checkout-delete', { key, ...(then && { then: then.key, branch: then.branch }) }, query)}')`)}">${escapeHtml(label)}</button>`
      + `</div>`
  ));
}

export const CHECKOUT_ACTIONS_CSS = `
        .co-branch-row { flex-wrap:wrap; }
        .co-elsewhere { width:100%; }
        .co-delete-btn, .co-branch-btn { color:#f85149;border-color:#da3633; }
        .co-delete-btn:hover, .co-branch-btn:hover { color:#ff7b72;border-color:#f85149;background:#3d0a0a; }
        .dlg-btn.co-delete-confirm { background:#da3633;border-color:#da3633;color:#fff; }
        .dlg-btn.co-delete-confirm:hover { background:#f85149;border-color:#f85149;color:#fff; }`;
