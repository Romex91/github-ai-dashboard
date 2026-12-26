// The "checkout" dialog, rendered on the server.
//
// The class names are NOT free to change: ab-tests/repo-picker.abtest.ts waits
// on `.dlg-modal .dlg-clone-row`, `#dlg-new-clone-btn`, `#dlg-clone-path` and
// `[data-action="cancel"]`. They are kept byte-identical to the old markup so
// the suite still describes this dialog.
import { escapeHtml } from '../lib/helpers.ts';
import { attr, CARET_AT_END, chip, cloneChips, closeCross, href, inlineActions, jsString, rowSlot } from './row-render.ts';
import { hostClass, hostLoadLine, hostName } from './host-view.ts';
import { parseCheckoutId, parseCloneAddr, type ScannedClone } from '../../shared/types.ts';

/** A clone's `machine:path`, the machine in its colour. */
function shownPath(shown: string): string {
  const { name, path } = parseCheckoutId(shown);
  return `<span class="${hostClass(name)}">${escapeHtml(name)}</span>:${escapeHtml(path)}`;
}

function cloneRow(clone: ScannedClone, branch: string, key: string, query: string, vscode: boolean, worktreeAt: string | undefined): string {
  // Its own, not its place in the list: a redraw that moves the row keeps its press in flight and the focus.
  const n = rowSlot(clone.path);
  // The dialog spells the dirty chip out; the row version is terser.
  const chips = cloneChips(clone, (count) => `dirty: ${count} file${count !== 1 ? 's' : ''}`);

  let actions: string;
  let worktree = '';
  if (clone.divergeStatus === 'diverged') {
    actions = `<span style="color:#f85149;font-size:10px">Local and remote branches are diverged — resolve manually</span> ${inlineActions({ query, vscode }, clone.path)}`;
  } else if (clone.dirty && (clone.divergeStatus === 'behind' || !clone.onPRBranch)) {
    // Nothing to press here: where the commit or the stash happens is.
    actions = `<span style="color:#f85149;font-size:10px">dirty — commit or stash first</span> ${inlineActions({ query, vscode }, clone.path)}`;
  } else if (clone.divergeStatus === 'behind' || !clone.onPRBranch) {
    const label = !clone.onPRBranch ? 'Checkout branch' : 'Pull latest';
    const action = !clone.onPRBranch ? 'checkout' : 'pull';
    // While the request is in flight the button is disabled and says so: a
    // checkout takes seconds, and a second click was a second checkout.
    const busy = `$_sync${n}`;
    actions = (
      `<button class="dlg-btn dlg-btn-primary" data-testid="dlg-sync" data-sync="${attr(action)}"`
        + ` data-indicator="_sync${n}" data-attr:disabled="${attr(busy)}"`
        + ` data-text="${attr(busy)} ? '${attr(action === 'checkout' ? 'Checking out…' : 'Pulling…')}' : '${attr(label)}'"`
        + ` data-clone="${escapeHtml(clone.path)}" data-branch="${escapeHtml(branch)}"`
        + ` data-on:click="@post('${href('/api/repo-sync', { key, action, clone: clone.path, branch }, query)}')">${label}</button>`
    );
  } else {
    actions = chip('ready', 'green');
  }

  // The clone keeps its branch and its files: the PR's branch goes in a folder of its own.
  if (worktreeAt) {
    const asked = `$_treeFrom === ${jsString(clone.path)}`;
    const create = `@post('${href('/api/worktree-create', { key, from: clone.path }, query)}')`;
    actions += ` <button class="dlg-btn" data-testid="dlg-worktree" data-show="${attr(`!(${asked})`)}"`
      + ` data-on:click="${attr(`$clonePath = ${jsString(worktreeAt)}; $_newClone = false; $_treeFrom = ${jsString(clone.path)}`)}">Create worktree…</button>`;
    // Its folder: a free one is suggested, and the user may type another.
    worktree = `<div class="dlg-clone-input-row" data-testid="dlg-worktree-area" style="display:none;width:100%" data-show="${attr(asked)}">`
      + `<input class="dlg-clone-input" data-testid="dlg-worktree-path" data-bind="clonePath" data-effect="${attr(`${asked} && ${CARET_AT_END}`)}"`
        + ` data-on:keydown="${attr(`evt.key === 'Enter' && $clonePath.trim() && !$_worktree${n} && ${create}`)}"/>`
      + `<button class="dlg-btn dlg-btn-primary" data-testid="dlg-worktree-create" data-indicator="_worktree${n}" data-attr:disabled="!$clonePath.trim() || $_worktree${n}"`
        + ` data-text="$_worktree${n} ? 'Creating…' : 'Create worktree'" data-on:click="${attr(create)}">Create worktree</button></div>`;
  }

  return (
    `<li class="dlg-clone-row" id="dlg-clone-row-${n}" style="flex-wrap:wrap" data-testid="dlg-clone-row">`
        + `<span class="dlg-clone-path" title="${escapeHtml(clone.path)}">${shownPath(clone.shown)}</span>`
        + `<span class="dlg-clone-branch">(${escapeHtml(clone.currentBranch ?? '')})</span>`
        + (clone.onPRBranch ? chip('on branch', 'blue') : '')
        + chips
        + `<div class="dlg-actions" style="width:100%;margin-top:4px">${actions}</div>`
        + worktree
      + `</li>`
      + (clone.dirty ? `<div class="dlg-dirty-files">${escapeHtml(clone.changedFiles.join('\n'))}</div>` : '')
  );
}

