// late-words.ts — words the user typed in a decision's chat while its agent's machine could not be reached. They are here, and
// in data/late-words.json, until that machine is back: then they are said there in their order (GithubService.sayLate), and
// from there on the outbox brings them to the agent.
import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';
import { parseCloneAddr, type ChatFile, type UnsentAnswer } from '../../shared/types.ts';

const SAVED = join(import.meta.dirname, '../../data/late-words.json');

export interface LateWords {
  addr: string;
  terminalId: string;
  title: string;
  /** The decision: its checkout's id, its own and its key. */
  report: readonly [checkout: string, id: string, key: string];
  words: string;
  /** Files put in with them, not on that machine yet. */
  files: ChatFile[];
  /** When they were typed: also which words these are. */
  at: number;
  /** How often its machine was tried since, and not reached. */
  tries: number;
  /** Its machine is back and did not take them: why. Said to the user, and not tried again. */
  refused: string;
}

/** Tries this close together are one: a walk, a watch and a terminal ask the same machine at once. */
const ONE_TRY_MS = 2000;

export class LateList {
  private triedAt = new Map<string, number>();
  private kept = readJson<LateWords[]>(SAVED, []);

  add(late: LateWords): void {
    this.save([...this.kept, late]);
  }

  /** What waits for the machine of the decision `id` in the checkout at `addr`, the oldest first. */
  of(addr: string, id: string): LateWords[] {
    return this.kept.filter((late) => late.addr === addr && late.report[1] === id && !late.refused);
  }

  /** What waits for `host`, the oldest first. */
  on(host: string): LateWords[] {
    return this.kept.filter((late) => parseCloneAddr(late.addr).host === host && !late.refused);
  }

  /** `host` was tried and not reached. Whether words waited for it: their count went up. */
  tried(host: string): boolean {
    const waiting = this.on(host);
    if (!waiting.length || Date.now() - (this.triedAt.get(host) ?? 0) < ONE_TRY_MS) return false;
    this.triedAt.set(host, Date.now());
    for (const late of waiting) late.tries = (late.tries ?? 0) + 1;
    this.save(this.kept);
    return true;
  }

  said(late: LateWords): void {
    this.save(this.kept.filter((each) => each !== late));
  }

  refuse(late: LateWords, why: string): void {
    late.refused = why;
    this.save(this.kept);
  }

  /** The user closed its line: it is not sent any more. */
  dismiss(id: string): void {
    this.save(this.kept.filter((late) => lineId(late) !== id));
  }

  /** As the pages say them, among the answers that were not sent. */
  lines(): UnsentAnswer[] {
    return this.kept.map((late) => ({ id: lineId(late), addr: late.addr, terminalId: late.terminalId, title: late.title, typed: false, away: parseCloneAddr(late.addr).host ?? '', refused: late.refused }));
  }

  private save(kept: LateWords[]): void {
    this.kept = kept;
    writeJson(SAVED, kept);
  }
}

const lineId = ({ report: [, id], at }: LateWords): string => `late/${id}/${at}`;
