// The editor chooser: which app this machine opens checkouts in. It lists
// the editors found here, each with where it was found, and takes a command
// of the user's own for any other app. The pick is this machine's
// (editors.ts), so the dialog names the machine.
import { escapeHtml } from '../lib/helpers.ts';
import type { Editor, EditorChoice } from '../lib/editors.ts';
import { attr, chip, closeCross, href } from './row-render.ts';

const LOADING = `<div class="dlg-title">Loading…</div><div style="padding:12px 0"><span class="dlg-spinner"></span></div>`;

/** The host, as the page ships it: hidden, holding only the loading state until the server sends the chooser. */
export function editorDialogHost(): string {
  return host('');
}

function host(body: string): string {
  return (
    `<div id="ed-host" data-testid="ed-host" style="display:none" data-show="$_edOpen">`
      + `<div class="dlg-overlay" data-on:click="$_edOpen = false"></div>`
      + `<div class="dlg-modal" data-testid="ed-modal">`
        + (body ? `${closeCross('ed-cancel', '$_edOpen = false', { corner: true })}${body}` : LOADING)
      + `</div>`
    + `</div>`
  );
}

/** The chooser, as the server sends it. */
export function editorDialog({ machine, found, saved, chosen, query }: { machine: string; found: Editor[]; saved: EditorChoice | null; chosen: string | null; query: string }): string {
  const custom = saved && 'command' in saved ? saved.command : '';
  const current = custom ? 'custom' : chosen ? found.find((editor) => editor.name === chosen)?.id : undefined;
  const rows = found.map((editor) => {
    const action = editor.id === current ? chip('current', 'blue')
      : `<button class="dlg-btn dlg-btn-primary" data-testid="ed-use" data-attr:disabled="$_edBusy" data-indicator="_edBusy"`
          + ` data-on:click="${attr(`@post('${href('/api/editor-choice', { id: editor.id }, query)}')`)}">Use</button>`;
    return `<li class="dlg-clone-row" data-testid="ed-row">`
      + `<span class="dlg-clone-path" title="${escapeHtml(editor.where)}"><b>${escapeHtml(editor.name)}</b> <span style="color:#8b949e">${escapeHtml(editor.where)}</span></span>${action}</li>`;
  }).join('');
  const save = `$edCommand.trim() && !$_edBusy && @post('${href('/api/editor-choice', { id: 'custom' }, query)}')`;
  return host(
    `<div class="dlg-title">Open checkouts on ${escapeHtml(machine)} in</div>`
      + `<div class="dlg-subtitle">Kept for ${escapeHtml(machine)} only: another machine picks its own.</div>`
      + `<div class="dlg-section">Found on ${escapeHtml(machine)}</div>`
      + (rows ? `<ul class="dlg-clone-list">${rows}</ul>` : `<div class="dlg-subtitle" data-testid="ed-none">No editor found. Type the command that opens yours below.</div>`)
      + `<div class="dlg-section">Or your own command${current === 'custom' ? ` ${chip('current', 'blue')}` : ''}</div>`
      + `<div class="dlg-subtitle"><code>{path}</code> is the checkout's folder and <code>{host}</code> its ssh host (empty for a checkout on ${escapeHtml(machine)}). With no <code>{path}</code>, the folder goes last.</div>`
      + `<div class="dlg-clone-input-row">`
        + `<input class="dlg-clone-input" data-testid="ed-command" data-bind="edCommand" placeholder="open -a &quot;Sublime Text&quot; {path}"`
          + ` data-on:keydown="${attr(`evt.key === 'Enter' && ${save}`)}"/>`
        + `<button class="dlg-btn dlg-btn-primary" data-testid="ed-save" data-attr:disabled="!$edCommand.trim() || $_edBusy" data-indicator="_edBusy"`
          + ` data-on:click="${attr(save)}">Save</button>`
      + `</div>`,
  );
}

/** The command field's first value: the saved command, so it can be edited. */
export function editorCommandSignal(saved: EditorChoice | null): string {
  return saved && 'command' in saved ? saved.command : '';
}
