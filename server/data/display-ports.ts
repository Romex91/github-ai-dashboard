// A display's tunnels to its main's ports (peer-link.ts names the main).
//
// A port link on a page says where the port opens on the machine whose browser
// shows the page. The main holds its ports on ITS loopback (port-forwards.ts),
// so a display's browser opening `localhost:3000` reached the display's own
// server on 3000, not the port the link named (linux-fast, 2026-12-11).
//
// So the display holds one `ssh -L` per port the main opens, onto the main's
// `localhost:<its local port>`, at the same number here or not at all (a busy
// one fails, and the agent that asked is refused: port-forwards.ts), and tells
// the main where each one opens: the
// main draws the display's pages with those URLs (PortForwards.forDisplay).
//
// The main says which ports it opens in its `/api/peer` (PeerInfo.ports), which
// the display's link already hears on every change: nothing is asked on a timer.
// Only a display that holds its link itself (an ssh alias of the main) can;
// one whose link the main holds (`-R`) says each port failed, and why.
import { closeTunnel, localPorts, openTunnel, type DisplayPort, type Tunnel } from './port-forwards.ts';
import { machineName } from './machine-name.ts';
import type { MainPort } from './peer.ts';

export class DisplayPorts {
  /** By the port's URL on the main. */
  private readonly held = new Map<string, Tunnel>();
  private readonly alias: string | null;
  private readonly main: string;
  /** Tell the main where each of its ports opens here. */
  private readonly tell: (ports: DisplayPort[]) => Promise<void>;

  constructor(main: string, alias: string | null, tell: (ports: DisplayPort[]) => Promise<void>) {
    this.main = main;
    this.alias = alias;
    this.tell = tell;
  }

  /** One change at a time: two quick ones would open the same tunnel twice. */
  private queue: Promise<void> = Promise.resolve();

  /** The main opens exactly these now: hold a tunnel to each, close the rest, and say where they open. */
  want(ports: MainPort[]): void {
    this.queue = this.queue.then(() => this.hold(ports)).catch((err: Error) => console.error(`ports of ${this.main}: could not be held here —`, err.message));
  }

  private async hold(ports: MainPort[]): Promise<void> {
    const urls = ports.map((port) => port.url);
    for (const [at, tunnel] of this.held) {
      if (urls.includes(at)) continue;
      closeTunnel(tunnel);
      this.held.delete(at);
    }
    for (const at of urls) {
      const held = this.held.get(at);
      if (held && held.state !== 'failed') continue;
      if (held) closeTunnel(held);
      const remote = Number(new URL(at).port);
      // A port from this machine is already here, at its own number: a tunnel onto it would find it busy, and the
      // agent that asked for it was refused (linux-fast, 2026-12-16: twin servers on 7200/7202).
      if (ports.find((port) => port.url === at)?.machine === machineName()) {
        this.held.set(at, { url: `http://localhost:${remote}`, state: 'open', child: null });
        continue;
      }
      if (!this.alias) {
        this.held.set(at, { url: null, state: 'failed', error: `${this.main} holds this display's link, so ${machineName()} has no ssh to ${this.main} to forward its ports through`, child: null });
        continue;
      }
      let tunnel: Tunnel | null = null;
      tunnel = await openTunnel(this.alias, remote, localPorts(this.held.values()), () => { if (tunnel && this.held.get(at) === tunnel) this.said(); });
      this.held.set(at, tunnel);
    }
    this.said();
  }

  private said(): void {
    const ports = [...this.held].map(([at, { url, state, error }]) => ({ at, url, state, ...(error ? { error } : {}) }));
    this.tell(ports).catch((err: Error) => console.error(`ports of ${this.main}: could not say where they open here —`, err.message));
  }
}
