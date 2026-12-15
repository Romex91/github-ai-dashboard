// The status line of a checkout, as the agents there write it.
//
// `status.md` in the dashboard's folder for the checkout (checkout-dir.ts)
// holds one status per line, written by the
// agents working there (`scripts/status` of the github-ai-dashboard-superpowers
// skill — the line's format is a contract with it).
//
// The newest line is what the checkout's row shows, until a newer in-depth
// judgement lands. The lines are the history the judge is shown, so a status
// is corrected and not reinvented.
//
// Next to it, the checkout's TODO list (`scripts/todo` of the same skill):
// todo-changes.md, the changes agents ask for, taken in here; and todo.md, the
// list as it stands, written here for `todo show`.
import { runIn, shOn, shq } from '../lib/helpers.ts';
import { DIR, dirOf } from './checkout-dir.ts';
import { TODO_VERBS, type TodoChange, type TodoVerb } from '../../shared/types.ts';

/** How many statuses of a checkout are read: the one shown, and the history a writer sees. */
const HISTORY = 8;
/** How much of the terminals' new lines is read to learn whether there is news (tmux.ts newLines), in characters. */
export const NEW_LINES_SHOWN = 6000;

/** One line of status.md. */
export interface StatusLine {
  /** When it was written, in ms, by the clock of the machine the checkout is on. */
  at: number;
  /** The writer needs me: the row shows it as such. */
  ask: boolean;
  /** An agent's name, or `dashboard`. */
  by: string;
  text: string;
}

/** Puts in each status the name its agent's terminal has now (the skill's scripts/agents/README). */
const AGENTS = '"$HOME/.claude/skills/github-ai-dashboard-superpowers/scripts/agents/names.awk"';

/** A status is one line of status.md: no line breaks or tabs in it. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** In a loop over checkouts' top folders in `$p`: `d`, the dashboard's folder of each, or skip it when it is gone. */
const EACH = `${dirOf('"$p"')} || continue`;

/**
 * The last statuses of each of `paths` — checkouts on one machine — oldest
 * first, by path. Only the checkouts that have any are in it. One command,
 * whatever their number.
 */
export async function statusLines(host: string | null, paths: string[]): Promise<Map<string, StatusLine[]>> {
  const found = new Map<string, StatusLine[]>();
  if (!paths.length) return found;
  const script = `for p in ${paths.map(shq).join(' ')}; do ${EACH}; [ -f "$d/status.md" ] && tail -n ${HISTORY} "$d/status.md" | awk -v map="$d/agents.tsv" -f ${AGENTS} | sed "s|^|$p\t|"; done; true`;
  const reason = `statuses${host ? ` on ${host}` : ''}`;
  for (const line of (await shOn(host, script, { reason, display: reason })).split('\n')) {
    const [path = '', at = '', kind = '', by = '', ...text] = line.split('\t');
    if (!text.length || !Number(at)) continue;
    found.set(path, [...found.get(path) ?? [], { at: Number(at) * 1000, ask: kind === 'ask', by, text: oneLine(text.join(' ')) }]);
  }
  return found;
}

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
  const script = `for p in ${paths.map(shq).join(' ')}; do ${EACH}; f="$d/todo-changes.md"; [ -f "$f" ] || continue; mv "$f" "$f.taking" && sed "s|^|$p\t|" "$f.taking" && rm -f "$f.taking" || printf '!\t%s\n' "$p"; done`;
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
