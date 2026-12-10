/**
 * A checked-out TODO's checklist, as the tray's TODO tab and a terminals page
 * both draw it: the count that unfolds it, its items with their boxes, and the
 * box that adds one. The page's query says where an answer goes: a terminals
 * page's carries `page=terminals` (TERMINALS_PAGE).
 */
import { escapeHtml } from '../lib/helpers.ts';
import type { Todo } from '../../shared/types.ts';
import { attr, href } from './row-render.ts';

/** What the checklist needs of its page: the query every callback URL carries. */
export interface ChecklistView { query: string }

/** Added to a terminals page's query: the TODO routes answer it with its checklist, not the tray's list. */
export const TERMINALS_PAGE = 'page=terminals';

/**
 * An id for the checkbox of ONE step. The list is patched in place, and a patch
 * keeps an element it can match — with the tick the user just gave it. The next
 * step's box must be a new element, so it is named after its step.
 */
export function stepId(subject: string, title: string): string {
  let hash = 0;
  for (const char of `${subject}\n${title}`) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash.toString(36);
}

/** The count that folds the checklist open and shut. Its signal is declared only if missing: a redrawn button keeps the list open. */
export function checklistToggle(todo: Todo, checklist: NonNullable<Todo['checklist']>, cls: string, label: string): string {
  const open = `$_todoOpen.t${stepId(todo.subject, '')}`;
  return `<button class="${cls}" data-testid="todo-count" title="Show the whole checklist" data-signals__ifmissing="${attr(`{_todoOpen: {t${stepId(todo.subject, '')}: false}}`)}" data-on:click="${attr(`${open} = !${open}`)}">${escapeHtml(label)}${checklist.done} of ${checklist.total} done ▾</button>`;
}

/** Every item of a checked-out TODO's checklist but the open one drawn as its head: ticked ones crossed out (the AI's marked), open ones with a box of their own. Folded behind the count until it is clicked. */
/** A ticked box: a click unticks it, and the AI may not tick it again — only I do. */
export function untick(todo: Todo, title: string, query: string): string {
  return `<input type="checkbox" checked class="todo-check" data-testid="todo-untick" title="Not done: untick" data-on:change="@post('${href('/api/todo-undone', { subject: todo.subject, title }, query)}')"/>`;
}

export function checklistRows(todo: Todo, view: ChecklistView, head: string): string {
  if (!todo.checklist) return '';
  const shown = ` data-show="$_todoOpen.t${stepId(todo.subject, '')}" style="display:none"`;
  return todo.checklist.items.filter((item) => item.title !== head).map((item, index) => (
    `<tr class="todo-step todo-item"${shown} data-testid="todo-item">`
      + `<td colspan="6">`
        + (item.done
          ? `${untick(todo, item.title, view.query)} <s>${escapeHtml(item.title)}</s>${item.done === 'judge' ? ' <span class="todo-by" title="The AI saw it done">marked done by AI</span>' : ''}`
          : `<input type="checkbox" class="todo-check" data-testid="todo-item-check" title="Done" data-on:change="@post('${href('/api/todo-manual-done', { subject: todo.subject, title: item.title }, view.query)}')"/> ` + renameable(todo, view, item.title, index))
        + ` <button class="todo-remove" data-testid="todo-remove" title="Take it off this checklist" data-on:click="@post('${href('/api/todo-remove', { subject: todo.subject, title: item.title }, view.query)}')">×</button>`
        + (item.added === 'judge' ? ' <span class="todo-by" title="The AI added it: the default checklist lacked it">added by AI</span>' : '')
      + `</td>`
    + `</tr>`
  )).join('');
}

/** An open item's text: a click turns it into a box, Enter renames it on this PR's list only. */
function renameable(todo: Todo, view: ChecklistView, title: string, index: number): string {
  const field = `t${stepId(todo.subject, '')}i${index}`;
  const post = `@post('${href('/api/todo-rename', { subject: todo.subject, from: title, field }, view.query)}', {filterSignals: {include: /^_todoName\\.${field}$/, exclude: /^$/}})`;
  return (
    `<span data-signals="${attr(JSON.stringify({ _todoRen: { [field]: false }, _todoName: { [field]: title } }))}"></span>`
    + `<span class="todo-rename" data-testid="todo-rename" title="Click to rename" data-show="${attr(`!$_todoRen.${field}`)}" data-on:click="${attr(`$_todoRen.${field} = true`)}">${escapeHtml(title)}</span>`
    + `<input class="todo-rename-box" data-testid="todo-rename-box" data-show="${attr(`$_todoRen.${field}`)}" style="display:none" data-bind="_todoName.${field}"`
    + ` data-on:keydown="${attr(`evt.key === 'Enter' ? ${post} : evt.key === 'Escape' && ($_todoRen.${field} = false)`)}"/>`
  );
}

/**
 * A box under a checked-out TODO's step: an item typed there and Enter joins
 * the end of its checklist. Each box has a signal of its own, and only that one
 * is sent, so typing in one TODO never shows in another.
 */
export function addItem(todo: Todo, view: ChecklistView): string {
  if (!todo.checklist) return '';
  const field = `t${stepId(todo.subject, '')}`;
  const post = `@post('${href('/api/todo-add', { subject: todo.subject, field }, view.query)}', {filterSignals: {include: /^_todoNew\\.${field}$/, exclude: /^$/}})`;
  return (
    `<tr class="todo-step todo-add-row" data-show="$_todoOpen.${field}" style="display:none">`
      + `<td colspan="6">`
        + `<input class="todo-add" data-testid="todo-add" placeholder="+ add a TODO item, Enter" data-bind="_todoNew.${field}"`
        + ` data-on:keydown="${attr(`evt.key === 'Enter' && ${post}`)}"/>`
      + `</td>`
    + `</tr>`
  );
}

export const CHECKLIST_CSS = `
  .todo-item td { padding-left: 22px !important; color: #c9d1d9; }
  .todo-item s { color: #8b949e; }
  .todo-by { font-size: 11px; color: #8b949e; border: 1px solid #30363d; border-radius: 3px; padding: 0 3px; }
  .todo-toggle { background: transparent; border: 1px solid #30363d; border-radius: 4px; cursor: pointer; padding: 0 5px; }
  .todo-rename { cursor: text; }
  .todo-rename:hover { text-decoration: underline dotted #8b949e; }
  .todo-rename-box { width: 50%; background: transparent; border: 1px solid #58a6ff; border-radius: 4px; color: inherit; font: inherit; padding: 1px 4px; }
  .todo-remove { background: none; border: none; color: #8b949e; cursor: pointer; font-size: 13px; padding: 0 4px; visibility: hidden; }
  tr.todo-item:hover .todo-remove { visibility: visible; }
  .todo-remove:hover { color: #f85149; }
  .todo-count { color: #8b949e; font-size: 12px; margin-left: 4px; }
  .todo-add { margin-left: 22px; width: 60%; background: transparent; border: 1px dashed #30363d; border-radius: 4px; color: inherit; padding: 2px 6px; font: inherit; font-size: 12px; }`;
