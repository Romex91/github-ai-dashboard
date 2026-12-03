import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';

/**
 * Pieces of a clone's path that keep it from being offered for a review
 * checkout (the "checkout to" box on a review request's TODO): a clone kept
 * for something else, such as the control side of an A/B setup. It stays on
 * the dashboard; it is only never picked. Empty until the user types some.
 * Read from its file on every call, like TodoOrder: an A/B run has a directory of its own.
 */
export class ReviewIgnore {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'review-checkout-ignore.json'); }

  substrings(): string[] {
    return readJson<{ substrings: string[] }>(this.file, { substrings: [] }).substrings;
  }

  /** What the Settings field holds: comma-separated, blanks dropped. */
  set(typed: string): void {
    writeJson(this.file, { substrings: [...new Set(typed.split(',').map((piece) => piece.trim()).filter(Boolean))] });
  }
}
