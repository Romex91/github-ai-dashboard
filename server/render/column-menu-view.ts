// The menu a right-click on a table's headings opens: its kind's columns, to show or not
// (a checkbox), to put in another order (drag one onto another) and to draw
// two neighbours as one column (the link between them). Every change is a
// POST; the page then loads again with the new layout, and the menu opens
// again by itself (columnsMenuReopen), so several changes take no more clicks.
import { columnGroups, href, attr, closeCross } from './row-render.ts';
import type { ColumnLayout, RowKind } from '../../shared/types.ts';

/** What the menu calls each column. */
const COLUMN_NAMES: Record<string, string> = {
  'state-col': 'State', 'repo-col': 'Repo', 'title-col': 'Title', 'path-col': 'Path', 'branch-col': 'Branch', 'status-col': 'AI-Status',
  'artifacts-col': 'Artifacts', 'questions-col': 'Questions', 'ci-col': 'CI', 'days-col': 'Days',
};
/** What the menu calls each kind of row. */
const KIND_NAMES: Record<RowKind, string> = { Checkout: 'checkout', Pr: 'pull request', Issue: 'issue', Correspondence: 'correspondence' };

/** Shut: the page stops reopening it, and its content goes. */
const CLOSE = `sessionStorage.removeItem('ghdColumns'); document.getElementById('columns-menu').replaceChildren()`;

/** Where the menu is drawn: on every page that draws rows. */
export function columnsMenuHost(): string {
  return `<div id="columns-menu" data-testid="columns-menu-host"></div>`;
}

/** A page loaded while its menu was open — after a change made from it — opens the menu again. */
export function columnsMenuReopen(query: string): string {
  const reopen = `sessionStorage.ghdColumns && @get('${href('/api/columns-menu', {}, query)}', {headers: {'x-columns-kind': sessionStorage.ghdColumns}})`;
  return `<div hidden data-init="${attr(reopen)}"></div>`;
}

/** The menu for one kind of row, as its layout is now. */
export function columnsMenu(kind: RowKind, layout: ColumnLayout, query: string): string {
  const post = (params: Record<string, string>, extra = '') => `@post('${href('/api/columns', { kind, ...params }, query)}'${extra})`;
  const shown = layout.order.length - layout.hidden.length;
  // A checkout's title is the PR found for it; its path is a column of its own.
  const name = (column: string): string => (kind === 'Checkout' && column === 'title-col' ? 'PR' : COLUMN_NAMES[column] ?? column);
  const grouped = new Set(columnGroups(layout).filter((group) => group.length > 1).flat());
  // Dropped on a column: the dragged one goes before it. The column's name rides a header, as it is only known while dragging.
  const dropBefore = (before: string) => `evt.preventDefault(); ${post({ op: 'move', before }, `, {headers: {'x-column': evt.dataTransfer.getData('text/plain')}}`)}`;

  const item = (column: string): string => {
    const hidden = layout.hidden.includes(column);
    return (
      `<li class="colm-item${hidden ? ' off' : ''}" draggable="true" data-testid="columns-item" data-column="${attr(column)}"`
        + ` data-on:dragstart="${attr(`evt.dataTransfer.setData('text/plain', '${column}')`)}"`
        + ` data-on:dragover="evt.preventDefault()" data-on:drop="${attr(dropBefore(column))}">`
        + `<span class="colm-grip" title="Drag to put it elsewhere">⋮⋮</span>`
        + `<label><input type="checkbox" data-testid="columns-show"${hidden ? '' : ' checked'}${!hidden && shown === 1 ? ' disabled' : ''}`
          + ` data-on:change="${attr(post({ op: 'toggle', col: column }))}"> ${name(column)}</label>`
      + `</li>`
    );
  };
  // Between two neighbours: the link that draws them as one column.
  const link = (a: string, b: string): string => {
    const on = layout.joined.some(([x, y]) => x === a && y === b);
    return (
      `<li class="colm-link"><button class="colm-join${on ? ' on' : ''}" data-testid="columns-join"`
        + ` title="${on ? `${name(a)} and ${name(b)} are one column, one under the other. Click to make them two again.` : `Draw ${name(a)} and ${name(b)} as one column, one under the other.`}"`
        + ` data-on:click="${attr(post({ op: 'join', col: a }))}">${on ? '🔗 connected' : '🔗'}</button></li>`
    );
  };
  return (
    `<div id="columns-menu" data-testid="columns-menu-host">`
      + `<div class="dlg-overlay" data-on:click="${attr(CLOSE)}"></div>`
      + `<div class="colm" data-testid="columns-menu">`
        + `<div class="colm-head">Columns of ${KIND_NAMES[kind]} rows${closeCross('columns-close', CLOSE)}</div>`
        + `<p class="colm-hint">Drag a column onto another to put it before that one. The link joins two neighbours into one column.</p>`
        + `<ol class="colm-list${grouped.size ? ' grouped' : ''}">`
          + layout.order.map((column, at) => (at ? link(layout.order[at - 1]!, column) : '') + item(column)).join('')
          + `<li class="colm-end" data-testid="columns-end" data-on:dragover="evt.preventDefault()" data-on:drop="${attr(dropBefore(''))}">drop here to put it last</li>`
        + `</ol>`
      + `</div>`
    + `</div>`
  );
}

export const COLUMNS_MENU_CSS = `
        .colm { position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:300;max-height:88vh;overflow-y:auto;box-sizing:border-box;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:12px 16px;min-width:280px;color:#e6edf3; }
        .colm-head { display:flex;justify-content:space-between;align-items:center;gap:16px;font-weight:600;margin-bottom:4px; }
        .colm-hint { color:#8b949e;font-size:11px;margin:0 0 8px;max-width:300px; }
        .colm-list { list-style:none;margin:0;padding:0; }
        .colm-item { display:flex;align-items:center;gap:8px;padding:4px 6px;border:1px solid #30363d;border-radius:4px;background:#0d1117;cursor:grab; }
        .colm-item.off label { color:#8b949e; }
        .colm-item label { cursor:pointer;flex:1; }
        .colm-grip { color:#484f58;letter-spacing:-2px; }
        .colm-link { display:flex;justify-content:center;padding:1px 0; }
        .colm-join { font:inherit;font-size:11px;cursor:pointer;background:none;border:1px dashed transparent;border-radius:10px;color:#484f58;padding:0 8px; }
        .colm-join:hover { color:#8b949e;border-color:#30363d; }
        .colm-join.on { color:#58a6ff;border:1px solid #1f6feb;background:#0c2d6b; }
        .colm-end { color:#484f58;font-size:11px;text-align:center;padding:6px;margin-top:4px;border:1px dashed #30363d;border-radius:4px; }`;
