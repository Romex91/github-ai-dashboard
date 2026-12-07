import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';
import type { DashItem, HiddenCheckout } from '../../shared/types.ts';

/**
 * Checkouts the user hid from the Checkouts tab (its row's `hide`), by their
 * checkout id — `<machine>:<path>` (shared/types.ts checkoutId), so the list
 * means the same on every dashboard it is synced to. Unlike an ignored path piece (ignored-checkouts.ts) a hidden
 * checkout is still walked and read — its terminals, statuses and TODO go on —
 * it is only not listed. The tray's Settings lists them, each with `unhide`.
 */
export class HiddenCheckouts {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'hidden-checkouts.json'); }

  list(): string[] {
    return readJson<{ paths: string[] }>(this.file, { paths: [] }).paths;
  }

  hide(id: string): void {
    writeJson(this.file, { paths: [...new Set([...this.list(), id])] });
  }

  unhide(id: string): void {
    writeJson(this.file, { paths: this.list().filter((path) => path !== id) });
  }

  /**
   * The checkouts to list, and the hidden ones as Settings names them: by repo
   * and path while the checkout is there, by its address once it is gone — so
   * a hidden checkout that went away can still be let go of. `idOf` names a
   * row's checkout as the list does.
   */
  split(rows: DashItem[], idOf: (addr: string) => string): { shown: DashItem[]; hidden: HiddenCheckout[] } {
    const ids = new Set(this.list());
    const byId = new Map(rows.map((row) => [idOf(row._checkoutPath ?? ''), row]));
    return {
      shown: rows.filter((row) => !ids.has(idOf(row._checkoutPath ?? ''))),
      hidden: [...ids].map((id) => {
        const row = byId.get(id);
        return { id, label: row ? `${row.repo.split('/').pop()} — ${row._checkoutDisplayPath ?? id}` : `${id} (not found now)` };
      }),
    };
  }
}
