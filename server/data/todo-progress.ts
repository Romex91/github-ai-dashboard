// What has been done on the TODO panel: per subject of the in-depth judge (a
// PR, or a checkout without one), the checklist items that were finished —
// ticked by the user, or found finished by the judge — the items added to the
// default checklist — by the user, or by the judge — and when the user last
// asked for the subject to be looked at again.
//
// Saved in data/todo-progress.json, so a restart does not bring back a step
// that was ticked off, and does not ask opus again what was just asked.
import { readJson, writeJson } from '../lib/json-file.ts';
import type { DoneStep } from '../../shared/types.ts';

/** An item added to a subject's checklist, after the default ones. */
interface Added {
  title: string;
  /** True when an AI added it — the in-depth judge or an agent; false when the user did. */
  auto: boolean;
  /** The item it goes before, as titled when it was added; '' or none: at the end. */
  before?: string;
}

interface Saved {
  done: Record<string, DoneStep[]>;
  asked: Record<string, number>;
  added: Record<string, Added[]>;
  /** Items I renamed on a subject's checklist: the title it came with (a default or an added one), and the title I gave it. */
  renamed: Record<string, Record<string, string>>;
  /** Items taken off a subject's checklist, default ones included. */
  removed: Record<string, string[]>;
  /** The renames (`rename:<title it came with>`) and removals (`remove:<title>`) the judge made: its own answer, so not what makes it ask again. */
  judged: Record<string, string[]>;
  /** Items I unticked: open until I tick them again, whatever the AI says. */
  reopened: Record<string, string[]>;
}

export class TodoProgress {
  private readonly file: string;
  private saved: Saved;

  constructor(file: string) {
    this.file = file;
    // A file saved before checklists existed has no `added`, nor `removed`.
    this.saved = { done: {}, asked: {}, added: {}, removed: {}, renamed: {}, judged: {}, reopened: {}, ...readJson<Partial<Saved>>(file, {}) };
  }

  /** The steps finished for `subject`, the latest first. */
  done(subject: string): DoneStep[] {
    return this.saved.done[subject] ?? [];
  }

  /** `title` is finished. `auto`: the judge found it so; otherwise the user ticked it. */
  markDone(subject: string, title: string, auto: boolean): void {
    if (this.done(subject).some((step) => step.title === title)) return;
    const reopened = this.saved.reopened[subject] ?? [];
    // I unticked it: the AI does not tick it again, only I do.
    if (auto && reopened.includes(title)) return;
    this.saved.reopened[subject] = reopened.filter((each) => each !== title);
    this.saved.done[subject] = [{ title, at: Date.now(), auto }, ...this.done(subject)];
    writeJson(this.file, this.saved);
  }

  /** I unticked `title`: open again, and the AI may not tick it until I do. */
  markUndone(subject: string, title: string): void {
    if (!this.done(subject).some((step) => step.title === title)) throw new Error(`"${title}" is not ticked. Reload the page.`);
    this.saved.done[subject] = this.done(subject).filter((step) => step.title !== title);
    this.saved.reopened[subject] = [...(this.saved.reopened[subject] ?? []), title];
    writeJson(this.file, this.saved);
  }

  /** The items added to `subject`'s checklist, in the order they were added. */
  addedBy(subject: string, title: string): 'me' | 'judge' | null {
    // Renamed before an added item took its new title itself: found by the title it came with.
    const item = (this.saved.added[subject] ?? []).find((each) => (this.renamed(subject)[each.title] ?? each.title) === title);
    return item ? (item.auto ? 'judge' : 'me') : null;
  }

  added(subject: string): string[] {
    return (this.saved.added[subject] ?? []).map((item) => item.title);
  }

  /** The item `title` was added before, if any: '' when it joined the end. */
  before(subject: string, title: string): string {
    return (this.saved.added[subject] ?? []).find((item) => item.title === title)?.before ?? '';
  }

  /** `title` joins `subject`'s checklist, before the item `before` ('': at the end). `auto`: an AI added it, the judge or an agent; otherwise the user did. */
  add(subject: string, title: string, auto: boolean, before = ''): void {
    // The judge never brings back an item I took off; I may, and then it is no longer taken off.
    if (this.removed(subject).includes(title)) {
      if (auto) return;
      this.saved.removed[subject] = this.removed(subject).filter((each) => each !== title);
    }
    const known = this.saved.added[subject]?.find((item) => item.title === title);
    // I asked for an item an AI added: it is mine now, and the judge keeps it.
    if (known) { if (!auto) known.auto = false; writeJson(this.file, this.saved); return; }
    this.saved.added[subject] = [...(this.saved.added[subject] ?? []), { title, auto, ...(before && { before }) }];
    writeJson(this.file, this.saved);
  }

