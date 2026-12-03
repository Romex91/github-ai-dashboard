// The event feed: what happened to the rows, worth telling a person.
//
// Every verdict the service lands is compared here with the row's previous
// one, and the differences that matter — each new comment, CI going red or green
// on a PR of mine, a row arriving, a PR merged, approved, pushed to — become
// DashEvents. The tray window lists them and the tray app turns them into
// desktop notifications.
//
// A comment, a mention and a review request are first read by an AI
// (event-judge.ts): is the comment worth telling me, why was my review asked
// for. Until it has answered the event is HELD — it has no id yet, so neither
// the list nor the tray app's "everything after N" can see it, and it gets its
// id when it lands. Held events are saved too: a restart asks again.
//
// Both the events and the "previous verdict" of every row are saved in
// data/events.json: a restart keeps the feed, and still notices what changed
// while the server was down.
//
// EVERY kind is recorded, always. Which kinds a reader is shown is that
// reader's data directory's setting (event-settings.ts), applied on the way
// out — so switching a kind back on brings its history with it.
import { readJson, writeJson } from '../lib/json-file.ts';
import { judgeEvent, withoutDiff, type EventData, type EventPrompt } from './event-judge.ts';
import type { AiVerdict, CiState, CommentStamp, DashEvent, DashEventKind, DashItem, EventJudgement, ReadMark, Section } from '../../shared/types.ts';

/** How many events are held. A reader that was away for longer has the dashboard. */
const EVENTS_KEPT = 200;
/** A row not judged for this long is forgotten; if it comes back it is compared with nothing, which announces nothing. */
const BASELINE_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The rows a mention arrives in: their notification is the comment that mentions me. */
const MENTIONS: Section[] = ['mentioned', 'mentioned-issue'];

/** Who I am, for telling my own comments and my mentions apart: my login, and my teams as `org/slug`. */
export interface Me { login: string; teams: string[] }

/** What a row's previous verdict said — what the next one is compared with. */
interface Baseline {
  statusClass: string;
  lastCommentAt: string | null;
  updatedAt: string;
  ci: CiState;
  /** The rest is what a `status` event names. Absent in a baseline saved before they were kept: nothing is named until the next verdict. */
  state?: string;
  headRefOid?: string | null;
  reviewDecision?: string;
  draft?: boolean;
  conflicting?: boolean;
  /** When that verdict was reached, in ms. */
  at: number;
}

/** An event waiting for its AI: what it will say, and what the AI is asked about. */
interface Held {
  event: Omit<DashEvent, 'id'>;
  prompt: EventPrompt;
  data: EventData;
}

interface Saved {
  baselines: Record<string, Baseline>;
  events: DashEvent[];
  held?: Held[];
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
  /** Waiting for the AI, in the order they happened. */
  private held: Held[] = [];

  constructor(file: string) {
    this.file = file;
    const saved = readJson<Saved>(file, { baselines: {}, events: [] });
    const cutoff = Date.now() - BASELINE_KEPT_MS;
    for (const [key, baseline] of Object.entries(saved.baselines)) if (baseline.at > cutoff) this.baselines.set(key, baseline);
    // An event saved before there was a read mark is unread; one saved before comments carried their text has none.
    // Saved before the feed told them apart, and saying nothing: a `status` with no change named ("Status changed"),
    // and a review with no text and no decision — the wrapper of inline comments that are notifications of their own.
    this.events = saved.events.filter((event) => (event.kind !== 'status' || event.changes?.length) && (event.kind !== 'comment' || (event.body ?? '').trim() || event.review))
      .map((event) => ({ ...event, read: event.read ?? false, body: event.body ?? '' }));
    // Asked again: the server stopped before they were answered.
    for (const held of saved.held ?? []) this.ask(held);
  }

  private save(): void {
    writeJson(this.file, { baselines: Object.fromEntries(this.baselines), events: this.events, held: this.held } satisfies Saved);
  }

