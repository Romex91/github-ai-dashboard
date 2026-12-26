// The notifications: a view of the dashboard's rows, like its tables — what
// happened on them in the last 7 days, by someone other than me, newest first.
// Read from each row's verdict (its CommentStamps and Happenings, with the
// times GitHub gives them), so it is the same list whenever it is read: right
// after an install, after a restart, after the server was down.
//
// A review request is listed at once: my review was asked for, so I need to
// review. Every other one is read by an AI first (event-judge.ts): is an action
// expected from me because of it? The questions go one at a time, newest first.
//
// Two things are kept that GitHub does not hold, in data/notifications.json,
// by each notification's key: that I marked it as read, and what the AI
// answered about it.
import { readJson, writeJson } from '../lib/json-file.ts';
import { judgeEvent, withoutDiff, type EventData } from './event-judge.ts';
import { namesMe, type Me } from './happenings.ts';
import { KIND_OF, type DashEvent, type DashItem, type EventJudgement, type Happening, type HappeningKind, type ReadMark } from '../../shared/types.ts';

/** What a push is. */
const PUSHES: HappeningKind[] = ['force-pushed', 'commits'];
/** How far back the notifications go. */
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** How long after the AI failed on a notification it may be asked about it again. */
const FAILURE_RETRY_MS = 5 * 60 * 1000;

/** What is kept of one notification: when it happened (so it is let go with it), and what I and the AI made of it. */
interface Kept { at: number; read?: true; judged?: EventJudgement }

/** A question for the AI about one notification. */
interface Question { key: string; at: number; data: EventData; what: string }

export class Notifications {
  private readonly file: string;
  private kept: Record<string, Kept>;
  /** Asked or waiting to be, by key: a notification is asked about once. */
  private asked = new Set<string>();
  private waiting: Question[] = [];
  private asking = false;

  constructor(file: string) {
    this.file = file;
    this.kept = readJson<Record<string, Kept>>(file, {});
  }

  /**
   * Every notification on `rows`, newest first. A review request is always
   * among them. Any other the AI has not answered about yet is not: it is asked
   * now, and listed once it answered.
   */
  list(rows: Iterable<DashItem>, me: Me, now = Date.now()): DashEvent[] {
    const found: DashEvent[] = [];
    const questions: Question[] = [];
    const requested = new Set<string>();
    const seen = new Set<string>();
    const all = [...rows];
    const myPRs = new Set(all.filter((row) => row.section === 'mine').map((row) => row.html_url));
    for (const row of all) {
      // A checkout row repeats a PR that has a row of its own; a PR in two lists is one PR.
      if (row.section === 'checkout') continue;
      const requests = requested.has(row.html_url) ? [] : requestsOn(row);
      if (requests.length) requested.add(row.html_url);
      const read = row.ai && !seen.has(row.html_url) ? [...commentsOn(row, me), ...othersOn(row, myPRs.has(row.html_url))] : [];
      if (row.ai) seen.add(row.html_url);
      for (const { at: iso, ...happening } of [...requests, ...read]) {
        const at = Date.parse(iso);
        if (now - at > WINDOW_MS) continue;
        const key = `${row.html_url} ${happening.what} ${iso} ${happening.by ?? ''}`;
        const kept = this.kept[key];
        const event: DashEvent = {
          ...happening, key, at, kind: KIND_OF[happening.what], section: row.section, repo: row.repo, number: row.number, title: row.title,
          read: kept?.read === true,
        };
        if (event.what === 'review-requested') { found.push(event); continue; }
        if ((!kept?.judged || kept.judged.failed) && !this.asked.has(key)) questions.push({ key, at, what: `${row.repo}#${row.number}`, data: dataOf(event, row, me) });
        if (!kept?.judged) continue;
        found.push({ ...event, judged: kept.judged });
      }
    }
    this.ask(questions);
    return found.sort((a, b) => b.at - a.at);
  }

  /** I have seen these: they move to the read ones. */
  markRead(mark: ReadMark, listed: DashEvent[]): void {
    for (const event of listed) {
      if ('key' in mark ? event.key === mark.key : !event.read && event.at <= mark.upTo) this.keep(event.key, event.at, { read: true });
    }
    this.save();
  }

  private keep(key: string, at: number, what: Omit<Kept, 'at'>): void {
    this.kept[key] = { ...this.kept[key], at, ...what };
  }

  /** Written whole, without what has left the window. */
  private save(): void {
    const from = Date.now() - WINDOW_MS;
    this.kept = Object.fromEntries(Object.entries(this.kept).filter(([, kept]) => kept.at >= from));
    writeJson(this.file, this.kept);
  }

  /**
   * Ask the AI about each of `questions`, one at a time, newest first. One it
   * fails to answer is listed all the same, marked failed, and the reason goes
   * to the dev console: a notification is never lost to a failed question.
   */
  private ask(questions: Question[]): void {
    for (const question of questions) this.asked.add(question.key);
    this.waiting.push(...questions);
    this.waiting.sort((a, b) => b.at - a.at);
    if (!this.asking) void this.next();
  }

