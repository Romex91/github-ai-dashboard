// chain.ts — the decisions one terminal asked, as a chain (the user, 2026-12-23): the user sees the first, the others
// wait behind it, each with a `queued` file in its artifact's folder that holds its place. A pick holds the chain: the
// agent says whether the next one still stands (`report rebuild yes|no`), and the dashboard discards the queue when
// it says nothing for 10 seconds (holdChains in github-service.ts).
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { live, waits } from './context.ts';

export interface Asked { folder: string; report: string; title: string }
export interface Chain {
  /** The decision the user sees. */
  shown: Asked | null;
  /** Those behind it, in their order. With none shown, the user picked and waits for the agent's yes or no. */
  queue: Asked[];
}
/** What the dashboard writes in `stopped` of a queue its agent left unanswered (discardQueue in artifacts.ts). */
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
  const newest = new Map(all.filter(({ folder }) => !existsSync(join(folder, 'queued'))).map((one) => [one.report, one]));
  return {
    shown: [...newest.values()].find(({ folder }) => waits(folder)) ?? null,
    queue: all.filter(({ folder }) => existsSync(join(folder, 'queued')) && live(folder)).sort((a, b) => place(a) - place(b)),
  };
}

/** The chain waits for the agent's yes or no: the first of these is the decision it is about. */
export const held = ({ shown, queue }: Chain): Asked[] => (shown ? [] : queue);
export const placeOf = place;
/** The dashboard lists a decision once it is not queued. */
export const show = ({ folder }: Asked): void => rmSync(join(folder, 'queued'));
export const stop = ({ folder }: Asked, why: string): void => writeFileSync(join(folder, 'stopped'), why);

/** What the agent must say about the next decision, and how. */
export function rebuildQuestion(next: Asked): string {
  const command = `node ${join(dirname(import.meta.dirname), 'report')} rebuild`;
  return `React quickly, can we show "${next.title}" or do you need to rebuild it? Respond with \`${command} yes\` (rebuild) or \`${command} no\` (show it). The user is waiting!`;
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