  /** Give an event its id and put it in the list. */
  private land(event: Omit<DashEvent, 'id'>): void {
    // Rises with the clock, so a reader can start from "now" without asking what the last id was.
    this.events.push({ id: Math.max(Date.now(), (this.events.at(-1)?.id ?? 0) + 1), ...event });
    if (this.events.length > EVENTS_KEPT) this.events.splice(0, this.events.length - EVENTS_KEPT);
  }

  /**
   * Hold an event until its AI answers, then land it with the answer. An AI
   * that fails lands it all the same — shown, marked failed — and the reason
   * goes to the dev console: a notification is never lost to a failed question.
   */
  private ask(held: Held): void {
    this.held.push(held);
    const what = `${held.event.repo}#${held.event.number}`;
    judgeEvent(held.prompt, held.data, what).then(
      (judged) => this.answer(held, judged),
      (err: unknown) => {
        console.error(`Notification about ${what} shown without its AI reading:`, err);
        this.answer(held, { prompt: held.prompt, important: true, text: '', thread: [], failed: true });
      },
    );
  }

  private answer(held: Held, judged: EventJudgement): void {
    this.held = this.held.filter((entry) => entry !== held);
    this.land({ ...held.event, judged, at: Date.now() });
    this.save();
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
   * one verdict can yield several. My own comments are not news.
   */
  note(key: string, row: DashItem, ai: AiVerdict, me: Me): void {
    // A checkout row repeats a PR that has a row of its own.
    if (row.section === 'checkout') return;
    const before = this.baselines.get(key);
    const now: Baseline = {
      statusClass: ai.statusClass, lastCommentAt: ai.lastCommentAt, updatedAt: ai.updatedAt, ci: ai.ci,
      state: row.state, headRefOid: ai.headRefOid, reviewDecision: ai.reviewDecision, draft: ai.draft, conflicting: ai.conflicting, at: ai.at,
    };
    this.baselines.set(key, now);
    const arrived = this.arrivals.delete(key);
    // Judged trivial: the page hides this row, so nothing about it is announced.
    const found = ai.autoArchive ? [] : this.changes(before, arrived, row, ai, me);
    const moved = !before || JSON.stringify({ ...before, at: 0 }) !== JSON.stringify({ ...now, at: 0 });
    // The data an AI reads about this row: what its status judge was shown, without the diff.
    const data = (comment: string): EventData => ({ username: me.login, context: withoutDiff(ai.prContext), comment });
    for (const change of found) {
      const event: Omit<DashEvent, 'id'> = {
        at: Date.now(), section: row.section, repo: row.repo, number: row.number, title: row.title, url: row.html_url,
        statusText: ai.statusText, by: null, body: '', checks: [], read: false, ...change,
      };
      if (event.kind === 'comment') this.ask({ event, prompt: 'commentTriage', data: data(said(event.by, event.url, event.body, event.review)) });
      else if (event.kind === 'new' && row.section === 'review') this.ask({ event, prompt: 'reviewReason', data: data('') });
      else if (event.kind === 'new' && MENTIONS.includes(row.section)) {
        // The mention is the comment that names me, read like any comment; one in the description has no comment to quote.
        const stamp = mentionOf(ai.commentStamps, me);
        if (stamp) Object.assign(event, { by: stamp.by, body: stamp.body, url: stamp.url ?? row.html_url });
        this.ask({ event, prompt: 'commentTriage', data: data(stamp ? said(stamp.by, stamp.url, stamp.body) : `I am mentioned in the description of ${row.repo}#${row.number}, by its author.`) });
      } else this.land(event);
    }
    // An unchanged row is re-judged every hour; saving its new `at` once a day is enough to keep it from expiring.
    if (found.length || moved || now.at - before.at > DAY_MS) this.save();
  }

  private changes(before: Baseline | undefined, arrived: boolean, row: DashItem, ai: AiVerdict, me: Me): (Partial<DashEvent> & { kind: DashEventKind })[] {
    const found: (Partial<DashEvent> & { kind: DashEventKind })[] = [];
    if (arrived) found.push({ kind: 'new' });
    // Everything else is a difference, and needs something to differ from.
    if (!before) return found;
    for (const stamp of ai.commentStamps) {
      // A review that only wraps inline comments says nothing itself: each of those comments is a notification of its own.
      if (stamp.review === 'COMMENTED' && !stamp.body.trim()) continue;
      if (stamp.at > (before.lastCommentAt ?? '') && stamp.by !== me.login) found.push({ kind: 'comment', by: stamp.by, body: stamp.body, url: stamp.url ?? row.html_url, ...(stamp.review && { review: stamp.review }) });
    }
    // CI on someone else's PR is its author's news.
    if (row.section === 'mine' && before.ci !== ai.ci) {
      if (ai.ci === 'failing') found.push({ kind: 'ci-failed', checks: ai.failing.map((check) => check.name || check.context || '').filter(Boolean) });
      // From `none` it is a PR's first checks appearing already green — not a turn of events.
      if (ai.ci === 'passing' && before.ci !== 'none') found.push({ kind: 'ci-passed' });
    }
    // What moved on GitHub, by name. A verdict merely coloured differently is
    // not among them: the same row re-judged tomorrow is a new prompt (it quotes
    // the day count), and the AI can colour it differently with nothing having happened.
    const changes = statusChanges(before, row, ai);
    if (changes.length) found.push({ kind: 'status', changes });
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

  /** One event by its id. */
  event(id: number): DashEvent | undefined {
    return this.events.find((event) => event.id === id);
  }

  /** The events after `id` whose kind is one of `kinds`, oldest first. Held ones are not among them: they have no id yet. */
  since(id: number, kinds: DashEventKind[]): DashEvent[] {
    return this.events.filter((event) => event.id > id && kinds.includes(event.kind));
  }
}

/** A comment as the AI is shown it: who, where, and every word. */
export function said(by: string | null, url: string | undefined, body: string, review?: string): string {
  return `@${by ?? 'unknown'}${review ? ` [review: ${review}]` : ''}${url ? ` (${url})` : ''}:\n${body || '(no text)'}`;
}

/** The newest comment that names me or a team of mine — what a mention notification is about. */
function mentionOf(stamps: CommentStamp[], me: Me): CommentStamp | undefined {
  const names = [me.login, ...me.teams].map((name) => `@${name.toLowerCase()}`);
  // `@me` but not `@me-too` or `@me/team`: the character after the name ends it.
  const namesMe = (body: string): boolean => names.some((name) => {
    for (let at = body.indexOf(name); at >= 0; at = body.indexOf(name, at + 1)) if (!/[\w/-]/.test(body[at + name.length] ?? '')) return true;
    return false;
  });
  return stamps.findLast((stamp) => stamp.by !== me.login && namesMe(stamp.body.toLowerCase()));
}

/**
 * What moved on GitHub between two verdicts of a row, each in a few words. A
 * value the earlier baseline did not keep yet names nothing. New commits on a
 * PR of mine are mine: not news.
 */
function statusChanges(before: Baseline, row: DashItem, ai: AiVerdict): string[] {
  const changes: string[] = [];
  const known = <T>(was: T | undefined, now: T | undefined): boolean => was !== undefined && now !== undefined && was !== now;
  if (known(before.state, row.state)) changes.push(row.state === 'merged' ? 'merged' : row.state === 'closed' ? 'closed' : 'reopened');
  if (known(before.reviewDecision, ai.reviewDecision)) {
    if (ai.reviewDecision === 'APPROVED') changes.push('approved');
    else if (ai.reviewDecision === 'CHANGES_REQUESTED') changes.push('changes requested');
    else if (before.reviewDecision === 'APPROVED') changes.push('approval no longer counts');
  }
  if (known(before.draft, ai.draft)) changes.push(ai.draft ? 'turned back into a draft' : 'ready for review');
  if (known(before.conflicting, ai.conflicting)) changes.push(ai.conflicting ? 'conflicts with its base branch' : 'conflict with its base branch resolved');
  if (row.section !== 'mine' && before.headRefOid && ai.headRefOid && before.headRefOid !== ai.headRefOid) changes.push(`new commits pushed (head ${ai.headRefOid.slice(0, 7)})`);
  return changes;
}
