// The other dashboards this one sees: what each says about itself at
// `/api/peer`, read by the host watch (host-watch.ts) of the machine it runs
// on. Nothing is exchanged and nothing is decided here: which machine is the
// main host is one line of the settings gist (settings-sync.ts), and a
// display does whatever its main says (peer-link.ts).

/** The port the dashboard on a host listens on: the same as this one's, unless a test says otherwise. */
export const PEER_PORT = process.env.GHD_PEER_PORT || process.env.PORT || '7777';

/** What a dashboard says about itself at `/api/peer`. */
export interface PeerInfo {
  /** Its machine's name (machine-name.ts). */
  name: string;
  /** package.json's version: a display on another version than its main's waits until it is updated. */
  version: string;
  /** Its dashboard's port; its artifacts are one up. */
  port: number;
  /** The main host: itself, or the machine it is a display of. */
  main: string;
  /** The names of the machines it has connected over ssh. */
  connects: string[];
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

