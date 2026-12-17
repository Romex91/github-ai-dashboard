// Which columns each kind of row shows, in what order, and which neighbours
// are drawn as one column — as ONE data directory wants it, set from a row's
// right-click menu. A setting, so it is synced through the settings gist
// (settings-sync.ts) and every machine lays its rows out the same way.
import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';
import { DEFAULT_COLUMN_LAYOUTS, ROW_COLUMNS, ROW_KINDS, type ColumnLayout, type ColumnLayouts, type RowKind } from '../../shared/types.ts';

/** The pull request layout every data directory had before the Pull request column: each column on its own. */
const OLD_PR_DEFAULT = JSON.stringify({ order: ['repo-col', 'title-col', 'branch-col', 'status-col', 'ci-col', 'days-col'], hidden: [], joined: [] });

/** Pairs that are still neighbours in `order`: moving a column away from its partner lets go of the pair. */
const neighbours = (order: string[], joined: [string, string][]): [string, string][] =>
  joined.filter(([a, b]) => order.indexOf(a) >= 0 && order.indexOf(b) === order.indexOf(a) + 1);

/**
 * A kind's layout from whatever was saved: columns it does not have are left
 * out, columns it has and the file does not name come back at their first
 * place, and a pair that is no longer two neighbours is dropped. So a file from
 * another machine, or from before a column existed, still lays out every column.
 */
function normal(kind: RowKind, given: Partial<ColumnLayout> | undefined): ColumnLayout {
  // A kind nobody laid out yet starts from its default layout. Every change saves all kinds, so a pull
  // request layout saved exactly as the old untouched default was never laid out by anyone either.
  const untouched = !given || (kind === 'Pr' && JSON.stringify(given) === OLD_PR_DEFAULT);
  const saved = untouched ? DEFAULT_COLUMN_LAYOUTS[kind] : given;
  const columns = ROW_COLUMNS[kind];
  const order = [...new Set((saved?.order ?? []).filter((column) => columns.includes(column)))];
  for (const column of columns) {
    if (order.includes(column)) continue;
    // After the column it follows by default, or first.
    const before = columns.slice(0, columns.indexOf(column)).reverse().find((other) => order.includes(other));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, column);
  }
  const hidden = [...new Set((saved?.hidden ?? []).filter((column) => columns.includes(column)))];
  const joined = neighbours(order, (saved?.joined ?? []).filter((pair): pair is [string, string] => Array.isArray(pair) && pair.length === 2));
  // A table with no column left has no heading to right-click to bring one back.
  return { order, hidden: hidden.length === columns.length ? [] : hidden, joined };
}

export class ColumnLayoutStore {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'column-layout.json'); }

  all(): ColumnLayouts {
    const saved = readJson<Partial<Record<string, Partial<ColumnLayout>>>>(this.file, {});
    return Object.fromEntries(ROW_KINDS.map((kind) => [kind, normal(kind, saved[kind])])) as ColumnLayouts;
  }

  private change(kind: string, column: string, edit: (layout: ColumnLayout) => void): void {
    if (!(ROW_KINDS as readonly string[]).includes(kind)) throw new Error(`Not a kind of row: ${kind}`);
    if (!ROW_COLUMNS[kind as RowKind].includes(column)) throw new Error(`A ${kind} row has no column ${column}.`);
    const all = this.all();
    edit(all[kind as RowKind]);
    all[kind as RowKind] = normal(kind as RowKind, all[kind as RowKind]);
    writeJson(this.file, all);
  }

  /** Show a column, or stop showing it. The last one shown stays. */
  toggle(kind: string, column: string): void {
    this.change(kind, column, (layout) => {
      if (layout.hidden.includes(column)) layout.hidden = layout.hidden.filter((other) => other !== column);
      else if (layout.order.length - layout.hidden.length > 1) layout.hidden.push(column);
    });
  }

  /** Put a column before another one, or last (`before` ''). A pair it leaves or splits is let go of. */
  move(kind: string, column: string, before: string): void {
    this.change(kind, column, (layout) => {
      if (column === before) return;
      layout.order = layout.order.filter((other) => other !== column);
      const at = before ? layout.order.indexOf(before) : layout.order.length;
      if (at < 0) throw new Error(`A ${kind} row has no column ${before}.`);
      layout.order.splice(at, 0, column);
      layout.joined = neighbours(layout.order, layout.joined);
    });
  }

  /** Draw a column and the next one as one column, or two again. */
  join(kind: string, column: string): void {
    this.change(kind, column, (layout) => {
      const next = layout.order[layout.order.indexOf(column) + 1];
      if (!next) throw new Error(`${column} is the last column of a ${kind} row: there is nothing after it to connect.`);
      const had = layout.joined.some(([a, b]) => a === column && b === next);
      layout.joined = had ? layout.joined.filter(([a]) => a !== column) : [...layout.joined, [column, next]];
    });
  }
}
