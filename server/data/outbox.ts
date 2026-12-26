// outbox.ts — the user's picks and replies on their way to an agent. Each is here, and in data/outbox.json, until its agent
// has it. It is typed into its terminal (typeToAgent) and reaches the agent in no other way, so it waits here for room in the
// input box. The skill's hook sees the message sent and leaves a `.told` file next to the answer (takeUpdates in
// hooks/questions.ts), and that alone takes it out of here. Change the two together.
import { join } from 'node:path';
import { runIn } from '../lib/helpers.ts';
import { readJson, writeJson } from '../lib/json-file.ts';
import { DIR } from './checkout-dir.ts';
import { typeToAgent } from './tmux.ts';
import { parseCloneAddr, type UnsentAnswer } from '../../shared/types.ts';

const SAVED = join(import.meta.dirname, '../../data/outbox.json');
/** How long an agent has to say it got what was typed, at work or not: its hooks start node, and ask tmux and git where they run. */
const CONFIRM_MS = 10_000;

interface Entry {
  addr: string;
  /** `<tmux session id>@<created>`. */
  terminalId: string;
  title: string;
  words: string;
  /** Its `.told` file, a shell pattern under the checkout's `artifacts/`. Also its id here. */
  told: string;
  /** When the user answered, and once it was typed, when that was. */
  at: number;
  /** Enter was pressed: Claude Code has it, and may hold it until the agent's next step. Never typed again. */
  typed: boolean;
  /** Said on every open page. */
  notSent: boolean;
}

export class Outbox {
  private entries = readJson<Entry[]>(SAVED, []);
  /** By terminal: the last thing being typed into it. One at a time, or two answers mix in its input box. */
  private readonly typing = new Map<string, Promise<void>>();
  private readonly busy = new Set<Entry>();

  /** An answer whose file is written: type it to its agent. */
  add(answer: Pick<Entry, 'addr' | 'terminalId' | 'title' | 'words' | 'told'>): void {
    const entry = { ...answer, at: Date.now(), typed: false, notSent: false };
    this.entries.push(entry);
    this.save();
    void this.send(entry);
  }

  /** After a restart: what was not typed before it is typed now. */
  resume(): void {
    for (const entry of this.entries) if (!entry.typed) void this.send(entry);
  }

  /** What the pages say was not sent. */
  unsent(): UnsentAnswer[] {
    return this.entries.filter((entry) => entry.notSent).map(({ told, addr, terminalId, title, typed }) => ({ id: told, addr, terminalId, title, typed }));
  }

  /** The user closed its line: it is not typed any more. */
  dismiss(id: string): void {
    this.drop((entry) => entry.told === id);
  }

  /** The round over the terminals of `host`: who has their answer by now, whose input box may have room by now, and whose terminal ended (`there` says no). */
  async look(host: string | null, there: (addr: string, terminalId: string) => boolean): Promise<void> {
    this.drop((entry) => parseCloneAddr(entry.addr).host === host && !there(entry.addr, entry.terminalId));
    await Promise.all(this.entries.filter((entry) => parseCloneAddr(entry.addr).host === host && !this.busy.has(entry)).map((entry) => (entry.typed ? this.check(entry) : this.send(entry))));
  }

  private send(entry: Entry): Promise<void> {
    this.busy.add(entry);
    const terminal = `${entry.addr}\n${entry.terminalId}`;
    const turn = (this.typing.get(terminal) ?? Promise.resolve()).then(() => this.type(entry)).then(
      undefined,
      (err: Error) => { entry.notSent = true; console.error(`the answer on "${entry.title}" could not be typed in ${entry.addr}:`, err.message); },
    ).then(() => {
      if (entry.typed) entry.at = Date.now();
      this.busy.delete(entry);
      this.save();
      setTimeout(() => { if (this.entries.includes(entry)) void this.check(entry); }, CONFIRM_MS).unref();
    });
    this.typing.set(terminal, turn);
    return turn;
  }

  private async type(entry: Entry): Promise<void> {
    // Closed by the user while it waited its turn, or its artifact deleted.
    if (!this.entries.includes(entry) || await this.isTold(entry)) return;
    entry.typed = await typeToAgent(entry.addr, entry.terminalId, entry.words);
    if (!entry.typed) console.log(`no room in the input box yet: the answer on "${entry.title}" in ${entry.addr}`);
  }

  private async check(entry: Entry): Promise<void> {
    const told = await this.isTold(entry).catch((err: Error) => { console.error(`the answer on "${entry.title}" in ${entry.addr} could not be followed:`, err.message); return null; });
    if (told) { this.drop((each) => each === entry); return; }
    if (told === null || entry.notSent || Date.now() - entry.at < CONFIRM_MS - 500) return;
    entry.notSent = true;
    this.save();
  }

  /** Its agent has it, or its artifact was deleted. */
  private async isTold({ addr, told }: Entry): Promise<boolean> {
    const reason = 'see whether an agent got the user\'s answer';
    const script = `${DIR} || exit 1; cd "$d/artifacts/\${1%%/*}" 2>/dev/null || { echo told; exit 0; }; cd ..; for f in $1; do [ -e "$f" ] && { echo told; exit 0; }; done; true`;
    return (await runIn(addr, 'sh', ['-c', script, 'sh', told], { reason, display: reason })).trim() === 'told';
  }

  private drop(which: (entry: Entry) => boolean): void {
    const kept = this.entries.filter((entry) => !which(entry));
    if (kept.length === this.entries.length) return;
    this.entries = kept;
    this.save();
  }

  private save(): void {
    writeJson(SAVED, this.entries);
  }
}
