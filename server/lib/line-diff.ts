// Line diffs of two texts, by the longest common run of lines: the skills
// dialog's file diffs (skill-sync.ts), and what a resumed in-depth judge is told
// changed since its last answer (deep-judge.ts).
import type { DiffLine } from '../../shared/types.ts';

/** Lines of unchanged text shown around a change. */
const CONTEXT = 3;
/** Above this many line pairs a diff is not computed: the table would not fit in memory. */
const DIFF_BUDGET = 4_000_000;

// A final newline ends the last line; it does not start an empty one.
export const lines = (text: string): string[] => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));

/** How `from` turns into `to`, line by line, every line; null when the two are too long to compare. */
export function fullDiff(from: string, to: string): DiffLine[] | null {
  const a = lines(from);
  const b = lines(to);
  if (a.length * b.length > DIFF_BUDGET) return null;
  // lcs[i][j]: the longest common run of lines between a[i..] and b[j..].
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const all: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { all.push({ kind: ' ', text: a[i]! }); i++; j++; }
    else if (j < b.length && (i === a.length || lcs[i]![j + 1]! > lcs[i + 1]![j]!)) { all.push({ kind: '+', text: b[j]! }); j++; }
    else { all.push({ kind: '-', text: a[i]! }); i++; }
  }
  return all;
}

/** How `from` turns into `to`, line by line, with only the changes and a little around them. */
export function lineDiff(from: string, to: string): DiffLine[] | null {
  const all = fullDiff(from, to);
  if (!all) return null;
  const near = all.map((_, at) => all.slice(Math.max(0, at - CONTEXT), at + CONTEXT + 1).some((line) => line.kind !== ' '));
  const shown: DiffLine[] = [];
  all.forEach((line, at) => {
    if (near[at]) shown.push(line);
    // A run of unchanged lines far from any change is one gap, which says how
    // many it stands for — so the reader of the diff can still number the lines.
    else if (at === 0 || near[at - 1]) shown.push({ kind: '@', text: String(near.indexOf(true, at) < 0 ? all.length - at : near.indexOf(true, at) - at) });
  });
  return shown;
}
