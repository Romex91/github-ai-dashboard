// Whether the terminals of a checkout are being worked in.
//
// The service looks at every checkout's terminals once per SAMPLE_MS and hands
// what they show to sample(). A checkout whose screens changed within the last
// QUIET_MS is `active`: someone, or an agent, is at work there. One whose
// screens stood still that long is `frozen`.
//
// `report` is what the in-depth judge is asked again on: once each time a
// checkout goes from one state to the other, and once per REPORT_MS for as long
// as it stays active.
//
// No tmux, no clock and no timer in here: screens and the time come in, a state
// and reports go out — which is what lets a test drive it.
import type { TerminalActivityState } from '../../shared/types.ts';

/** How often the service looks. Three looks fit in QUIET_MS, so one slow look does not freeze a busy terminal. */
export const SAMPLE_MS = 20 * 1000;
/** Screens that stood still this long are frozen. */
export const QUIET_MS = 60 * 1000;
/** While a checkout stays active, it is reported again this often. */
export const REPORT_MS = 5 * 60 * 1000;

interface Seen {
  screen: string;
  /** When the screens last read differently from the look before. -Infinity: never, since they were first seen. */
  changedAt: number;
  state: TerminalActivityState;
  reportedAt: number;
  /** When the screens went from standing still to changing: the start of the work going on now. */
  activeSince: number;
}

export class TerminalActivity {
  /** By clone address. */
  private seen = new Map<string, Seen>();
  private readonly report: (addr: string, state: TerminalActivityState) => void;

  constructor(report: (addr: string, state: TerminalActivityState) => void) {
    this.report = report;
  }

  /**
   * One look at one machine: `screens` is what the terminals of each of its
   * checkouts show now, by clone address — every checkout of the machine that
   * has a terminal, and no other. `owns` says which addresses are that
   * machine's, so a checkout whose last terminal closed is forgotten while the
   * other machines' are left alone.
   *
   * A checkout seen for the first time is frozen, and that is not a report:
   * nothing is known to have changed in it yet.
   */
  sample(owns: (addr: string) => boolean, screens: Map<string, string>, now: number): void {
    for (const addr of this.seen.keys()) if (owns(addr) && !screens.has(addr)) this.seen.delete(addr);
    for (const [addr, screen] of screens) {
      const was = this.seen.get(addr);
      if (!was) {
        this.seen.set(addr, { screen, changedAt: -Infinity, state: 'frozen', reportedAt: now, activeSince: now });
        continue;
      }
      if (screen !== was.screen) {
        if (now - was.changedAt >= QUIET_MS) was.activeSince = now;
        was.screen = screen;
        was.changedAt = now;
      }
      const state: TerminalActivityState = now - was.changedAt < QUIET_MS ? 'active' : 'frozen';
      const due = state !== was.state || (state === 'active' && now - was.reportedAt >= REPORT_MS);
      if (!due) continue;
      was.state = state;
      was.reportedAt = now;
      this.report(addr, state);
    }
  }

  /** The state of the checkout at `addr`, or null when it has no terminal. */
  state(addr: string): TerminalActivityState | null {
    return this.seen.get(addr)?.state ?? null;
  }

  /** How long ago the screens of the checkout at `addr` last changed, or null when they were never seen to. */
  quietFor(addr: string, now: number): number | null {
    const changedAt = this.seen.get(addr)?.changedAt ?? -Infinity;
    return changedAt === -Infinity ? null : now - changedAt;
  }

  /** How long the terminals of the checkout at `addr` have been at work without standing still for QUIET_MS; null when they stand still now. */
  activeFor(addr: string, now: number): number | null {
    const seen = this.seen.get(addr);
    return seen?.state === 'active' ? now - seen.activeSince : null;
  }

  /** Every checkout that has a terminal, with its state. */
  states(): [string, TerminalActivityState][] {
    return [...this.seen].map(([addr, { state }]) => [addr, state]);
  }
}
