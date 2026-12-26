// The answers of the user's that did not reach their agents yet: one red line each on top of the dashboard and the tray, there
// until the agent has it or the user closes it. The pages' streams patch it.
import { escapeHtml } from '../lib/helpers.ts';
import type { UnsentAnswer } from '../../shared/types.ts';
import { attr, href } from './row-render.ts';

export function unsentAnswers(answers: UnsentAnswer[], query: string): string {
  return (
    `<div id="unsent-answers" data-testid="unsent-answers">`
      + answers.map(({ id, addr, title, typed, away, refused }) => (
        `<div class="unsent">`
          + `<span>Your answer on <b>${escapeHtml(title)}</b> ${refused ? `was not taken: ${escapeHtml(refused)} ` : away ? `waits: ${escapeHtml(away)} cannot be reached. It is sent as soon as that machine is back. ` : typed ? 'was typed to its agent, which did not say it got it. Check its terminal. ' : 'waits: there is no room for it in the input box of its agent. It is sent as soon as there is. '}`
          + `<a href="${attr(href('/terminals', { clonePath: addr }, query))}" target="_blank" rel="noopener">Open the terminal</a></span>`
          + `<button class="unsent-close" title="${typed || refused ? 'Close' : 'Do not send this answer'}" data-on:click="${attr(`@post('${href('/api/unsent/close', { id }, query)}')`)}">✕</button>`
        + `</div>`
      )).join('')
    + `</div>`
  );
}

export const UNSENT_CSS = `
.unsent { display: flex; gap: 12px; align-items: flex-start; justify-content: space-between; margin: 8px; padding: 8px 12px; border: 1px solid #f85149; border-radius: 6px; background: #2d1214; color: #ffdcd7; font-size: 13px; overflow-wrap: anywhere; }
.unsent a { color: #ffb3ab; }
.unsent-close { background: none; border: 0; color: inherit; cursor: pointer; font-size: 14px; }
`;
