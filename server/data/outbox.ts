// outbox.ts — the user's picks and replies on their way to an agent. Each is here, and in data/outbox.json, until its agent
// has it: typed into its terminal (typeToAgent), or read to it by the skill's hooks. Either way the hooks leave a `.told`
// file next to the answer (takeUpdates in hooks/questions.ts), and that alone takes it out of here. Change the two together.
import { runIn } from '../lib/helpers.ts';
import { readJson, writeJson } from '../lib/json-file.ts';
import { DIR } from './checkout-dir.ts';
import { typeToAgent } from './tmux.ts';
import { parseCloneAddr, type UnsentAnswer } from '../../shared/types.ts';

const SAVED = new URL('../../data/outbox.json', import.meta.url).pathname;
/** How long an idle agent has to say it got what was typed: its hooks start node, and ask tmux and git where they run. */
const CONFIRM_MS = 10_000;
/** How long an agent at work has to hear what could not be typed: it does after its next tool. */
const AT_WORK_MS = 5 * 60 * 1000;

interface Entry {
  addr: string;
  /** `<tmux session id>@<created>`. */
  terminalId: string;
  title: string;
  words: string;
  /** Its `.told` file, a shell pattern under the checkout's `artifacts/`. Also its id here. */
  told: string;
  /** When it was last tried, or answered. */
  at: number;
  /** Enter was pressed: Claude Code has it, and may hold it until the agent's next step. Never typed again. */
  typed: boolean;
  /** The machine could not be asked: tried again at each look. */
  failed: boolean;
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
    const entry = { ...answer, at: Date.now(), typed: false, failed: false, notSent: false };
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
    return this.entries.filter((entry) => entry.notSent).map(({ told, addr, terminalId, title }) => ({ id: told, addr, terminalId, title }));
  }

  /** The user closed its line: they know. */
  dismiss(id: string): void {
    this.drop((entry) => entry.told === id);
  }

  /** The round over the terminals of `host`: who has their answer by now, and whose terminal ended (`there` says no). */
  async look(host: string | null, there: (addr: string, terminalId: string) => boolean): Promise<void> {
    this.drop((entry) => parseCloneAddr(entry.addr).host === host && !there(entry.addr, entry.terminalId));
    await Promise.all(this.entries.filter((entry) => parseCloneAddr(entry.addr).host === host && !this.busy.has(entry)).map((entry) => (entry.failed ? this.send(entry) : this.check(entry))));
  }

  private send(entry: Entry): Promise<void> {
    this.busy.add(entry);
    const terminal = `${entry.addr}\n${entry.terminalId}`;
    const turn = (this.typing.get(terminal) ?? Promise.resolve()).then(() => this.type(entry)).then(
      () => { entry.failed = false; },
      (err: Error) => { Object.assign(entry, { failed: true, notSent: true }); console.error(`the answer on "${entry.title}" could not be typed in ${entry.addr}:`, err.message); },
    ).then(() => {
      entry.at = Date.now();
      this.busy.delete(entry);
      this.save();
      if (!entry.failed) setTimeout(() => { if (this.entries.includes(entry)) void this.check(entry); }, CONFIRM_MS).unref();
    });
    this.typing.set(terminal, turn);
    return turn;
  }

  private async type(entry: Entry): Promise<void> {
    // Its hooks may have read it out while it waited its turn.
    if ((await this.stateOf(entry)).told) return;
    entry.typed = await typeToAgent(entry.addr, entry.terminalId, entry.words);
    if (!entry.typed) console.log(`not typed to its agent, which hears it from its hook: the answer on "${entry.title}" in ${entry.addr}`);
  }

  private async check(entry: Entry): Promise<void> {
    const state = await this.stateOf(entry).catch((err: Error) => { console.error(`the answer on "${entry.title}" in ${entry.addr} could not be followed:`, err.message); return null; });
    if (!state) return;
    if (state.told) { this.drop((each) => each === entry); return; }
    const waited = Date.now() - entry.at;
    if (entry.notSent || waited < (state.atWork ? AT_WORK_MS : CONFIRM_MS - 500) || (state.atWork && entry.typed)) return;
    entry.notSent = true;
    this.save();
  }

  /** `told`: its agent has it, or its artifact was deleted. `atWork`: a turn is under way there (hooks/turn-state.ts). */
  private async stateOf({ addr, terminalId, told }: Entry): Promise<{ told: boolean; atWork: boolean }> {
    const reason = 'see whether an agent got the user\'s answer';
    const script = `${DIR} || exit 1; cd "$d/artifacts/\${1%%/*}" 2>/dev/null || { echo told; exit 0; }; cd ..; for f in $1; do [ -e "$f" ] && { echo told; exit 0; }; done; cut -f1 "$d/sessions/$2" 2>/dev/null || true`;
    const said = (await runIn(addr, 'sh', ['-c', script, 'sh', told, terminalId], { reason, display: reason })).trim();
    return { told: said === 'told', atWork: said === 'working' };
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
