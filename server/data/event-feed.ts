// The event feed: what happened to the rows, worth telling a person.
//
// Every verdict the service lands is compared here with the row's previous
// one, and the differences that matter — each new comment, CI going red or green,
// a row arriving, a status changing colour — become DashEvents. The tray
// window lists them and the tray app turns them into desktop notifications.
//
// Both the events and the "previous verdict" of every row are saved in
// data/events.json: a restart keeps the feed, and still notices what changed
// while the server was down.
//
// EVERY kind is recorded, always. Which kinds a reader is shown is that
// reader's data directory's setting (event-settings.ts), applied on the way
// out — so switching a kind back on brings its history with it.
import { readJson, writeJson } from '../lib/json-file.ts';
import type { AiVerdict, CiState, DashEvent, DashEventKind, DashItem, ReadMark } from '../../shared/types.ts';

/** How many events are held. A reader that was away for longer has the dashboard. */
const EVENTS_KEPT = 200;
/** A row not judged for this long is forgotten; if it comes back it is compared with nothing, which announces nothing. */
const BASELINE_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What a row's previous verdict said — what the next one is compared with. */
interface Baseline {
  statusClass: string;
  lastCommentAt: string | null;
  updatedAt: string;
  ci: CiState;
  /** When that verdict was reached, in ms. */
  at: number;
}

interface Saved {
  baselines: Record<string, Baseline>;
  events: DashEvent[];
}

export class EventFeed {
  private readonly file: string;
  /**
   * By rowKey, and NOT pruned with the service's rows, on purpose: a verdict is
   * dropped the moment its row moves on, and a thread that went quiet leaves
   * the lists — both exactly when the next verdict needs something to be
   * compared with.
   */
  private baselines = new Map<string, Baseline>();
  /** Rows that turned up through someone else's action and have not been judged yet. */
  private arrivals = new Set<string>();
  /** Oldest first. */
  private events: DashEvent[] = [];

  constructor(file: string) {
    this.file = file;
    const saved = readJson<Saved>(file, { baselines: {}, events: [] });
    const cutoff = Date.now() - BASELINE_KEPT_MS;
    for (const [key, baseline] of Object.entries(saved.baselines)) if (baseline.at > cutoff) this.baselines.set(key, baseline);
    // An event saved before there was a read mark is unread; one saved before comments carried their text has none.
    this.events = saved.events.map((event) => ({ ...event, read: event.read ?? false, body: event.body ?? '' }));
  }

  private save(): void {
    writeJson(this.file, { baselines: Object.fromEntries(this.baselines), events: this.events } satisfies Saved);
  }

  /** A row arrived. It is announced once judged, so the event can say what the row is about. */
  arrived(key: string): void {
    this.arrivals.add(key);
  }

  /** Drop the arrivals that left again before they were judged. */
  keepArrivals(present: Set<string>): void {
    for (const key of this.arrivals) if (!present.has(key)) this.arrivals.delete(key);
  }

  /**
   * A verdict just landed on `row`: record what changed since its last one.
   * Every new comment is an event of its own, and a CI change is another, so
   * one verdict can yield several. `me` is my GitHub login — my own comments are not news.
   */
  note(key: string, row: DashItem, ai: AiVerdict, me: string): void {
    // A checkout row repeats a PR that has a row of its own.
    if (row.section === 'checkout') return;
    const before = this.baselines.get(key);
    const now: Baseline = { statusClass: ai.statusClass, lastCommentAt: ai.lastCommentAt, updatedAt: ai.updatedAt, ci: ai.ci, at: ai.at };
    this.baselines.set(key, now);
    const arrived = this.arrivals.delete(key);
    // Judged trivial: the page hides this row, so nothing about it is announced.
    const found = ai.autoArchive ? [] : this.changes(before, arrived, row, ai, me);
    const moved = !before || before.statusClass !== now.statusClass || before.lastCommentAt !== now.lastCommentAt
      || before.updatedAt !== now.updatedAt || before.ci !== now.ci;
    for (const change of found) {
      this.events.push({
        // Rises with the clock, so a reader can start from "now" without asking what the last id was.
        id: Math.max(Date.now(), (this.events.at(-1)?.id ?? 0) + 1),
        at: Date.now(),
        section: row.section,
        repo: row.repo,
        number: row.number,
        title: row.title,
        url: row.html_url,
        statusText: ai.statusText,
        by: null,
        body: '',
        checks: [],
        read: false,
        ...change,
      });
    }
    if (this.events.length > EVENTS_KEPT) this.events.splice(0, this.events.length - EVENTS_KEPT);
    // An unchanged row is re-judged every hour; saving its new `at` once a day is enough to keep it from expiring.
    if (found.length || moved || now.at - before.at > DAY_MS) this.save();
  }

  private changes(before: Baseline | undefined, arrived: boolean, row: DashItem, ai: AiVerdict, me: string): (Partial<DashEvent> & { kind: DashEventKind })[] {
    const found: (Partial<DashEvent> & { kind: DashEventKind })[] = [];
    if (arrived) found.push({ kind: 'new' });
    // Everything else is a difference, and needs something to differ from.
    if (!before) return found;
    for (const stamp of ai.commentStamps) {
      if (stamp.at > (before.lastCommentAt ?? '') && stamp.by !== me) found.push({ kind: 'comment', by: stamp.by, body: stamp.body, url: stamp.url ?? row.html_url });
    }
    // CI on someone else's PR is its author's news.
    if (row.section === 'mine' && before.ci !== ai.ci) {
      if (ai.ci === 'failing') found.push({ kind: 'ci-failed', checks: ai.failing.map((check) => check.name || check.context || '').filter(Boolean) });
      // From `none` it is a PR's first checks appearing already green — not a turn of events.
      if (ai.ci === 'passing' && before.ci !== 'none') found.push({ kind: 'ci-passed' });
    }
    // The catch-all, and only when the row itself moved: the same row re-judged
    // tomorrow is a new prompt (it quotes the day count), and claude can colour
    // it differently with nothing having happened.
    if (!found.length && before.statusClass !== ai.statusClass && before.updatedAt !== ai.updatedAt) found.push({ kind: 'status' });
    return found;
  }

  /**
   * Mark as read: one event, or all of them up to the newest the page showed.
   * A read event stays held like any other — it only moves from the
   * notifications to the old ones.
   */
  markRead(mark: ReadMark): void {
    for (const event of this.events) {
      if ('id' in mark ? event.id === mark.id : event.id <= mark.upTo) event.read = true;
    }
    this.save();
  }

  /** The events after `id` whose kind is one of `kinds`, oldest first. */
  since(id: number, kinds: DashEventKind[]): DashEvent[] {
    return this.events.filter((event) => event.id > id && kinds.includes(event.kind));
  }
}
