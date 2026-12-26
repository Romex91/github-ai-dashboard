import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';

/**
 * Whether a decision page's "Other decisions" shows those of every checkout, or of its own only: as last set.
 * Kept here, not by the browser, for the reason in player-settings.ts.
 */
export class DecisionsShown {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'decisions-shown.json'); }

  all(): boolean {
    return readJson<{ all: boolean }>(this.file, { all: false }).all;
  }

  set(all: unknown): void {
    if (typeof all !== 'boolean') throw new Error(`Not a choice of decisions to show: ${all}.`);
    writeJson(this.file, { all });
  }
}