interface PickerData {
  /** rowKey(item): what every button in the dialog quotes back. */
  key: string;
  isIssue?: boolean;
  number: number;
  title: string;
  repo: string;
  branch?: string;
  aiStatus?: string;
  clones: ScannedClone[];
  /** Where a new clone could go — see Scan.cloneTargets. */
  cloneTargets: string[];
  /** The machines the dialog groups by, in the order of cloneTargets: ssh alias (null: this machine) and the name it goes by. */
  machines: { host: string | null; name: string }[];
  /** The page's callback query — see pageQuery() in row-render.ts. */
  query: string;
  /** Whether VS Code is installed: a clone the dialog cannot switch gets its VS Code button. */
  vscode: boolean;
  /** Drawn from memory, and each clone is being looked at now (Scan.quick): the next patch replaces this one. */
  checking?: boolean;
  /** The dialog follows its checkouts over a stream. */
  live?: boolean;
}

const SCANNING = (
  closeCross('dlg-cancel-scanning', '$_dialogOpen = false', { corner: true })
    + `<div class="dlg-title">Scanning local repositories…</div>`
    + `<div style="padding:12px 0"><span class="dlg-spinner"></span> Looking for matching clones</div>`
);

/** The picture before each machine's name in the dialog. */
const PC_ICON = '<svg class="dlg-host-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">'
  + '<rect x="1.5" y="2" width="13" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/>'
  + '<path d="M5.5 14h5M8 11v3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

/** The stream an open dialog holds (followPicker in github-service.ts). Closing the dialog, by whichever way, takes this element off the page, which ends the request. */
const pickerLive = (key: string, query: string): string =>
  `<div hidden id="dlg-live" data-testid="dlg-live" data-effect="$_dialogOpen || el.remove()"`
    + ` data-init="${attr(`@get('${href('/api/repo-picker-live', { key }, query)}', {requestCancellation: 'cleanup', retryMaxCount: Infinity, openWhenHidden: true})`)}"></div>`;

