import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';

/**
 * Pieces of a path that keep a checkout from the dashboard altogether, typed in
 * the tray's Settings: such as the control side of an A/B setup. A checkout
 * whose path holds one is never walked into, listed or read, here or on an ssh
 * host — the same as one named "ignored-by-dashboard" (repo-scan.ts). Empty
 * until the user types some.
 */
export class IgnoredCheckouts {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'ignored-checkouts.json'); }

  pieces(): string[] {
    return readJson<{ pieces: string[] }>(this.file, { pieces: [] }).pieces;
  }

  /** What the Settings field holds: comma-separated, blanks dropped. */
  set(typed: string): string[] {
    const pieces = [...new Set(typed.split(',').map((piece) => piece.trim()).filter(Boolean))];
    writeJson(this.file, { pieces });
    return pieces;
  }
}
