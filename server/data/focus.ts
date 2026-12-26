// The projects the user is told about: the dashboard's rows, Pending Decisions,
// its count and the voice leave out a project the user unchecked. Every project is
// watched until unchecked, a new one too, so what is kept is the unchecked
// ones, in `data/focus.json`; "watch all" empties it.
import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';

const PATH = join(import.meta.dirname, '../../data/focus.json');

export class Focus {
  private ignored = new Set(readJson<{ ignored: string[] }>(PATH, { ignored: [] }).ignored.map((repo) => repo.toLowerCase()));

  /** Whether the user is told about `repo` (`owner/name`, in any case: GitHub's rows and a checkout's remote may differ in it). */
  watches(repo: string): boolean {
    return !this.ignored.has(repo.toLowerCase());
  }

  /** Every project is watched: nothing was unchecked. */
  get all(): boolean {
    return !this.ignored.size;
  }

  set(repo: string, on: boolean): void {
    if (on) this.ignored.delete(repo.toLowerCase()); else this.ignored.add(repo.toLowerCase());
    this.save();
  }

  /** Uncheck every one of `repos`: the user then checks the few to be told about. */
  ignoreAll(repos: string[]): void {
    for (const repo of repos) this.ignored.add(repo.toLowerCase());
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
