// What has been done on the TODO panel: per subject of the in-depth judge (a
// PR, or a checkout without one), the steps that were finished — ticked by the
// user, or found finished by the judge — and when the user last asked for the
// subject to be looked at again.
//
// Saved in data/todo-progress.json, so a restart does not bring back a step
// that was ticked off, and does not ask opus again what was just asked.
import { readJson, writeJson } from '../lib/json-file.ts';
import type { DoneStep } from '../../shared/types.ts';

/** How many finished steps are remembered per subject: enough to tell the judge what not to offer again. */
const KEPT = 12;

interface Saved {
  done: Record<string, DoneStep[]>;
  asked: Record<string, number>;
}

export class TodoProgress {
  private readonly file: string;
  private saved: Saved;

  constructor(file: string) {
    this.file = file;
    this.saved = readJson<Saved>(file, { done: {}, asked: {} });
  }

  /** The steps finished for `subject`, the latest first. */
  done(subject: string): DoneStep[] {
    return this.saved.done[subject] ?? [];
  }

  /** `title` is finished. `auto`: the judge found it so; otherwise the user ticked it. */
  markDone(subject: string, title: string, auto: boolean): void {
    if (this.done(subject).some((step) => step.title === title)) return;
    this.saved.done[subject] = [{ title, at: Date.now(), auto }, ...this.done(subject)].slice(0, KEPT);
    writeJson(this.file, this.saved);
  }

  /** The user asked for `subject` to be looked at again, now. */
  ask(subject: string): void {
    this.saved.asked[subject] = Date.now();
    writeJson(this.file, this.saved);
  }

  /**
   * What makes the next question to the judge a NEW one: the steps the user
   * ticked, and the last time they asked. Not the steps the judge itself found
   * finished — that was its answer, and asking again because of it would loop.
   */
  stamp(subject: string): string {
    return JSON.stringify([this.done(subject).filter((step) => !step.auto).map((step) => step.title), this.saved.asked[subject] ?? 0]);
  }

  /** Forget subjects that are no longer judged. */
  keep(subjects: Set<string>): void {
    const before = Object.keys(this.saved.done).length + Object.keys(this.saved.asked).length;
    for (const key of Object.keys(this.saved.done)) if (!subjects.has(key)) delete this.saved.done[key];
    for (const key of Object.keys(this.saved.asked)) if (!subjects.has(key)) delete this.saved.asked[key];
    if (before !== Object.keys(this.saved.done).length + Object.keys(this.saved.asked).length) writeJson(this.file, this.saved);
  }
}
