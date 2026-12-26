// The cooperation log of a checkout: one file the agents working there write
// what they do into (`coop log`, in the github-ai-dashboard-superpowers skill).
// The dashboard reads it only to hand it to a plugin, and writes two kinds of line:
// when a terminal of the checkout ends, `[agent-name] left the room.`, so the agents
// still there know who is no longer in the loop; and what the user sends with
// Enter in a terminal on the dashboard's page, `[user] typed in <terminal>: <line>`,
// so the agents know what the user does, Claude or no Claude. An agent IS its
// terminal: its lines hold the terminal's id, and whoever shows them puts in the
// name the terminal has now (the skill's scripts/agents/README); the dashboard
// keeps that name current here (`named`). And it ends it: the log
// describes one stretch of work, and that is over when the checkout's last
// terminal closes or another branch is checked out there.
import { runIn, shq } from '../lib/helpers.ts';
import { DIR } from './checkout-dir.ts';
const SCRIPT = `${DIR} && rm -f "$d/cooperation.md" "$d/agents.tsv"`;
/** The skill's agent names (scripts/agents), as installed on every machine. */
const AGENTS = '"$HOME/.claude/skills/github-ai-dashboard-superpowers/scripts/agents"';
/** A terminal, as its agent's lines name it: its id (`<tmux session id>@<created>`) and the name it has now. */
export interface Agent { key: string; name: string }
/** What a line holds in place of the agent of the terminal `key`. */
const token = (key: string): string => `{agent:${key}}`;
/** `sh` lines that make each terminal called what it is called now (scripts/agents/name.sh), in the folder `$d`. */
const naming = (terminals: Agent[]): string => terminals.map(({ key, name }) => `sh ${AGENTS}/name.sh "$d" ${shq(key)} ${shq(name)}`).join('; ');

/**
 * The terminals of the checkout at `addr` are called these names now: each
 * renamed one renames its agent in every line, and the log says so when that
 * agent wrote in it. One command, whatever their number.
 */
export async function named(addr: string, terminals: Agent[]): Promise<void> {
  if (!terminals.length) return;
  const reason = `name the agents of ${addr}`;
  await runIn(addr, 'sh', ['-c', `${DIR} && [ -d "$d" ] || exit 0; ${naming(terminals)}`], { reason, display: reason });
}

/** Whether the checkout at `addr` has a cooperation log with something in it: then a branch change asks first. */
export async function held(addr: string): Promise<boolean> {
  const reason = `look for the cooperation log of ${addr}`;
  const out = await runIn(addr, 'sh', ['-c', `${DIR} && [ -s "$d/cooperation.md" ] && echo yes || echo no`], { reason, display: reason });
  return out.trim() === 'yes';
}

/**
 * Lines in the log of the checkout at `addr`, `[name] text` each, in the line
 * format `coop log` writes, with that machine's clock. `start`: a checkout with
 * no log gets one; otherwise none, as nobody there was reading one.
 */
async function append(addr: string, terminals: Agent[], lines: [name: string, text: string][], start: boolean, reason: string): Promise<void> {
  const script = `${DIR}; ${start ? 'mkdir -p "$d"' : '[ -f "$d/cooperation.md" ] || exit 0'}; ${naming(terminals) || 'true'}; while [ $# -gt 0 ]; do printf '%s [%s] %s\\n' "$(date +"%Y-%m-%d %H:%M")" "$1" "$2" >> "$d/cooperation.md"; shift 2; done`;
  await runIn(addr, 'sh', ['-c', script, 'sh', ...lines.flat()], { reason, display: reason });
}

/** Say in the log of the checkout at `addr` that these terminals, and the agents in them, ended. */
export const leftTheRoom = (addr: string, gone: Agent[]): Promise<void> =>
  append(addr, gone, gone.map(({ key }) => [token(key), 'left the room.']), false, `note in the cooperation log of ${addr} that ${gone.map(({ name }) => name).join(', ')} left`);

/** Say in the log of the checkout at `addr` that an ended terminal was resumed, with its agent. */
export const cameBack = (addr: string, terminal: Agent): Promise<void> =>
  append(addr, [], [[token(terminal.key), 'is back: its terminal was resumed.']], false, `note in the cooperation log of ${addr} that ${terminal.name} is back`);

/** Say in the log of the checkout at `addr` what the user sent with Enter in its terminal `terminal`: the agents read what the user does. */
export const userEntered = (addr: string, terminal: Agent, line: string): Promise<void> =>
  append(addr, [terminal], [['user', `typed in ${token(terminal.key)}: ${line}`]], true, `note in the cooperation log of ${addr} what the user typed`);

/** The log of the checkout at `addr`, oldest line first, each agent under its name; none when it has no log. What a plugin and the judge are handed. */
export async function logLines(addr: string): Promise<string[]> {
  const reason = `read the cooperation log of ${addr}`;
  const out = await runIn(addr, 'sh', ['-c', `${DIR} && [ -f "$d/cooperation.md" ] && awk -v map="$d/agents.tsv" -f ${AGENTS}/names.awk "$d/cooperation.md" || true`], { reason, display: reason });
  return out.split('\n').filter(Boolean);
}

/** Delete the log of the checkout at `addr` (a clone address). Nothing happens when it has none. */
export async function forget(addr: string): Promise<void> {
  const reason = `end the cooperation log of ${addr}`;
  await runIn(addr, 'sh', ['-c', SCRIPT], { reason, display: reason });
}
