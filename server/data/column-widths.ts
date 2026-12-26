// How wide the columns of the dashboard's tables are, as ONE data directory
// wants them: a share of the table's width per column, per table, set by
// dragging a column heading's edge. A setting, so it is synced through the
// settings gist (settings-sync.ts) and another machine shows the same widths.
import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';
import type { ColumnWidthMap } from '../../shared/types.ts';

/** A table is named by its sort key, a column by its class. Nothing else reaches the page's stylesheet. */
const TABLE = /^[A-Za-z]{1,40}$/;
const COLUMN = /^[a-z]{1,20}-col$/;
const MIN = 0.1;
const MAX = 95;

const valid = (table: string, column: string, percent: number): boolean =>
  TABLE.test(table) && COLUMN.test(column) && Number.isFinite(percent) && percent >= MIN && percent <= MAX;

export class ColumnWidths {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'column-widths.json'); }

  /**
   * Every width set, by table and column. What a file from another machine
   * holds that could not have been written here is left out, not trusted.
   */
  all(): ColumnWidthMap {
    const saved = readJson<ColumnWidthMap>(this.file, {});
    const kept: ColumnWidthMap = {};
    for (const [table, columns] of Object.entries(saved)) {
      for (const [column, percent] of Object.entries(columns)) {
        if (valid(table, column, percent)) (kept[table] ??= {})[column] = percent;
      }
    }
    return kept;
  }

  /** A drag ended: these columns of `table` are now this wide, in percent of the table. */
  set(table: string, widths: Record<string, number>): void {
    const all = this.all();
    for (const [column, percent] of Object.entries(widths)) {
      if (!valid(table, column, percent)) throw new Error(`Not a column width: ${table} ${column} ${percent}% (a column takes ${MIN}–${MAX}% of its table).`);
      (all[table] ??= {})[column] = Math.round(percent * 10) / 10;
    }
    writeJson(this.file, all);
  }
}
