// The cooperation log of a checkout: one file the agents working there write
// what they do into (`coop log`, in the github-ai-dashboard-superpowers skill).
// The dashboard never reads or writes it. It only ends it: the log describes
// one stretch of work, and that is over when the checkout's last terminal
// closes or another branch is checked out there.
//
// Next to it are the statuses of that stretch (`status set`, checkout-status.ts)
// and what the VS Code picker keeps (which terminal holds which
// session); they go with it, for the same reason.
import { runIn } from '../lib/helpers.ts';

const SCRIPT = 'd="$(git rev-parse --absolute-git-dir)/ai-dashboard" && rm -rf "$d/cooperation.md" "$d/status.md" "$d/vscode-terminals"';

/** Delete the log of the checkout at `addr` (a clone address). Nothing happens when it has none. */
export async function forget(addr: string): Promise<void> {
  const reason = `end the cooperation log of ${addr}`;
  await runIn(addr, 'sh', ['-c', SCRIPT], { reason, display: reason });
}
