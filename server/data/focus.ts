// The projects the user is told about: Pending Decisions, its count and the
// voice leave out a checkout of a project the user unchecked. Every project is
// watched until unchecked, a new one too, so what is kept is the unchecked
// ones, in `data/focus.json`; "watch all" empties it.
import { readJson, writeJson } from '../lib/json-file.ts';

const PATH = new URL('../../data/focus.json', import.meta.url).pathname;

export class Focus {
  private ignored = new Set(readJson<{ ignored: string[] }>(PATH, { ignored: [] }).ignored);

  /** Whether the user is told about the checkouts of `repo` (`owner/name`). */
  watches(repo: string): boolean {
    return !this.ignored.has(repo);
  }

  /** Every project is watched: nothing was unchecked. */
  get all(): boolean {
    return !this.ignored.size;
  }

  set(repo: string, on: boolean): void {
    if (on) this.ignored.delete(repo); else this.ignored.add(repo);
    this.save();
  }

  /** Uncheck every one of `repos`: the user then checks the few to be told about. */
  ignoreAll(repos: string[]): void {
    for (const repo of repos) this.ignored.add(repo);
    this.save();
  }

  watchAll(): void {
    this.ignored.clear();
    this.save();
  }

  private save(): void {
    writeJson(PATH, { ignored: [...this.ignored].sort() });
  }
}
