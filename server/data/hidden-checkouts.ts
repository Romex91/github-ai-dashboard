import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';
import type { DashItem, HiddenCheckout } from '../../shared/types.ts';

/**
 * Checkouts the user hid from the Checkouts tab (its row's `hide`), by their
 * clone address. Unlike an ignored path piece (ignored-checkouts.ts) a hidden
 * checkout is still walked and read — its terminals, statuses and TODO go on —
 * it is only not listed. The tray's Settings lists them, each with `unhide`.
 */
export class HiddenCheckouts {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'hidden-checkouts.json'); }

  list(): string[] {
    return readJson<{ paths: string[] }>(this.file, { paths: [] }).paths;
  }

  hide(addr: string): void {
    writeJson(this.file, { paths: [...new Set([...this.list(), addr])] });
  }

  unhide(addr: string): void {
    writeJson(this.file, { paths: this.list().filter((path) => path !== addr) });
  }

  /**
   * The checkouts to list, and the hidden ones as Settings names them: by repo
   * and path while the checkout is there, by its address once it is gone — so
   * a hidden checkout that went away can still be let go of.
   */
  split(rows: DashItem[]): { shown: DashItem[]; hidden: HiddenCheckout[] } {
    const paths = new Set(this.list());
    const byPath = new Map(rows.map((row) => [row._checkoutPath, row]));
    return {
      shown: rows.filter((row) => !paths.has(row._checkoutPath ?? '')),
      hidden: [...paths].map((addr) => {
        const row = byPath.get(addr);
        return { addr, label: row ? `${row.repo.split('/').pop()} — ${row._checkoutDisplayPath ?? addr}` : `${addr} (not found now)` };
      }),
    };
  }
}
