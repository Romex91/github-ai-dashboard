// The other dashboards this one sees: what each says about itself at
// `/api/peer`, read by the host watch (host-watch.ts) of the machine it runs
// on. Nothing is exchanged and nothing is decided here: which machine is the
// main host is one line of the settings gist (settings-sync.ts), and a
// display does whatever its main says (peer-link.ts).
import { PORT } from '../lib/ports.ts';
import { ssh } from '../lib/helpers.ts';

/** The port the dashboard on a host listens on: the same as this one's, unless a test says otherwise. */
export const PEER_PORT = process.env.GHD_PEER_PORT || String(PORT);

/** What a dashboard says about itself at `/api/peer`. */
export interface PeerInfo {
  /** Its machine's name (machine-name.ts). */
  name: string;
  /** package.json's version: a display on another version than its main's waits until it is updated. */
  version: string;
  /** Its dashboard's port. */
  port: number;
  /** The main host: itself, or the machine it is a display of. */
  main: string;
  /** The names of the machines it has connected over ssh. */
  connects: string[];
  /** It met another main host and waits for the user to pick one of the two: it is no one's main until then. */
  paused?: boolean;
  /** The ports a main opens on its machine (port-forwards.ts openHere): its displays hold a tunnel to each (display-ports.ts), but to none from their own machine. */
  ports?: MainPort[];
}

/** A port a main opens: the URL it opens at there, and the name of the machine it comes from. */
export interface MainPort { url: string; machine: string }

/**
 * The name of another dashboard that is a main host itself, or null. What a display says of its main is hearsay: with the main off and
 * this machine made the main, a display still named the old one, and this one paused to ask about it again after every pick.
 */
export function mainOf(info: PeerInfo, me: string): string | null {
  return info.paused || info.main !== info.name || info.main === me ? null : info.name;
}

/** One other dashboard, and the ssh alias this one reaches it by. */
interface Other { info: PeerInfo; alias: string }

export class Peering {
  private readonly others = new Map<string, Other>();
  private readonly me: () => PeerInfo;
  /** Run after the host watch said something new about another dashboard. */
  onChange: () => void = () => undefined;

  constructor(me: () => PeerInfo) { this.me = me; }

  /** What `/api/peer` answers. */
  info(): PeerInfo { return this.me(); }

  /** The watch of `alias` printed its dashboard's answer, or nothing: there is none, or the watch ended. */
  seen(alias: string, json: string | null): void {
    for (const [name, other] of this.others) if (other.alias === alias) this.others.delete(name);
    if (json) {
      const info = JSON.parse(json) as PeerInfo;
      this.others.set(info.name, { info, alias });
    }
    this.onChange();
  }

  /** Every other dashboard this machine's ssh hosts run, with the alias it is reached by. */
  list(): Other[] { return [...this.others.values()]; }

  /** The ssh alias this machine reaches the dashboard on `name` by, or null. */
  aliasOf(name: string): string | null { return this.others.get(name)?.alias ?? null; }

  /** What the dashboard on `name` last said about itself. */
  other(name: string): PeerInfo | null { return this.others.get(name)?.info ?? null; }
}

/**
 * The dashboards `hosts` run, each asked once and all at the same time: what
 * a machine with ssh hosts looks at before it does any work. A host without a
 * dashboard answers nothing; one ssh cannot reach is left out (the hosts list
 * says why, helpers.ts heard()).
 */
export async function lookAround(hosts: string[]): Promise<{ alias: string; info: PeerInfo }[]> {
  const asked = await Promise.allSettled(hosts.map(async (alias) => {
    const json = await ssh(alias, `curl -sf -m 3 http://localhost:${PEER_PORT}/api/peer || true`, { reason: 'is there a dashboard', timeout: 10_000 });
    return json.trim() ? [{ alias, info: JSON.parse(json) as PeerInfo }] : [];
  }));
  return asked.flatMap((answer) => (answer.status === 'fulfilled' ? answer.value : []));
}

/** Say `path` to the dashboard on `alias` (port `port`), over ssh, from its own loopback: the handshake of two main hosts. */
export async function tell(alias: string, port: number, path: string): Promise<void> {
  await ssh(alias, `curl -sf -m 5 -X POST 'http://localhost:${port}${path}'`, { reason: 'tell the other main host', timeout: 15_000 });
}
