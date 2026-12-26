import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';
import { ignoreCheckouts } from './repo-scan.ts';

/** The commas outside a regex's brackets, and not after a backslash, part the pieces. */
function splitPieces(typed: string): string[] {
  const pieces = [''];
  let open = 0, inClass = false;
  for (const [char] of typed.matchAll(/\\.|[^]/g)) {
    if (inClass) inClass = char !== ']';
    else if (char === '[') inClass = true;
    else if (char === '(' || char === '{') open++;
    else if (char === ')' || char === '}') open--;
    if (char === ',' && !inClass && open <= 0) pieces.push('');
    else pieces[pieces.length - 1] += char;
  }
  return pieces;
}

/**
 * Pieces of a path, or regexes, that keep a checkout from the dashboard altogether, typed in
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

  /** What the Settings field holds: comma-separated, blanks dropped. A comma of a regex (`{1,3}`, `[,]`, `(a,b)`, `\,`) separates nothing. */
  set(typed: string): string[] {
    const pieces = [...new Set(splitPieces(typed).map((piece) => piece.trim()).filter(Boolean))];
    // Refused before it is saved: a saved piece it refuses stops the dashboard at its next start.
    ignoreCheckouts(pieces);
    writeJson(this.file, { pieces });
    return pieces;
  }
}
