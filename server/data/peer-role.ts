// Two dashboards that see each other agree on ONE main host: it runs gh, git,
// claude and every decision; the other shows the main's dashboard. This file
// is only the rule, a pure function of what each says about itself
// (`/api/peer`) and the synced choice (`main-host.json`): both sides compute
// it from the same inputs, and so agree. peer.ts is what gathers the inputs.
import type { Pairing } from '../../shared/types.ts';

export type { Pairing };

/** What a dashboard says about itself at `/api/peer`. */
export interface PeerInfo {
  /** Its machine's name (machine-name.ts). */
  name: string;
  /** package.json's version: two dashboards pair only on the same one. */
  version: string;
  /** When its server started, in ms. */
  startedAt: number;
  /** Its dashboard's port; its artifacts are one up. */
  port: number;
  /** The names of the machines it has connected over ssh: the ones it can run commands on. */
  connects: string[];
  /** Each synced setting file and when it last changed (settings-sync.ts): a difference is what to exchange. */
  files: Record<string, number>;
  /** What it last heard from each other dashboard, by name (peer.ts stamp): an old one is told again. */
  knows: Record<string, string>;
}

/** The user's choice, synced with the other settings (latest wins). */
export interface MainHostSetting {
  /** The machine named the main host, or null before anyone chose. */
  main: string | null;
  /** Pairs answered "Not now" (pairKey): the question is not asked again until "ask again" in Settings. */
  declined: string[];
}

export const NO_CHOICE: MainHostSetting = { main: null, declined: [] };

/** Two machines as one key, the same from either side. */
export const pairKey = (a: string, b: string): string => [a, b].sort().join('+');

/**
 * Which of two dashboards is the main host. The machine a choice may name
 * must reach the other over ssh, or it could not run the other's git and
 * tmux. The offer is ordered: the one that connects the other first; when
 * both do, the one running longer; then the lower name.
 */
export function pairing(me: PeerInfo, other: PeerInfo, setting: MainHostSetting): Pairing {
  if (me.version !== other.version) return { kind: 'versions', other: other.name, mine: me.version, theirs: other.version };
  const reaches = (from: PeerInfo, to: PeerInfo) => from.connects.includes(to.name);
  const both = [me, other];
  const chosen = both.find((side) => side.name === setting.main);
  if (chosen) {
    const rest = chosen === me ? other : me;
    return reaches(chosen, rest)
      ? { kind: 'paired', other: other.name, main: chosen.name, display: rest.name }
      : { kind: 'unreachable', other: other.name, main: chosen.name };
  }
  // Answered already, for another machine: nothing to ask these two.
  if (setting.main) return { kind: 'elsewhere', other: other.name, main: setting.main };
  if (setting.declined.includes(pairKey(me.name, other.name))) return { kind: 'declined', other: other.name };
  const choices = both
    .filter((side) => reaches(side, side === me ? other : me))
    .sort((a, b) => a.startedAt - b.startedAt || (a.name < b.name ? -1 : 1))
    .map((side) => side.name);
  return { kind: 'ask', other: other.name, choices };
}

/** This machine's part in a pairing: main, display, or on its own. */
export function roleOf(me: string, state: Pairing | null): 'main' | 'display' | 'alone' {
  if (state?.kind !== 'paired') return 'alone';
  return state.main === me ? 'main' : 'display';
}
