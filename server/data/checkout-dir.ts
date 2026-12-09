// The dashboard's own folder for one checkout, on the checkout's machine and
// outside the project:
//
//   ~/.local/state/github-ai-dashboard/checkouts/<the checkout's top folder, every / written as %>/
//
// What the agents write about the checkout (the skill's scripts/coop, status,
// todo, artifact, report) and what the dashboard writes back (todo.md) all go
// there, never into the project. `scripts/checkout-dir` of the
// github-ai-dashboard-superpowers skill prints the same path: change the two together.
import { runIn } from '../lib/helpers.ts';

/**
 * Sets `d` to the folder of the checkout whose top folder is `top` (a shell
 * word: '.' for the one a command runs in, "$p" in a loop). Its physical path,
 * as git prints it to the script, without starting git: `pwd -P` is the
 * shell's own. Fails — and sets nothing — when `top` is not there: an empty
 * path would make `d` the folder of EVERY checkout, and a `rm -rf "$d"` after
 * it would take them all.
 */
export function dirOf(top: string): string {
  return `t=$(cd ${top} 2>/dev/null && pwd -P) && [ -n "$t" ] && d="$HOME/.local/state/github-ai-dashboard/checkouts/$(printf %s "$t" | sed 's|/|%|g')"`;
}

/** dirOf() the checkout a command runs in. */
export const DIR = dirOf('.');

/** Where every checkout's folder is, from the home directory: what the watches follow (home-watch.ts, host-watch.ts). */
export const ALL_DIRS = '.local/state/github-ai-dashboard/checkouts';

/** Delete everything the dashboard and the agents kept about the checkout at `addr`: the stretch of work there is over. */
export async function clear(addr: string): Promise<void> {
  const reason = `clear the dashboard's folder of ${addr}`;
  await runIn(addr, 'sh', ['-c', `${DIR} && rm -rf "$d"`], { reason, display: reason });
}
