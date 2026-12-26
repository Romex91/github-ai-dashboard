// What the agents of a checkout leave for the dashboard, in its folder for the
// checkout (checkout-dir.ts): where each one's session stands, and the TODO
// list. The checkout's status itself is the dashboard's own to write
// (github-service.ts restate): no agent sets it.
//
// The TODO list (`scripts/todo` of the github-ai-dashboard-superpowers skill):
// todo-changes.md, the changes agents ask for, taken in here; and todo.md, the
// list as it stands, written here for `todo show`.
import { runIn, shOn, shq } from '../lib/helpers.ts';
import { DIR, dirOf } from './checkout-dir.ts';
import { TODO_VERBS, type TodoChange, type TodoVerb } from '../../shared/types.ts';

/** How much of the terminals' new lines is read to learn whether there is news (tmux.ts newLines), in characters. */
export const NEW_LINES_SHOWN = 6000;

/** A TODO item is one line: no line breaks or tabs in it. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** In a loop over checkouts' top folders in `$p`: `d`, the dashboard's folder of each, or skip it when it is gone. */
const EACH = `${dirOf('"$p"')} || continue`;

/** Each line with `$p`, its checkout's folder, before it: as it is, whatever is in its name. */
const NAMED = `P="$p" awk '{ print ENVIRON["P"] "\\t" $0 }'`;

/** Where an agent's Claude Code session stands, as its hooks write it: a turn under way, or over. */
export interface SessionState {
  state: 'working' | 'ended';
  /** When the hook wrote it, in ms, by the clock of the machine the checkout is on. */
  at: number;
}

/**
 * The turn state of each terminal's Claude Code session in `paths` — checkouts
 * on one machine —, by path, then by terminal (`<tmux session id>@<created>`,
 * as artifacts name their terminal). `sessions/<terminal>` in the checkout's
 * folder holds `<state>\t<unix seconds>`, written by the skill's hooks
 * (`scripts/hooks/turn-state.ts`): the line's format is a contract with them.
 * A terminal running no Claude Code session has none.
 */
export async function sessionStates(host: string | null, paths: string[]): Promise<Map<string, Map<string, SessionState>>> {
  const found = new Map<string, Map<string, SessionState>>();
  if (!paths.length) return found;
  const script = `for p in ${paths.map(shq).join(' ')}; do ${EACH}; for f in "$d"/sessions/*; do [ -f "$f" ] && printf '%s\t%s\t%s\n' "$p" "\${f##*/}" "$(head -n 1 "$f")"; done; done; true`;
  const reason = `agent sessions${host ? ` on ${host}` : ''}`;
  for (const line of (await shOn(host, script, { reason, display: reason })).split('\n')) {
    const [path = '', terminal = '', state = '', at = ''] = line.split('\t');
    if ((state !== 'working' && state !== 'ended') || !Number(at)) continue;
    found.set(path, (found.get(path) ?? new Map()).set(terminal, { state, at: Number(at) * 1000 }));
  }
  return found;
}

/** A change an agent asked for, its name, and whether it passed on the user's own order (`todo --user`). */
export interface AskedChange extends TodoChange { by: string; user: boolean }

/**
 * The checklist changes the agents in `paths` — checkouts on one machine —
 * asked for since the last look, by path, in the order asked. Each file is
 * moved aside, read and deleted in one command per machine, so a change is
 * taken in once; one written meanwhile waits for the next look. One that
 * cannot be taken (a folder it may not write to) is said in the console.
 */
export async function takeTodoChanges(host: string | null, paths: string[]): Promise<Map<string, AskedChange[]>> {
  const found = new Map<string, AskedChange[]>();
  if (!paths.length) return found;
  const script = `for p in ${paths.map(shq).join(' ')}; do ${EACH}; f="$d/todo-changes.md"; [ -f "$f" ] || continue; mv "$f" "$f.taking" && ${NAMED} "$f.taking" && rm -f "$f.taking" || printf '!\t%s\n' "$p"; done`;
  const reason = `TODO changes${host ? ` on ${host}` : ''}`;
  for (const line of (await shOn(host, script, { reason, display: reason })).split('\n')) {
    const [path = '', , verb = '', by = '', item = '', to = '', user = ''] = line.split('\t');
    // A file that could not be moved aside, read and deleted: its changes wait, and the user hears why.
    if (path === '!') { console.error(`TODO changes in ${line.split('\t')[1]}${host ? ` on ${host}` : ''}: todo-changes.md could not be taken in`); continue; }
    if (!(TODO_VERBS as readonly string[]).includes(verb) || !item) continue;
    found.set(path, [...found.get(path) ?? [], { verb: verb as TodoVerb, item: oneLine(item), to: oneLine(to), by, user: user === 'user' }]);
  }
  return found;
}

/** Write the checklist of the checkout at `addr` into it, for `todo show`: one `- [ ]` or `- [x]` line per item. */
export async function writeTodoList(addr: string, items: { title: string; done: boolean }[]): Promise<void> {
  const text = items.map((item) => `- [${item.done ? 'x' : ' '}] ${item.title}\n`).join('');
  const script = `${DIR} && mkdir -p "$d" && printf %s "$1" > "$d/todo.md.new" && mv "$d/todo.md.new" "$d/todo.md"`;
  const reason = `write the TODO list of ${addr}`;
  await runIn(addr, 'sh', ['-c', script, 'sh', text], { reason, display: reason });
}
