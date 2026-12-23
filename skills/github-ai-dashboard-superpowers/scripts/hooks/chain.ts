// chain.ts — the decisions one terminal asked, as a chain (the user, 2026-12-23): the user sees the first, the others
// wait behind it, each with a `queued` file in its artifact's folder that holds its place.
// Whatever the user answers, a pick or words, keeps that decision's page open until its agent says what is next: the
// dashboard leaves a `held` file in its folder, and the agent answers on the page, moves on, or says what takes time
// (CHOICES). Only a pick without words has a limit: 10 seconds, then the dashboard discards the queue (holdChains in
// github-service.ts). Words may be a question, and wait.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { live, waits } from './context.ts';

export interface Asked { folder: string; report: string; title: string }
export interface Chain {
  /** The decision that takes a pick. */
  shown: Asked | null;
  /** The one answered last, while the user waits for its agent to say what is next. */
  held: Asked | null;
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

/** What takes the agent time, on the page that waits: the `held` file's words. */
export const needsTime = ({ held }: Chain): string => held ? read(join(held.folder, 'held')) : '';
export const tellNeedsTime = ({ folder }: Asked, why: string): void => writeFileSync(join(folder, 'held'), why);

/** The commands of `report` an answer is met with, each with what it does. */
const CHOICES: Record<string, (held: Asked, next?: Asked) => string> = {
  'answer-question "<your answer>"': (held) => `"${held.title}" opens again, with your answer in its chat. Preferred: \`from my current understanding <immediate answer>, want me to double-check?\``,
  'show-next-decision': (held, next) => next ? `"${next.title}" opens.` : `"${held.title}" closes: you have nothing more to ask there.`,
  'discard-queue': (_, next) => next ? 'the queued decisions are outdated. Rebuild them and ask them again.' : '',
  'let-user-know-it-needs-time "<what takes time>"': (held) => `the user sees why they wait. Then run another one, or \`ask --report ${held.report}\` once you rebuilt it.`,
};
export const isChoice = (command: string): boolean => Object.keys(CHOICES).some((usage) => usage.split(' ')[0] === command);

/** What the user waits for its agent to say: '' for nothing. */
export function demand({ held, queue }: Chain): string {
  if (!held) return '';
  const report = join(dirname(import.meta.dirname), 'report');
  const choices = Object.entries(CHOICES).map(([usage, does]) => [usage, does(held, queue[0])]).filter(([, does]) => does);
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
