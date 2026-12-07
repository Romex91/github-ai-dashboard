// The name of a machine: how every dashboard names it, whichever machine it
// runs on. A checkout is `<machine>:<path>` (checkoutId, shared/types.ts) on
// the page, in Settings (ignored and hidden checkouts) and in an artifact's
// link, so two dashboards draw and match the same things the same way. The
// ssh alias stays what a host is REACHED by; the name is what it is.
import { runCmd } from '../lib/helpers.ts';

/**
 * The shell that prints a machine's name, run on it: a Mac's LocalHostName
 * (System Settings › General › Sharing, also its `.local` name), elsewhere the
 * short host name. The walk of an ssh host prints it (repo-scan.ts).
 * GHD_MACHINE_NAME, when set where it runs, stands in for it: the A/B
 * containers (one fixed name, not Docker's random one), their fake ssh host,
 * a second dashboard on one machine in a test.
 */
export const MACHINE_NAME_SH = '{ [ -n "${GHD_MACHINE_NAME:-}" ] && printf \'%s\\n\' "$GHD_MACHINE_NAME" || scutil --get LocalHostName 2>/dev/null || hostname -s; }';

/** This machine's name, the same way. */
export async function thisMachineName(): Promise<string> {
  return (await runCmd('sh', ['-c', MACHINE_NAME_SH], { reason: 'machine name' })).trim();
}