/** The whole dialog, for patching into #dialog-host. */
export function repoPicker(data: PickerData): string {
  const type = data.isIssue ? 'Issue' : 'PR';
  const branch = data.branch ?? '';
  const onHost = (addr: string) => parseCloneAddr(addr).host;
  // With more than one machine, a new clone is started from the machine it goes on.
  const several = data.cloneTargets.length > 1;
  // Grouped by machine: its name and load, then its clones.
  const group = ({ host, name }: { host: string | null; name: string }): string => {
    const mine = data.clones.filter((clone) => onHost(clone.path) === host);
    const target = data.cloneTargets.find((addr) => onHost(addr) === host);
    const here = branch && several && target
      ? ` <button class="dlg-btn" data-testid="dlg-clone-here" data-on:click="${attr(`$clonePath = ${jsString(target)}; $_treeFrom = ''; $_newClone = true`)}">New clone here…</button>`
      : '';
    return (
      // The box takes the machine's colour (hostClass): its border is drawn in it.
      `<div class="dlg-host ${hostClass(name)}" data-testid="dlg-host">`
        + `<div class="dlg-host-head"><span class="dlg-host-label">${PC_ICON}${hostName(name)}</span> ${hostLoadLine(host)}${here}</div>`
        + (mine.length
          ? `<ul class="dlg-clone-list">${mine.map((clone) => cloneRow(clone, branch, data.key, data.query, data.vscode, branch && !mine.some((each) => each.onPRBranch) ? target : undefined)).join('')}</ul>`
          : `<div class="dlg-empty">No clone of ${escapeHtml(data.repo)} here.</div>`)
      + `</div>`
    );
  };
  const clones = `<div class="dlg-section">Clones of ${escapeHtml(data.repo)}</div>` + data.machines.map(group).join('');

  // Revealing the clone input is local UI state, so it is a signal and a
  // data-show — not a round-trip, and not an imperative style.display write.
  //
  // The focus+select is NOT decoration: the old dashboard calls focus() then
  // select() as it reveals the field, so the path arrives highlighted and ready
  // to be typed over. Deferred to a microtask because data-show and this effect
  // answer the same signal, and an element still display:none cannot take focus.
  //
  // With ssh hosts connected, the machine is chosen by its group's "New clone
  // here…", which only writes the same `clonePath` the input is bound to: the
  // path in the input says where the clone goes, and stays editable.
  const clone = `@post('${href('/api/repo-clone', { key: data.key }, data.query)}')`;
  const newCloneArea = branch && (
    `<div id="dlg-new-clone-area" data-show="$_newClone">`
      + `<div class="dlg-clone-input-row">`
        + `<input class="dlg-clone-input" id="dlg-clone-path" data-testid="dlg-clone-path"`
          // Another free folder in a redraw is no reason to throw away what is typed here.
          + ` data-indicator="_cloning" data-bind="clonePath" data-preserve-attr="value" value="${escapeHtml(data.cloneTargets[0] ?? '')}"`
          + ` data-effect="$_newClone && queueMicrotask(() => { el.focus(); el.select(); })"`
          + ` data-on:keydown="evt.key === 'Enter' && $clonePath.trim() && !$_cloning && ${attr(clone)}"/>`
        + `<button class="dlg-btn dlg-btn-primary" id="dlg-clone-confirm" data-testid="dlg-clone-confirm"`
          + ` data-indicator="_cloning" data-attr:disabled="!$clonePath.trim() || $_cloning"`
          + ` data-text="$_cloning ? 'Cloning…' : 'Clone'"`
          + ` data-on:click="${attr(clone)}">Clone</button>`
      + `</div>`
    + `</div>`
  );

  const newCloneBtn = branch && !several && (
    `<button class="dlg-btn" id="dlg-new-clone-btn" data-testid="dlg-new-clone"`
      + ` data-show="!$_newClone" data-on:click="$_treeFrom = ''; $_newClone = true">New clone…</button>`
  );

  // Both states are in the dialog, and the page picks one: the result shows only
  // once it has ARRIVED (`$_dialogReady`, set by the server after this patch)
  // and only for the row that was clicked (`$_dialogFor`, set by the click).
  // Until then it is the scanning state — otherwise the dialog reopens on the
  // previous row's clones, with working buttons, for as long as the walk takes.
  const mine = `$_dialogReady && $_dialogFor === ${jsString(data.key)}`;
  return (
    `<div id="dialog-host" data-testid="dialog-host" data-show="$_dialogOpen">`
      + `<div class="dlg-overlay" data-testid="dlg-overlay" data-on:click="$_dialogOpen = false"></div>`
      + `<div class="dlg-modal" data-testid="dlg-modal">`
        + `<div data-show="!(${attr(mine)})">${SCANNING}</div>`
        + `<div style="display:none" data-show="${attr(mine)}">`
          + closeCross('dlg-cancel', '$_dialogOpen = false', { corner: true, extra: { 'data-action': 'cancel' } })
          + `<div class="dlg-title">${escapeHtml(`${type} #${data.number} — ${data.title}`)}</div>`
          + (data.aiStatus ? `<div class="dlg-subtitle">${escapeHtml(data.aiStatus)}</div>` : '')
          + (data.live ? pickerLive(data.key, data.query) : '')
          + (data.checking ? `<div class="dlg-subtitle" data-testid="dlg-checking"><span class="dlg-spinner"></span> Checking each clone…</div>` : '')
          + clones
          + newCloneArea
          + (newCloneBtn ? `<div class="dlg-footer">${newCloneBtn}</div>` : '')
        + `</div>`
      + `</div>`
    + `</div>`
  );
}

/**
 * The dialog host the page ships with — ALREADY holding the scanning state.
 *
 * Not empty, and that is the point. When the scanning state arrived as the first
 * write of /api/repo-picker, "the dialog is open" depended on a network
 * round-trip two ways, both bad: the user stared at nothing for as long as the
 * request took, and a test that HOLDS that request in order to photograph the
 * scanning state got no dialog at all, because the server never ran.
 *
 * The scanning state is a property of the PAGE, not of a response, so it can be
 * neither raced nor held away.
 *
 * `style="display:none"` is what keeps it hidden until Datastar has loaded:
 * `data-show` does nothing before the module runs, and without the inline style
 * every page load opened on this dialog and its dimming overlay for as long as
 * the script took to arrive. Same pattern as toastSlot() and #scan-status.
 */
