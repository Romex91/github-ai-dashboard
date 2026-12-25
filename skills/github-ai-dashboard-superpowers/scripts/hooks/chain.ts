// chain.ts — the decisions one terminal asked, as a chain (the user, 2026-12-23): the user sees the first, the others
// wait behind it, each with a `queued` file in its artifact's folder that holds its place.
// Whatever the user answers, a pick or words, keeps that decision's page open until its agent says what is next, and words keep it open after their reply too: the
// dashboard leaves a `held` file in its folder, and the agent answers on the page, moves on, or says what it works on
// (CHOICES). Only a pick without words has a limit: 10 seconds, then the dashboard discards the queue (holdChains in
// github-service.ts). Words may be a question, and wait. An agent that was busy when the user answered has no limit either,
// and keeps its queue: the page waits for no quick reply (`busy`, answer in artifacts.ts).
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { live, waits } from './context.ts';

export interface Asked { folder: string; report: string; title: string }
export interface Chain {
  /** The decision that takes a pick. */
  shown: Asked | null;
  /** The one answered last, while the user waits for its agent to say what is next. */
  held: Asked | null;
  /** The one its agent said "On it" about, closed for the user: the queue waits for its "Done". */
  promised: Asked | null;
  /** Those behind it, in their order. */
  queue: Asked[];
}
/** What the dashboard writes in `stopped` of a queue its agent left unanswered (releaseHeld in artifacts.ts). */
const TIMED_OUT = 'no answer in 10 seconds';

const read = (path: string): string => readFileSync(path, 'utf8');
const place = ({ folder }: Asked): number => Number(read(join(folder, 'queued')));

