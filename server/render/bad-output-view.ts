// The dialog the `bad` button next to a gear opens (the button is promptGear's, row-render.ts), in two steps:
//
// 1. "What's wrong?": the answer as it was given, and a box for what the user
//    finds wrong with it (badAsk).
// 2. The `badRule` model's rule against that, with a BAD and a GOOD example,
//    which the user edits and appends to the prompt — or cancels (badDialog).
//
// It borrows the prompt dialog's host (#prompt-modal, `$_promptOpen`): one
// dialog about one prompt at a time. Both drafts live in the page as
// `$_badWhy` and `$_badRule`, underscore-prefixed so they are NOT uploaded with
// every other request, and each is named in the one request that takes it.
import { ago, escapeHtml } from '../lib/helpers.ts';
import type { AnyPromptId, ModelName, ModelPick } from '../../shared/types.ts';
import { attr, closeCross, href, modelPicker, type PromptAt } from './row-render.ts';

function modal(title: string, body: string): string {
  return (
    `<div id="prompt-modal" class="prompt-modal bad-modal" data-testid="bad-modal">`
      + `<div class="prompt-head">`
        + `<span class="prompt-title">${title}</span>`
        + closeCross('bad-close', '$_promptOpen = false')
      + `</div>`
      + body
    + `</div>`
  );
}

const cancel = `<button class="bad-cancel" data-testid="bad-cancel" data-on:click="$_promptOpen = false">Cancel</button>`;

/**
 * Step 1: the answer `label` the prompt `title` produced, as it was given `at`,
 * and what is wrong with it. `of` names the answer again for the step after,
 * with `at` so a newer answer landed meanwhile is not the one the rule is about.
 */
export function badAsk(of: { id?: string; at?: number } & PromptAt, title: string, label: string, answer: string, at: number | undefined, query: string): string {
  const only = `{filterSignals: {include: /^_badWhy$/, exclude: /^$/}}`;
  const url = href('/api/bad-rule', { ...of, at }, query);
  return modal(
    `What's wrong with this ${escapeHtml(label)}?`,
    `<p class="prompt-used-by">From the &quot;${escapeHtml(title)}&quot; prompt${at === undefined ? '' : `, ${ago(Date.now() - at)}`}:</p>`
      + `<pre class="bad-answer" data-testid="bad-answer">${escapeHtml(answer)}</pre>`
      + `<div class="prompt-draft"><textarea spellcheck="false" data-testid="bad-why" placeholder="Say what is wrong with it" data-bind="_badWhy"></textarea></div>`
      + `<div class="prompt-foot">`
        + `<button class="prompt-save" data-testid="bad-write" data-indicator="_promptSaving" data-attr:disabled="$_promptSaving || !$_badWhy.trim()"`
          + ` data-on:click="@post('${url}', ${attr(only)})">Write a rule against it</button>`
        + cancel
      + `</div>`,
  );
}

/** While the model writes: the user's complaint is in, and the rule follows on the same response. */
export function badPending(title: string, model: ModelName): string {
  return modal(
    `A new rule for the &quot;${escapeHtml(title)}&quot; prompt`,
    `<p class="bad-pending" data-testid="bad-pending">${model} is writing a rule with a BAD and a GOOD example…</p>`,
  );
}

/** Step 2: the rule, for the user to edit and approve. The text itself arrives as the `_badRule` signal. */
export function badDialog(id: AnyPromptId, title: string, guesser: ModelPick, query: string): string {
  const only = `{filterSignals: {include: /^_badRule$/, exclude: /^$/}}`;
  return modal(
    `A new rule for the &quot;${escapeHtml(title)}&quot; prompt`,
    `<p class="prompt-used-by">${guesser.model} wrote what you said as a rule, with a BAD and a GOOD example. Edit it, then append it to the prompt.${modelPicker(guesser, query)}</p>`
      + `<div class="prompt-draft"><textarea spellcheck="false" data-testid="bad-rule" data-bind="_badRule"></textarea></div>`
      + `<div class="prompt-foot">`
        + `<button class="prompt-save" data-testid="bad-append" data-indicator="_promptSaving" data-attr:disabled="$_promptSaving"`
          + ` data-on:click="@post('${href('/api/prompt-append', { id }, query)}', ${attr(only)})">Append to the prompt</button>`
        + cancel
      + `</div>`,
  );
}

export const BAD_CSS = `
        .prompt-bad { cursor:pointer;color:#8b949e;font-size:10px;border:1px solid #30363d;border-radius:4px;padding:0 4px;user-select:none; }
        .prompt-bad:hover { color:#f85149;border-color:#f85149; }
        .bad-modal { box-sizing:border-box;width:min(760px,90vw); }
        .bad-modal .prompt-draft { flex:none; }
        .bad-modal .prompt-draft textarea { min-height:140px; }
        .bad-answer { white-space:pre-wrap;max-height:30vh;overflow:auto;margin:4px 0 8px;padding:8px;background:#0d1117;border:1px solid #30363d;border-radius:6px;color:#c9d1d9;font-size:12px; }
        .bad-pending { color:#8b949e;font-style:italic;margin:8px 0; }
        .bad-cancel { font:inherit;font-size:12px;color:#c9d1d9;background:#21262d;border:1px solid #30363d;border-radius:6px;padding:5px 14px;cursor:pointer; }
        .bad-cancel:hover { border-color:#8b949e; }`;