  private async next(): Promise<void> {
    const question = this.waiting.shift();
    this.asking = !!question;
    if (!question) return;
    const judged = await judgeEvent(question.key, question.data, question.what).catch((err: unknown): EventJudgement => {
      console.error(`Notification about ${question.what} shown without its AI reading:`, err);
      return { important: true, text: '', thread: [], failed: true };
    });
    this.keep(question.key, question.at, { judged });
    // A usage limit passes: asked again, or every notification of those hours stays important for good.
    if (judged.failed) setTimeout(() => this.asked.delete(question.key), FAILURE_RETRY_MS).unref();
    this.save();
    void this.next();
  }
}

/** A happening as a notification reads it: with where a click goes, and what was said. */
type Dated = Happening & { url: string; body: string; review?: string };

/** The comments and reviews on `row` by someone else, each a `comment`, or a `mentioned` when it names me. */
function commentsOn(row: DashItem, me: Me): Dated[] {
  return row.ai!.commentStamps
    // A review that only wraps inline comments says nothing itself: each of those comments is a notification of its own.
    .filter((stamp) => stamp.by !== me.login && !(stamp.review === 'COMMENTED' && !stamp.body.trim()))
    .map((stamp) => ({
      what: namesMe(stamp.body, me) ? 'mentioned' : 'comment', at: stamp.at, by: stamp.by, detail: '',
      url: stamp.url ?? row.html_url, body: stamp.body, ...(stamp.review && { review: stamp.review }),
    }));
}

/** The requests for my review on `row`, straight from GitHub: there whether or not the AI has read the row. */
function requestsOn(row: DashItem): Dated[] {
  return (row._happenings ?? row.ai?.happenings ?? [])
    .filter((happening) => happening.what === 'review-requested')
    .map((happening) => ({ ...happening, url: row.html_url, body: '' }));
}

/** Everything else that happened on `row`: assignments, merges, CI… */
function othersOn(row: DashItem, mine: boolean): Dated[] {
  const happenings = row.ai!.happenings;
  return happenings
    .filter((happening) => happening.what !== 'review-requested')
    // A merge closes the PR too: that close is the merge.
    .filter((happening) => happening.what !== 'closed' || !happenings.some((other) => other.what === 'merged'))
    // Someone pushing to my PR is news; a push to anyone else's is theirs (a stack rebased is a push to each of its PRs).
    .filter((happening) => !PUSHES.includes(happening.what) || mine)
    .map((happening) => ({ ...happening, url: row.html_url, body: '' }));
}

/** What the AI is shown about `event`: its row as the status judge read it, and what happened. */
export function dataOf(event: DashEvent, row: DashItem, me: Me): EventData {
  // The row of some lists names no author: whose it is, is said only where the row or its list tells.
  const whose = row.section === 'mine' || row.section === 'created-issue' || row.author === me.login ? `On my ${row.html_url.includes('/pull/') ? 'PR' : 'issue'}`
    : row.author ? `On @${row.author}'s ${row.html_url.includes('/pull/') ? 'PR' : 'issue'}, not mine` : 'On an issue';
  return { username: me.login, context: withoutDiff(row.ai!.prContext), happened: `${whose}:\n${happened(event)}` };
}

/** What happened, in plain words, as the AI reads it. */
function happened(event: DashEvent): string {
  const who = `@${event.by ?? 'unknown'}`;
  switch (event.what) {
    case 'comment': return said(event.by, event.url, event.body, event.review);
    case 'mentioned': return event.body ? said(event.by, event.url, event.body, event.review) : `${who}, its author, mentions me in the description.`;
    case 'review-requested': return `${who} asked for my review${event.detail ? `, through my team @${event.detail}` : ''}.`;
    case 'assigned': return `${who} assigned it to me.`;
    case 'ci-failed': return `The checks of my PR's head commit failed: ${event.detail}.`;
    case 'ci-passed': return `Every check of my PR's head commit passed.`;
    case 'merged': return `${who} merged it.`;
    case 'closed': return `${who} closed it.`;
    case 'reopened': return `${who} reopened it.`;
    case 'ready': return `${who} marked it ready for review.`;
    case 'draft': return `${who} turned it back into a draft.`;
    case 'force-pushed': return `${who} force-pushed its branch.`;
    case 'commits': return `${who} pushed ${event.detail} new commit${event.detail === '1' ? '' : 's'} to it.`;
  }
}

/** A comment as the AI is shown it: who, where, and every word. */
export function said(by: string | null, url: string | undefined, body: string, review?: string): string {
  return `@${by ?? 'unknown'}${review ? ` [review: ${review}]` : ''}${url ? ` (${url})` : ''}:\n${body || '(no text)'}`;
}
