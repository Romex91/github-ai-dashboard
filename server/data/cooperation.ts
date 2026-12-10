// The cooperation log of a checkout: one file the agents working there write
// what they do into (`coop log`, in the github-ai-dashboard-superpowers skill).
// The dashboard reads it only to hand it to a plugin, and writes two kinds of line:
// when a terminal of the checkout ends, `[agent-name] left the room.`, so the agents
// still there know who is no longer in the loop; and what the user sends with
// Enter in a terminal on the dashboard's page, `[user] typed in <terminal>: <line>`,
// so the agents know what the user does, Claude or no Claude. And it ends it: the log
// describes one stretch of work, and that is over when the checkout's last
// terminal closes or another branch is checked out there.
//
// Next to it are the statuses of that stretch (`status set`, checkout-status.ts);
// they go with it, for the same reason.
import { runIn } from '../lib/helpers.ts';
import { DIR } from './checkout-dir.ts';
const SCRIPT = `${DIR} && rm -f "$d/cooperation.md" "$d/status.md"`;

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
async function append(addr: string, lines: [name: string, text: string][], start: boolean, reason: string): Promise<void> {
  const script = `${DIR}; ${start ? 'mkdir -p "$d"' : '[ -f "$d/cooperation.md" ] || exit 0'}; while [ $# -gt 0 ]; do printf '%s [%s] %s\\n' "$(date +"%Y-%m-%d %H:%M")" "$1" "$2" >> "$d/cooperation.md"; shift 2; done`;
  await runIn(addr, 'sh', ['-c', script, 'sh', ...lines.flat()], { reason, display: reason });
}

/** Say in the log of the checkout at `addr` that these agents' terminals ended. */
export const leftTheRoom = (addr: string, names: string[]): Promise<void> =>
  append(addr, names.map((name) => [name.replace(/[^A-Za-z0-9._-]/g, '-'), 'left the room.']), false, `note in the cooperation log of ${addr} that ${names.join(', ')} left`);

/** Say in the log of the checkout at `addr` what the user sent with Enter in its terminal `terminal`: the agents read what the user does. */
export const userEntered = (addr: string, terminal: string, line: string): Promise<void> =>
  append(addr, [['user', `typed in ${terminal}: ${line}`]], true, `note in the cooperation log of ${addr} what the user typed`);

/** The log of the checkout at `addr`, oldest line first; none when it has no log. What a plugin is handed (plugins.ts). */
export async function logLines(addr: string): Promise<string[]> {
  const reason = `read the cooperation log of ${addr}`;
  const out = await runIn(addr, 'sh', ['-c', `${DIR} && [ -f "$d/cooperation.md" ] && cat "$d/cooperation.md" || true`], { reason, display: reason });
  return out.split('\n').filter(Boolean);
}

/** Delete the log of the checkout at `addr` (a clone address). Nothing happens when it has none. */
export async function forget(addr: string): Promise<void> {
  const reason = `end the cooperation log of ${addr}`;
  await runIn(addr, 'sh', ['-c', SCRIPT], { reason, display: reason });
}