  /** What I renamed on `subject`'s checklist: the title an item came with, to the title it has now. */
  renamed(subject: string): Record<string, string> {
    return this.saved.renamed[subject] ?? {};
  }

  /** The item now titled `from` on `subject`'s checklist is titled `to`: a second rename follows the first. */
  rename(subject: string, from: string, to: string, auto = false): void {
    // An added item takes the new title itself: it stays its owner's, and its old title is free again.
    const added = this.saved.added[subject]?.find((item) => item.title === from);
    for (const item of this.saved.added[subject] ?? []) if (item.before === from) item.before = to;
    // Unticked by me stays so under its new title.
    if (this.saved.reopened[subject]) this.saved.reopened[subject] = this.saved.reopened[subject].map((title) => (title === from ? to : title));
    if (added) {
      Object.assign(added, { title: to, auto: added.auto && auto });
      writeJson(this.file, this.saved);
      return;
    }
    const map = this.renamed(subject);
    const origin = Object.keys(map).find((key) => map[key] === from) ?? from;
    this.saved.renamed[subject] = { ...map, [origin]: to };
    this.judge(subject, `rename:${origin}`, auto);
    writeJson(this.file, this.saved);
  }

  /** Note whether the judge made the change `key`: a later change by someone else makes it theirs. */
  private judge(subject: string, key: string, auto: boolean): void {
    const rest = (this.saved.judged[subject] ?? []).filter((each) => each !== key);
    this.saved.judged[subject] = auto ? [...rest, key] : rest;
  }

  /** The items taken off `subject`'s checklist. */
  removed(subject: string): string[] {
    return this.saved.removed[subject] ?? [];
  }

  /** `title` is taken off `subject`'s checklist, for good. */
  remove(subject: string, title: string, auto = false): void {
    this.saved.removed[subject] = [...this.removed(subject), title];
    this.judge(subject, `remove:${title}`, auto);
    writeJson(this.file, this.saved);
  }

  /** The user asked for `subject` to be looked at again, now. */
  ask(subject: string): void {
    this.saved.asked[subject] = Date.now();
    writeJson(this.file, this.saved);
  }

  /**
   * What makes the next question to the judge a NEW one: the items the user
   * ticked or added, and the last time they asked. Not what the judge itself
   * ticked or added — that was its answer, and asking again because of it would loop.
   */
  stamp(subject: string): string {
    return JSON.stringify([
      this.done(subject).filter((step) => !step.auto).map((step) => step.title),
      (this.saved.added[subject] ?? []).filter((item) => !item.auto).map((item) => item.title),
      this.removed(subject).filter((title) => !this.judgedIt(subject, `remove:${title}`)),
      Object.entries(this.renamed(subject)).filter(([origin]) => !this.judgedIt(subject, `rename:${origin}`)),
      this.saved.asked[subject] ?? 0,
    ]);
  }

  private judgedIt(subject: string, key: string): boolean {
    return (this.saved.judged[subject] ?? []).includes(key);
  }

  /** Every kind of change, by subject. */
  private maps(): Record<string, unknown>[] {
    return [this.saved.done, this.saved.asked, this.saved.added, this.saved.removed, this.saved.renamed, this.saved.judged, this.saved.reopened];
  }

  /** Whether anything is saved about `subject`'s checklist. */
  knows(subject: string): boolean {
    return this.maps().some((map) => subject in map);
  }

  /** Forget everything about one subject: its checklist starts again from the default items. */
  forget(subject: string): void {
    for (const map of this.maps()) delete map[subject];
    writeJson(this.file, this.saved);
  }

  /** Forget subjects that are no longer judged. */
  keep(subjects: Set<string>): void {
    const all = this.maps();
    const count = () => all.reduce((sum, map) => sum + Object.keys(map).length, 0);
    const before = count();
    for (const map of all) for (const key of Object.keys(map)) if (!subjects.has(key)) delete map[key];
    if (before !== count()) writeJson(this.file, this.saved);
  }
}
