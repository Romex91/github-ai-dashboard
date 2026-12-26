// The Checkouts tab's "+ new project": a dialog that names a folder in the home
// of one of the machines whose checkouts the table lists, and makes it a new
// git repository there. Opening it is `$_projectOpen = true`, no request; the
// new checkout reaches the table as any other does, by the page's live stream.

import { escapeHtml } from '../lib/helpers.ts';
import { attr, closeCross, href } from './row-render.ts';
import type { SshHost } from '../../shared/types.ts';

/** The button, beside the Checkouts tab's heading. */
export function newProjectButton(): string {
  return `<button class="period-select" data-testid="new-project-open" title="Make a new git repository in a home folder" data-on:click="$_projectOpen = true">+ new project</button>`;
}

/** The machines a project can be made on: this one ('' in the select), then each connected ssh host. One that is away now may be back by the time the dialog is used; if not, ssh says so. */
function machineOptions(hosts: SshHost[]): string {
  const here = hosts.find((entry) => entry.kind === 'dashboard');
  const there = hosts.filter((entry) => entry.kind === 'ssh' && entry.connected);
  return `<option value="">${escapeHtml(here?.machine || here?.host || '')}</option>`
    + there.map((entry) => `<option value="${attr(entry.host)}">${escapeHtml(entry.machine || entry.host)}</option>`).join('');
}

export function newProjectDialog(hosts: SshHost[], query: string): string {
  const create = `$projectName.trim() && !$_projectBusy && ($_projectBusy = true, @post('${href('/api/new-project', {}, query)}').finally(() => { $_projectBusy = false }))`;
  return (
    `<div id="project-dialog" data-testid="project-dialog" style="display:none" data-show="$_projectOpen">`
      + `<div class="dlg-overlay" data-on:click="$_projectOpen = false"></div>`
      + `<div class="ssh-modal" data-testid="project-modal">`
        + closeCross('project-close', '$_projectOpen = false', { corner: true })
        + `<div class="dlg-title">New git project</div>`
        + `<div class="dlg-subtitle">A new folder in the home of the machine you pick, with <code>git init</code> run in it. It joins the table below like any checkout; it has no remote until you add one.</div>`
        + `<div class="dlg-clone-input-row">`
          + `<select class="project-host" data-testid="project-host" data-bind="projectHost">${machineOptions(hosts)}</select>`
          + `<span class="project-home">~/</span>`
          + `<input class="dlg-clone-input" data-testid="project-name" placeholder="folder name" data-bind="projectName" data-on:keydown="evt.key === 'Enter' && ${attr(create)}"/>`
          + `<button class="dlg-btn dlg-btn-primary" data-testid="project-create" data-attr:disabled="!$projectName.trim() || $_projectBusy" data-on:click="${attr(create)}">Create</button>`
        + `</div>`
      + `</div>`
    + `</div>`
  );
}

export const NEW_PROJECT_CSS = `
        .project-host { background:#0d1117;color:#c9d1d9;border:1px solid #30363d;border-radius:4px;padding:4px 6px;font:inherit; }
        .project-home { color:#8b949e;margin-left:6px; }
`;
