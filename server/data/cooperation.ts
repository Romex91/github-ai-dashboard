// The cooperation log of a checkout: one file the agents working there write
// what they do into (`coop log`, in the github-ai-dashboard-superpowers skill).
// The dashboard reads it only to hand it to a plugin, and writes only one kind of line: when a
// terminal of the checkout ends, `[agent-name] left the room.`, so the agents
// still there know who is no longer in the loop. And it ends it: the log
// describes one stretch of work, and that is over when the checkout's last
// terminal closes or another branch is checked out there.
//
// Next to it are the statuses of that stretch (`status set`, checkout-status.ts)
// and what the VS Code picker keeps (which terminal holds which
// session); they go with it, for the same reason.
import { runIn } from '../lib/helpers.ts';

const DIR = 'd="$(git rev-parse --absolute-git-dir)/ai-dashboard"';
const SCRIPT = `${DIR} && rm -rf "$d/cooperation.md" "$d/status.md" "$d/vscode-terminals"`;

/** Whether the checkout at `addr` has a cooperation log with something in it: then a branch change asks first. */
export async function held(addr: string): Promise<boolean> {
  const reason = `look for the cooperation log of ${addr}`;
  const out = await runIn(addr, 'sh', ['-c', `${DIR} && [ -s "$d/cooperation.md" ] && echo yes || echo no`], { reason, display: reason });
  return out.trim() === 'yes';
}

/**
 * Say in the log of the checkout at `addr` that these agents' terminals ended,
 * in the line format `coop log` writes, with that machine's clock. A checkout
 * with no log gets none: nobody there was reading one.
 */
export async function leftTheRoom(addr: string, names: string[]): Promise<void> {
  const reason = `note in the cooperation log of ${addr} that ${names.join(', ')} left`;
  const script = `${DIR}; [ -f "$d/cooperation.md" ] || exit 0; for n in "$@"; do printf '%s [%s] left the room.\\n' "$(date +"%Y-%m-%d %H:%M")" "$n" >> "$d/cooperation.md"; done`;
  await runIn(addr, 'sh', ['-c', script, 'sh', ...names.map((name) => name.replace(/[^A-Za-z0-9._-]/g, '-'))], { reason, display: reason });
}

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
