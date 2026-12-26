// What the dashboard installs, and the user's say in it: the setup page, all a
// fresh dashboard shows until Start is pressed; and the same three ticks in the
// tray's Settings, with what each machine has. A failure also reaches the error
// popup, from the page's stream.
import { escapeHtml } from '../lib/helpers.ts';
import type { AgentSetupView, SetupPart } from '../../shared/types.ts';
import { attr, attrs, href } from './row-render.ts';

/** Each choice: what it is, what it writes, and what the user loses without it. */
const PARTS: { part: SetupPart; title: string; writes: string; without: string }[] = [
  {
    part: 'skills', title: 'Give Claude Code the dashboard skills and hooks',
    writes: '3 folders in ~/.claude/skills, hooks in ~/.claude/settings.json. They work only in dashboard terminals, and check each turn with Claude, on your Claude plan.',
    without: 'You will miss out on most power tools',
  },
  {
    part: 'vscode', title: 'Use dashboard terminals in VS Code',
    writes: 'One line at the top of ~/.bashrc and ~/.zshrc.',
    without: 'VS Code will have its own terminals, not shared with the dashboard',
  },
  {
    part: 'hosts', title: 'Do the same on SSH hosts I connect to the dashboard',
    writes: 'What you ticked above is also installed on those computers, and taken out when you disconnect one. Other SSH hosts are never touched.',
    without: 'You will miss out on most power tools',
  },
];

/** One choice. Its green or red words follow the tick (CSS), so they are right before the server answers. */
const tick = ({ part, title, writes, without }: (typeof PARTS)[number], checked: boolean, change: string): string =>
  `<label class="setup-row">`
    + `<input type="checkbox" data-testid="setup-${part}"${attrs({ checked })} ${change}/>`
    + `<span class="setup-text"><b>${title}</b> <em class="setup-on">(recommended)</em><em class="setup-off">${without}</em>`
      + `<span class="setup-writes">${writes}</span></span>`
  + `</label>`;

/** The one page of a dashboard that was not started yet. Its stream reloads it once Start is pressed, here or in another tab. */
export function setupPage({ query, title }: { query: string; title: string }): string {
  const start = `@post('${href('/api/setup-start', {}, query)}${query ? '&' : ''}${PARTS.map(({ part }) => `${part}=' + ($_${part} ? 1 : 0) + '`).join('&')}')`;
  return '<!DOCTYPE html>\n'
    + `<html lang="en"><head><script src="/public/error-banner.ts"></script><meta charset="UTF-8"/><title>${escapeHtml(title)}</title><style>`
      + `body { background: #0d1117; color: #c9d1d9; margin: 0; padding: 18px; font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }`
      + AGENT_SETUP_CSS
    + `</style></head>`
    + `<body data-signals="{_reload: false, _streamError: '', ${PARTS.map(({ part }) => `_${part}: true`).join(', ')}}">`
      + `<div hidden data-effect="$_reload && location.reload()"></div>`
      + `<div hidden data-effect="$_streamError && console.error($_streamError)"></div>`
      + `<div hidden data-init="@get('${href('/api/setup-live', {}, query)}', {retryMaxCount: Infinity})"></div>`
      + `<main class="setup-card" data-testid="setup-page">`
        + `<h1>Before the dashboard starts</h1>`
        + `<p class="setup-core">The dashboard lists your PRs and checkouts, lets Claude judge them on your Claude plan, and keeps a copy of its settings in a secret gist on your GitHub. Start means yes to this.</p>`
        + `<p>Optional. Untick what you don't want. You can change it later in Settings:</p>`
        + PARTS.map((each) => tick(each, true, `data-bind="_${each.part}"`)).join('')
        + `<button class="setup-start" data-testid="setup-start" data-on:click="${attr(start)}">Start the dashboard</button>`
      + `</main>`
      + `<script type="module" src="/public/vendor/datastar-1.0.3.js"></script>`
    + `</body></html>`;
}

/** What a machine has, in words: what is there once nothing runs and nothing failed. */
function has({ state, has: { skills, vscode } }: AgentSetupView['machines'][number]): string {
  if (state === 'working') return 'changing…';
  if (state === 'failed') return 'could not be changed';
  return [skills && 'skills and hooks', vscode && 'VS Code terminals'].filter(Boolean).join(', ') || 'nothing installed';
}

/** The three ticks in the tray's Settings, and each machine under them. */
export function agentSetupSetting(view: AgentSetupView, query: string): string {
  const set = (part: SetupPart): string => `data-on:change="@post(el.checked ? '${attr(href('/api/agent-setup', { part, on: 1 }, query))}' : '${attr(href('/api/agent-setup', { part, on: 0 }, query))}')"`;
  return (
    `<div id="agent-setup" data-testid="agent-setup">`
      + PARTS.map((each) => tick(each, view.choice?.[each.part] ?? false, set(each.part))).join('')
      + (view.choice ? `<ul class="agent-machines" data-testid="agent-machines">`
        + view.machines.map((each) => `<li>${escapeHtml(each.machine)}: <span class="agent-state agent-${each.state ?? 'done'}">${has(each)}</span>`
          + (each.error ? `: <span class="agent-error" data-testid="agent-setup-error">${escapeHtml(each.error)}</span>` : '')
          + `</li>`).join('')
        + `</ul>` : '')
    + `</div>`
  );
}

export const AGENT_SETUP_CSS = `
        .setup-card { max-width: 760px; box-sizing: border-box; padding: 14px 16px; border: 1px solid #1f3a5f; border-radius: 10px; background: #0f1c2e; }
        .setup-card h1 { margin: 0 0 4px; font-size: 16px; color: #e6edf3; }
        .setup-card p { margin: 0 0 6px; color: #e6edf3; }
        .setup-card .setup-core { margin-bottom: 12px; color: #8b949e; }
        .setup-row { display: flex; gap: 12px; padding: 7px 0; border-top: 1px solid #30363d; cursor: pointer; }
        .setup-row input { flex-shrink: 0; margin: 4px 3px 0 4px; align-self: flex-start; }
        .setup-row b { color: #e6edf3; }
        .setup-row em { font-style: normal; font-size: 12px; }
        .setup-on { color: #3fb950; }
        .setup-off { color: #f85149; }
        .setup-row input:not(:checked) ~ .setup-text .setup-on, .setup-row input:checked ~ .setup-text .setup-off { display: none; }
        .setup-writes { display: block; font-size: 12px; color: #8b949e; }
        .setup-start { margin-top: 8px; padding: 8px 13px; border: 0; border-radius: 6px; background: #1f6feb; color: #fff; font: inherit; cursor: pointer; }
        .setup-start:hover { background: #388bfd; }
        .agent-machines { margin: 4px 0 8px 22px; padding: 0; font-size: 12px; }
        .agent-working { color: #d29922; }
        .agent-done { color: #3fb950; }
        .agent-failed, .agent-error { color: #f85149; }
        .agent-error { white-space: pre-wrap; }
`;
