// The dashboard's skills and hooks for coding agents: the offer a fresh
// dashboard makes once, on top of the page, until the user says yes or no; and
// the switch in the tray's Settings, with what each machine's agent files are
// at. A failure also reaches the error popup, from the page's stream.
import { escapeHtml } from '../lib/helpers.ts';
import type { AgentSetupView } from '../../shared/types.ts';
import { attr, attrs, href } from './row-render.ts';

/** What the install writes, the same words in the offer and in Settings. */
const WHAT = 'three skills in <code>~/.claude/skills</code> (artifacts, the cooperation log, statuses, decision reports), hooks in <code>~/.claude/settings.json</code>,'
  + ' one line in <code>~/.claude/CLAUDE.md</code> and in the instructions file of each other agent you have (Codex, Gemini, opencode, amp, Copilot),'
  + ' and one line at the top of <code>~/.bashrc</code> / <code>~/.zshrc</code> so a VS Code terminal reopens its checkout\'s tmux session';

const set = (on: boolean, query: string): string => `@post('${href('/api/agent-setup', { on: on ? 1 : 0, from: 'offer' }, query)}')`;

/** The offer, until the user answered it; an empty placeholder after, which the stream patches. */
export function agentSetupOffer(view: AgentSetupView, query: string): string {
  if (!view.offer) return '<div id="agent-setup-offer"></div>';
  return (
    // One line; Details opens the whole of what it writes, and where.
    `<div id="agent-setup-offer" class="agent-offer" data-testid="agent-setup-offer" data-signals__ifmissing="{_setupDetails: false}">`
      + `<div class="agent-offer-line">`
        + `<b>Set up your coding agents?</b> `
        + `<span class="agent-offer-short">Installs 3 skills, hooks and a shell line to unlock all Dashboard features. Nothing is written until you confirm.</span>`
        + `<span class="agent-offer-buttons">`
          + `<button class="dlg-btn agent-offer-quiet" data-testid="agent-setup-details" data-on:click="$_setupDetails = !$_setupDetails"`
            + ` data-text="$_setupDetails ? 'Less' : 'Details'">Details</button>`
          + `<button class="dlg-btn agent-offer-quiet" data-testid="agent-setup-no" data-on:click="${attr(set(false, query))}">No thanks</button>`
          + `<button class="dlg-btn dlg-btn-primary" data-testid="agent-setup-yes" data-on:click="${attr(set(true, query))}">Install</button>`
        + `</span>`
      + `</div>`
      + `<div class="agent-offer-details" data-testid="agent-setup-more" data-show="$_setupDetails" style="display:none">`
        + `It installs ${WHAT}: on ${escapeHtml(view.machines[0]?.machine ?? 'the dashboard\'s machine')} and on every ssh host you connect, kept up to date. `
        + `Nothing is written until you say yes. You can turn it off in the tray's Settings, which takes all of it out again.`
      + `</div>`
    + `</div>`
  );
}

const STATE: Record<NonNullable<AgentSetupView['machines'][number]['state']>, (on: boolean) => string> = {
  working: (on) => (on ? 'installing…' : 'taking out…'),
  installed: () => 'installed',
  removed: () => 'taken out',
  failed: (on) => (on ? 'could not install' : 'could not take out'),
};

/** The tray's switch, and each machine's agent files as this run left them. */
export function agentSetupSetting(view: AgentSetupView, query: string): string {
  const on = view.on === true;
  return (
    `<div id="agent-setup" data-testid="agent-setup">`
      + `<label class="switch">`
        + `<input type="checkbox" data-testid="agent-setup-switch"${attrs({ checked: on })}`
          + ` data-on:change="@post(el.checked ? '${attr(href('/api/agent-setup', { on: 1 }, query))}' : '${attr(href('/api/agent-setup', { on: 0 }, query))}')"/>`
        + ` Set up coding agents: ${WHAT}. Off takes it all out.`
      + `</label>`
      + (view.on === null ? '' : `<ul class="agent-machines" data-testid="agent-machines">`
        + view.machines.map(({ machine, state, error }) => `<li>${escapeHtml(machine)}: `
          + (state ? `<span class="agent-state agent-${state}">${escapeHtml(STATE[state](on))}</span>` : '<span class="agent-state">up to date</span>')
          + (error ? `: <span class="agent-error" data-testid="agent-setup-error">${escapeHtml(error)}</span>` : '')
          + `</li>`).join('')
        + `</ul>`)
    + `</div>`
  );
}

export const AGENT_SETUP_CSS = `
        .agent-offer { margin: 14px 0 6px; padding: 8px 10px 8px 14px; border: 1px solid #1f3a5f; border-radius: 10px; background: #0f1c2e; color: #c9d1d9; font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
        .agent-offer b { color: #e6edf3; }
        .agent-offer-line { display: flex; align-items: center; gap: 12px; }
        .agent-offer-short { flex: 1; min-width: 0; }
        .agent-offer-details { margin-top: 6px; color: #8b949e; }
        @media (max-width: 900px) { .agent-offer-line { flex-wrap: wrap; } .agent-offer-short { flex-basis: 100%; order: 1; } .agent-offer-buttons { order: 2; } }
        .agent-offer code, #agent-setup code { font-size: 12px; }
        .agent-offer-buttons { display: flex; gap: 6px; flex-shrink: 0; }
        .agent-offer .dlg-btn { font: 13px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; padding: 7px 12px; border-radius: 7px; }
        .agent-offer .agent-offer-quiet { background: none; border-color: transparent; color: #8b949e; }
        .agent-offer .agent-offer-quiet:hover { color: #e6edf3; }
        .agent-machines { margin: 4px 0 8px 22px; padding: 0; font-size: 12px; }
        .agent-working { color: #d29922; }
        .agent-installed, .agent-removed { color: #3fb950; }
        .agent-failed, .agent-error { color: #f85149; }
        .agent-error { white-space: pre-wrap; }
`;
