import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { urlsWithNewComments } from './ai-status.ts';
import type { DashItem, ItemMap, PeriodValue, TriageState } from '../../shared/types.ts';

const VALID_PERIODS: PeriodValue[] = ['7d', '30d', '90d', 'all'];

/**
 * The correspondence triage of ONE data directory: what is archived, what the
 * AI judged trivial, what was pinned important, what came back because of a
 * new comment, and the period.
 *
 * Five small JSON files, read on every call and never cached: under
 * TWIN_SERVERS an A/B run gets a directory of its own (`?test_run_id`), so
 * there may be many of these, and a stale in-memory copy of one would be the
 * bug the directories exist to prevent.
 */
export class Triage {
  readonly dir: string;
  constructor(dir: string) { this.dir = dir; }

  private read(name: string): any {
    const path = join(this.dir, name);
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  }

  private write(name: string, data: unknown): void {
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, name), JSON.stringify(data));
  }

  period(): PeriodValue {
    const val = this.read('period.json').period;
    return VALID_PERIODS.includes(val) ? val : '30d';
  }

  setPeriod(val: string): boolean {
    if (!(VALID_PERIODS as string[]).includes(val)) return false;
    this.write('period.json', { period: val });
    return true;
  }

  archived(): ItemMap {
    const data = this.read('correspondence-archive.json');
    // Migrate from old array format
    if (Array.isArray(data.archived)) {
      const map: ItemMap = {};
      data.archived.forEach((url: string) => { map[url] = { title: url, lastCommentAt: null }; });
      return map;
    }
    const raw = data.archived || {};
    // Migrate from old string-value format to { title, lastCommentAt }
    for (const url of Object.keys(raw)) {
      if (typeof raw[url] === 'string') raw[url] = { title: raw[url], lastCommentAt: null };
    }
    return raw;
  }

  unimportant(): ItemMap {
    return this.read('correspondence-unimportant.json').items || {};
  }

  markedImportant(): string[] {
    return this.read('correspondence-important.json').urls || [];
  }

  autoUnarchived(): string[] {
    return this.read('auto-unarchived.json').urls || [];
  }

  state(): TriageState {
    return {
      archived: this.archived(),
      unimportant: this.unimportant(),
      markedImportant: this.markedImportant(),
      autoUnarchived: this.autoUnarchived(),
    };
  }

  archive(item: DashItem): void {
    const map = this.archived();
    // The RENDERED link text, not the raw title. Control archives from the DOM
    // (`link.textContent`), so its popup lists "#35384 Consumer - Highlight
    // Review Section - UI" where a raw title gives "Consumer - Highlight Review
    // Section - UI" — the same row, one number short.
    const title = item.number ? `#${item.number} ${item.title}` : item.title;
    // The AI's lastCommentAt: it is what the old dashboard posts back when you
    // archive (its row carries it as `data-last-comment`), and the manage popup
    // SORTS on it.
    map[item.html_url] = { title: title || item.html_url, lastCommentAt: item.ai?.lastCommentAt ?? null };
    this.write('correspondence-archive.json', { archived: map });
    this.write('auto-unarchived.json', { urls: this.autoUnarchived().filter((u) => u !== item.html_url) });
  }

  unarchive(url: string): void {
    const map = this.archived();
    delete map[url];
    this.write('correspondence-archive.json', { archived: map });
  }

  /** Put a row the AI hid back, and pin it so no later verdict hides it again. */
  markImportant(url: string): void {
    const map = this.unimportant();
    delete map[url];
    this.write('correspondence-unimportant.json', { items: map });
    const marked = this.markedImportant();
    if (!marked.includes(url)) this.write('correspondence-important.json', { urls: [...marked, url] });
  }

  /**
   * Hide the rows the AI judged trivial, unless pinned important. Returns
   * whether the map grew.
   *
   * Into EVERY directory a request resolves, not just data/: a `?test_run_id`
   * directory starts empty, so without this the twins disagree about which
   * rows are hidden for the whole run (`comments in PRs (10)` on control
   * against `(19)` on experiment). Only rows THIS page shows: the sweep judges
   * every item across every period, and writing all of it meant switching to
   * "7 days" left the page advertising nine unimportant rows it does not
   * contain.
   */
  hideTrivial(items: DashItem[]): boolean {
    const before = this.unimportant();
    const marked = this.markedImportant();
    const map = { ...before };
    for (const item of items) {
      if (!item.ai?.autoArchive || !item.html_url || marked.includes(item.html_url)) continue;
      map[item.html_url] = { title: item.title || item.html_url, lastCommentAt: item.ai.lastCommentAt, updatedAt: item.updated_at };
    }
    const grew = Object.keys(map).length !== Object.keys(before).length;
    if (grew) this.write('correspondence-unimportant.json', { items: map });
    return grew;
  }

  /**
   * Once per page load: has anything archived or judged unimportant been
   * commented on since? Then it comes back — badged, or up for a fresh verdict.
   *
   * The badges a page shows come from the auto-unarchived list, which is
   * cleared on the way through so they last one load; the list is left holding
   * only what came back THIS time, for the next load to badge once. Returns the
   * badges the CURRENT page should show: the ones it painted plus the new ones.
   */
  async revive(): Promise<{ changed: boolean; autoUnarchived: string[] }> {
    const badged = this.autoUnarchived();
    this.write('auto-unarchived.json', { urls: [] });
    const unarchived = await urlsWithNewComments(this.archived());
    const reset = await urlsWithNewComments(this.unimportant());
    if (!unarchived.length && !reset.length) return { changed: false, autoUnarchived: badged };
    const archive = this.archived();
    for (const url of unarchived) delete archive[url];
    this.write('correspondence-archive.json', { archived: archive });
    const unimportant = this.unimportant();
    for (const url of reset) delete unimportant[url];
    this.write('correspondence-unimportant.json', { items: unimportant });
    // Out of the pinned list too, so the AI judges the thread afresh with the
    // new comment. Pinning it here kept a trivial thread on screen for good,
    // under a badge that says the user chose it.
    this.write('correspondence-important.json', { urls: this.markedImportant().filter((url) => !reset.includes(url)) });
    this.write('auto-unarchived.json', { urls: unarchived });
    return { changed: true, autoUnarchived: [...new Set([...badged, ...unarchived])] };
  }
}
