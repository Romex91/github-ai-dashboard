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

/** The artifacts, the reports they show and the questions some of them answer (kept without its answer, a question would wait for one again): the part of a checkout's folder a branch change asks about on its own. */
const ARTIFACT_PARTS = ['artifacts', 'reports', 'questions'];

/** Delete what the terminals' agents kept about the checkout at `addr` — the log, statuses, TODO list — and leave its artifacts. */
export async function clearWork(addr: string): Promise<void> {
  const reason = `clear the agents' log, statuses and TODO list of ${addr}`;
  const keep = ARTIFACT_PARTS.map((part) => `! -name ${part}`).join(' ');
  await runIn(addr, 'sh', ['-c', `${DIR} && if [ -d "$d" ]; then find "$d" -mindepth 1 -maxdepth 1 ${keep} -exec rm -rf {} +; fi`], { reason, display: reason });
}

/** Delete the artifacts of the checkout at `addr`, and the reports they show. */
export async function clearArtifacts(addr: string): Promise<void> {
  const reason = `delete the artifacts of ${addr}`;
  await runIn(addr, 'sh', ['-c', `${DIR} && rm -rf ${ARTIFACT_PARTS.map((part) => `"$d/${part}"`).join(' ')}`], { reason, display: reason });
}

/**
 * A file pasted or dropped onto one of the checkout's terminals, kept in
 * `pasted/` of its folder on ITS machine: the program in the terminal (Claude
 * Code) runs there, and reads the file by its path. The file's path, which the
 * page pastes into the terminal. `name` is the browser's, made safe for a path.
 */
export async function keepPasted(addr: string, name: string, bytes: Buffer): Promise<string> {
  const safe = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+/, '').slice(-80) || 'pasted';
  const file = `${new Date().toISOString().replace(/[:.]/g, '-')}-${safe}`;
  const reason = `keep a pasted file in ${addr}`;
  // As base64 on stdin: the command runners carry text, and an ssh host is reached the same way.
  return (await runIn(addr, 'sh', ['-c', `${DIR} && mkdir -p "$d/pasted" && f="$d/pasted/${file}" && base64 -d > "$f" && printf %s "$f"`], { reason, display: reason, stdin: bytes.toString('base64') })).trim();
}