export function dialogHost(): string {
  return (
    `<div id="dialog-host" data-testid="dialog-host" style="display:none" data-show="$_dialogOpen">`
      + `<div class="dlg-overlay" data-testid="dlg-overlay" data-on:click="$_dialogOpen = false"></div>`
      + `<div class="dlg-modal" data-testid="dlg-modal">`
        + SCANNING
        /* NO footer while scanning. The footer belongs to the scan RESULT, and
            rendering it early makes this state 51px taller than the same state on
            the pre-Datastar dashboard. Dismissing still works: the overlay behind
            the modal clears $_dialogOpen, exactly as it does there. */
      + `</div>`
    + `</div>`
  );
}

export const DIALOG_CSS = `
        .dlg-modal { position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:#161b22;border:1px solid #30363d;border-radius:8px;padding:20px;z-index:300;max-width:1200px;width:90%;max-height:80vh;overflow-y:auto;font-size:12px;color:#c9d1d9;font-family:"JetBrains Mono",monospace; }
        .dlg-title { font-size:14px;font-weight:600;color:#c9d1d9;margin:0 0 4px 0; }
        .dlg-subtitle { font-size:11px;color:#8b949e;margin:0 0 12px 0; }
        .dlg-section { font-size:11px;color:#58a6ff;margin:12px 0 6px 0;font-weight:600; }
        .dlg-host { margin:0 0 14px 0;padding:10px;border:2px solid currentColor;border-radius:8px; }
        .dlg-host-head { display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 8px 0; }
        .dlg-host-label { display:inline-flex;align-items:center;gap:6px;padding:3px 12px 3px 8px;border-radius:999px;background:currentColor;min-width:150px; }
        .dlg-host-label .dlg-host-icon, .dlg-host-label .host-name.host-name.host-name { color:#0d1117; }
        .dlg-host-label .host-name { font-weight:700;font-size:13px; }
        .dlg-clone-list { list-style:none;padding:0;margin:0; }
        .dlg-clone-row { display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:4px;margin-bottom:4px;background:#0d1117; }
        .dlg-clone-row:hover { background:#1c2128; }
        .dlg-clone-path { flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#c9d1d9; }
        .dlg-clone-branch { color:#8b949e;font-size:11px;white-space:nowrap; }
        .dlg-actions { display:flex;gap:6px;flex-shrink:0; }
        .dlg-btn { background:none;border:1px solid #30363d;color:#c9d1d9;padding:3px 10px;border-radius:4px;font-family:inherit;font-size:11px;cursor:pointer;white-space:nowrap; }
        .dlg-btn:hover { border-color:#58a6ff;color:#58a6ff; }
        .dlg-btn:disabled { opacity:0.4;cursor:not-allowed; }
        .dlg-btn:disabled:hover { border-color:#30363d;color:#c9d1d9; }
        .dlg-btn-primary { background:#1f6feb;border-color:#1f6feb;color:#fff; }
        .dlg-btn-primary:hover { background:#388bfd;border-color:#388bfd;color:#fff; }
        .dlg-footer { display:flex;justify-content:flex-end;gap:8px;margin-top:16px;padding-top:12px;border-top:1px solid #30363d; }
        .dlg-spinner { display:inline-block;width:14px;height:14px;border:2px solid #30363d;border-top-color:#58a6ff;border-radius:50%;animation:dlg-spin 0.6s linear infinite;vertical-align:middle;margin-right:6px; }
        @keyframes dlg-spin { to { transform:rotate(360deg); } }
        .dlg-empty { color:#8b949e;font-size:11px;padding:8px 0; }
        .dlg-dirty-files { font-size:10px;color:#8b949e;margin:2px 0 0 16px;max-height:60px;overflow-y:auto;white-space:pre; }
        .dlg-clone-input-row { display:flex;align-items:center;gap:8px;margin-top:8px; }
        .dlg-clone-input { flex:1;background:#0d1117;border:1px solid #30363d;border-radius:4px;padding:4px 8px;color:#c9d1d9;font-family:inherit;font-size:11px;outline:none; }
        .dlg-clone-input:focus { border-color:#58a6ff; }`;
