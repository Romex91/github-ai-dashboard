// The dialog the `bad` button next to a gear opens (the button is promptGear's, row-render.ts): the `badRule` model's guess at
// what is wrong with the output, as a rule the user edits and appends to the
// prompt — or cancels. It borrows the prompt dialog's host (#prompt-modal,
// `$_promptOpen`): one dialog about one prompt at a time.
//
// The draft lives in the page as `$_badRule`, underscore-prefixed so it is NOT
// uploaded with every other request, and named in the one request that appends it.
import { escapeHtml } from '../lib/helpers.ts';
import type { AnyPromptId, ModelName, ModelPick } from '../../shared/types.ts';
import { attr, closeCross, href, modelPicker } from './row-render.ts';

/** While the model reads: the dialog is up at once, and the rule follows on the same response. */
export function badPending(title: string, model: ModelName): string {
  return (
    `<div id="prompt-modal" class="prompt-modal bad-modal" data-testid="bad-modal">`
      + `<div class="prompt-head">`
        + `<span class="prompt-title">Add a new rule to the &quot;${escapeHtml(title)}&quot; prompt</span>`
        + closeCross('bad-close', '$_promptOpen = false')
      + `</div>`
      + `<p class="bad-pending" data-testid="bad-pending">${model} is reading the prompt and the output…</p>`
    + `</div>`
  );
}

/** The guess, as an editable rule for the prompt `title`. The text itself arrives as the `_badRule` signal. */
export function badDialog(id: AnyPromptId, title: string, guesser: ModelPick, query: string): string {
  const only = `{filterSignals: {include: /^_badRule$/, exclude: /^$/}}`;
  return (
    `<div id="prompt-modal" class="prompt-modal bad-modal" data-testid="bad-modal">`
      + `<div class="prompt-head">`
        + `<span class="prompt-title">Add a new rule to the &quot;${escapeHtml(title)}&quot; prompt</span>`
        + closeCross('bad-close', '$_promptOpen = false')
      + `</div>`
      + `<p class="prompt-used-by">${guesser.model} guessed what is wrong with this output and wrote it as a rule. Edit it, then append it to the prompt.${modelPicker(guesser, query)}</p>`
      + `<div class="prompt-draft"><textarea spellcheck="false" data-testid="bad-rule" data-bind="_badRule"></textarea></div>`
      + `<div class="prompt-foot">`
        + `<button class="prompt-save" data-testid="bad-append" data-indicator="_promptSaving" data-attr:disabled="$_promptSaving"`
          + ` data-on:click="@post('${href('/api/prompt-append', { id }, query)}', ${attr(only)})">Append to the prompt</button>`
        + `<button class="bad-cancel" data-testid="bad-cancel" data-on:click="$_promptOpen = false">Cancel</button>`
      + `</div>`
    + `</div>`
  );
}

export const BAD_CSS = `
        .prompt-bad { cursor:pointer;color:#8b949e;font-size:10px;border:1px solid #30363d;border-radius:4px;padding:0 4px;user-select:none; }
        .prompt-bad:hover { color:#f85149;border-color:#f85149; }
        .bad-modal { width:min(760px,96vw); }
        .bad-modal .prompt-draft { flex:none; }
        .bad-modal .prompt-draft textarea { min-height:140px; }
        .bad-pending { color:#8b949e;font-style:italic;margin:8px 0; }
        .bad-cancel { font:inherit;font-size:12px;color:#c9d1d9;background:#21262d;border:1px solid #30363d;border-radius:6px;padding:5px 14px;cursor:pointer; }
        .bad-cancel:hover { border-color:#8b949e; }`;
