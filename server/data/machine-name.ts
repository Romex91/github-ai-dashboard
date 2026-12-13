// The name of a machine: how every dashboard names it, whichever machine it
// runs on. A checkout is `<machine>:<path>` (checkoutId, shared/types.ts) on
// the page, in Settings (ignored and hidden checkouts) and in an artifact's
// link, so two dashboards draw and match the same things the same way. The
// ssh alias stays what a host is REACHED by; the name is what it is.
import { runCmd, shOn } from '../lib/helpers.ts';

/**
 * The shell that prints a machine's name, run on it: a Mac's LocalHostName
 * (System Settings › General › Sharing, also its `.local` name), elsewhere the
 * short host name. The walk of an ssh host prints it (repo-scan.ts).
 * GHD_MACHINE_NAME, when set where it runs, stands in for it: the A/B
 * containers (one fixed name, not Docker's random one), their fake ssh host,
 * a second dashboard on one machine in a test.
 */
export const MACHINE_NAME_SH = '{ [ -n "${GHD_MACHINE_NAME:-}" ] && printf \'%s\\n\' "$GHD_MACHINE_NAME" || scutil --get LocalHostName 2>/dev/null || hostname -s; }';

/** The ssh alias found to reach each machine, by its name: asked once per process. */
const aliases = new Map<string, string>();

/**
 * Which of `hosts` (this machine's ssh aliases) reaches the machine named
 * `name`, asking each its name: the alias that IS the name first, then its
 * `.local`, then the rest, one at a time, stopping at the first that answers
 * with `name`. For a dashboard that walks no hosts (a display, peer-link.ts),
 * which has no walk to have learned it from. None of them: null, and why each
 * did not answer is the caller's to say.
 */
export async function sshAliasNamed(name: string, hosts: string[]): Promise<{ alias: string | null; failures: string[] }> {
  const known = aliases.get(name);
  if (known) return { alias: known, failures: [] };
  const rank = (host: string): number => (host === name ? 0 : host === `${name}.local` ? 1 : 2);
  const failures: string[] = [];
  for (const host of [...hosts].sort((a, b) => rank(a) - rank(b))) {
    const answer = await shOn(host, MACHINE_NAME_SH, { reason: `which machine ${host} is`, display: `ssh ${host} <machine name>` })
      .then((out) => out.trim(), (err: Error) => { failures.push(`${host}: ${err.message}`); return ''; });
    if (answer === name) {
      aliases.set(name, host);
      return { alias: host, failures: [] };
    }
  }
  return { alias: null, failures };
}

/** This machine's name, the same way. */
export async function thisMachineName(): Promise<string> {
  return (await runCmd('sh', ['-c', MACHINE_NAME_SH], { reason: 'machine name' })).trim();
}

let known = '';
/** Set once at start (GithubService.init): what a message names this machine by. */
export function setMachineName(name: string): void { known = name; }
/** This machine's name for a message: a page may be looked at on another machine, so never "this machine". */
export function machineName(): string { return known || 'the dashboard\'s machine'; }