/** Every decision this terminal asked, the oldest first. */
function asked(dir: string, terminalId: string): Asked[] {
  const store = join(dir, 'artifacts');
  return (existsSync(store) ? readdirSync(store).sort() : []).flatMap((id) => {
    const folder = join(store, id);
    if (!existsSync(join(folder, 'ask')) || !existsSync(join(folder, 'meta'))) return [];
    const meta = new Map(read(join(folder, 'meta')).split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    if ((meta.get('terminal_id') ?? '') !== terminalId) return [];
    return [{ folder, report: basename(meta.get('file') ?? '', '.html'), title: meta.get('title') ?? id }];
  });
}

export function chainOf(dir: string, terminalId: string): Chain {
  const all = asked(dir, terminalId);
  // The dashboard takes a pick only on a report's newest version.
  const newest = [...new Map(all.filter(({ folder }) => !existsSync(join(folder, 'queued'))).map((one) => [one.report, one])).values()];
  const shown = newest.find(({ folder }) => waits(folder)) ?? null;
  return {
    shown,
    held: shown ? null : newest.find(({ folder }) => existsSync(join(folder, 'held'))) ?? null,
    promised: shown ? null : newest.find(({ folder }) => existsSync(join(folder, 'answer')) && existsSync(join(folder, 'promised'))) ?? null,
    queue: all.filter(({ folder }) => existsSync(join(folder, 'queued')) && live(folder)).sort((a, b) => place(a) - place(b)),
  };
}

export const placeOf = place;
/** The dashboard lists a decision once it is not queued. It may have shown this one itself: the user closed the page before it. */
export const show = ({ folder }: Asked): void => rmSync(join(folder, 'queued'), { force: true });
export const stop = ({ folder }: Asked, why: string): void => writeFileSync(join(folder, 'stopped'), why);
/** The agent said what is next: no page of this terminal waits for it. */
export function release(dir: string, terminalId: string): void {
  for (const { folder } of asked(dir, terminalId)) rmSync(join(folder, 'held'), { force: true });
}

/** The user typed words with their answer: they talk in the decision's chat, and are answered there. */
export const typed = ({ folder }: Asked): boolean => existsSync(join(folder, 'chat-question'));
/**
 * What the agent said it is on, the `promised` file of the answered decision (the user, 2026-12-24): it takes no pick, no
 * other of this terminal opens, and its chat says "On it: …" until the agent is done and says "Done: …" there.
 */
export const promise = ({ folder }: Asked, what: string): void => writeFileSync(join(folder, 'promised'), what);
export const keep = ({ folder }: Asked): void => rmSync(join(folder, 'promised'));
/** Its new version carries the answer to the user's words: the same report without it is no reply (the user, 2026-12-24). */
export const askAgain = (one: Asked): string => `ask --report ${one.report}${typed(one) ? ' --answer "<your answer>"' : ''}`;
export function owed({ promised }: Chain): string {
  return promised ? `You told the user on "${promised.title}": "On it: ${read(join(promised.folder, 'promised'))}". Nothing of yours still runs. Finish it, then run one of these with \`node ${join(dirname(import.meta.dirname), 'report')}\`. The user reads "Done: <what you did>" in its chat:\n${DONE(promised)}` : '';
}
export const DONE = (one: Asked): string => `- \`${askAgain(one)}\`: its new version opens.
- \`show-next-decision "<what you did>"\`: nothing is left to decide there.
- \`answer-question "<what you did>"\`: the same decision opens again.`;

/** The commands of `report` an answer is met with, each with what it does. One that moves on carries the answer to typed words too (saysToo). */
const CHOICES: Record<string, (held: Asked, next?: Asked) => string> = {
  'answer-question "<your answer>"': (held) => `"${held.title}" opens again, with your answer in its chat. Preferred: \`from my current understanding <immediate answer>, want me to double-check?\``,
  'show-next-decision': (held, next) => typed(held) ? `the user reads your answer there${next ? `, and opens "${next.title}" from it` : ': you have nothing more to ask'}.`
    : next ? `"${next.title}" opens.` : `"${held.title}" closes: you have nothing more to ask there.`,
  'discard-queue': (_, next) => next ? 'the queued decisions are outdated. Rebuild them and ask them again.' : '',
  'let-user-know-it-needs-time "<what you do>"': (held) => `"${held.title}" ${typed(held) ? 'takes no pick' : 'closes'}, and its chat says "On it: <what you do>". Do the work, then run \`${askAgain(held)}\` for a new version, \`show-next-decision "<what you did>"\` or \`answer-question "<what you did>"\`: its chat says "Done: <what you did>".`,
};
/** The user typed words, and the command leaves their decision: it says the agent's answer to them, or they wait for one for ever (2026-12-23). */
export const saysToo = (command: string, held: Asked): boolean => ['show-next-decision', 'discard-queue'].includes(command) && typed(held);
export const isChoice = (command: string): boolean => Object.keys(CHOICES).some((usage) => usage.split(' ')[0] === command);

/** Its answer was typed to the agent, as the user's own message (takeUpdates in questions.ts). Until then no hook speaks of it. */
export const heard = ({ held }: Chain): boolean => !!held && existsSync(join(held.folder, 'answer.told'));
const squeeze = (words: string): string => words.replace(/\s+/g, '');
/**
 * The user's answer was sent, and Claude Code still holds it for the agent's next step, as its transcript says. Asked to answer
 * now, an agent wrote "your last reply didn't reach me" about words it got 8 seconds later (the user, 2026-12-24).
 */
export function unread({ held }: Chain, transcript: string): boolean {
  if (!held || !existsSync(transcript)) return false;
  let queue: string[] = [];
  for (const line of read(transcript).split('\n')) {
    if (!line.startsWith('{"type":"queue-operation"')) continue;
    let entry: { operation: string; content?: string };
    try { entry = JSON.parse(line); } catch { continue; } // The transcript may still be receiving this line.
    const at = queue.indexOf(entry.content ?? '');
    // `dequeue` starts a turn with the first; any other word than these empties the queue: then the agent is asked, as without one.
    queue = entry.operation === 'enqueue' ? [...queue, entry.content ?? ''] : entry.operation === 'dequeue' ? queue.slice(1)
      : entry.operation === 'remove' ? queue.filter((_, i) => i !== at) : [];
  }
  const words = squeeze(`My answer on "${held.title}": ${read(join(held.folder, 'answer'))}`);
  return queue.some((content) => squeeze(content) === words);
}
/** What the user waits for its agent to say: '' for nothing. */
export function demand({ held, queue }: Chain): string {
  if (!held) return '';
  const report = join(dirname(import.meta.dirname), 'report');
  const choices = Object.entries(CHOICES).map(([usage, does]) => [saysToo(usage, held) ? `${usage} "<your answer>"` : usage, does(held, queue[0])]).filter(([, does]) => does);
  return `If you don't answer immediately without thinking, the user will have to wait! To think, read or work first, release them with \`let-user-know-it-needs-time\`. Run one of these with \`node ${report}\`:\n${choices.map(([usage, does]) => `- \`${usage}\`: ${does}`).join('\n')}`;
}

export const discarded = (gone: Asked[]): string =>
  `${gone.map(({ title }) => `"${title}"`).join(', ')} ${gone.length === 1 ? 'was' : 'were'} discarded, queue ${gone.length === 1 ? 'it' : 'them'} again using ${gone.map(({ report }) => `\`report ask --report ${report}\``).join(', ')} if you want ${gone.length === 1 ? 'it' : 'them'} to reach the user.`;

/** The queue the dashboard discarded because the agent was too slow; told once. */
export function takeTimeout(dir: string, terminalId: string): string {
  const gone = asked(dir, terminalId).filter(({ folder }) => existsSync(join(folder, 'queued')) && existsSync(join(folder, 'stopped'))
    && read(join(folder, 'stopped')) === TIMED_OUT && !existsSync(join(folder, 'stopped.told'))).sort((a, b) => place(a) - place(b));
  for (const { folder } of gone) writeFileSync(join(folder, 'stopped.told'), '');
  return gone.length ? `${discarded(gone)}\n\nYou made the user wait for 10 seconds. Please, respond faster the next time.` : '';
}
