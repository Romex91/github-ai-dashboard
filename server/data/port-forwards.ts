// The ports each machine asks to show the user, held open on this one.
//
// A port belongs to a machine, not to a checkout: two checkouts there cannot
// both serve on 3000. So the list is one per machine, `ports.md` in the
// dashboard's state folder there (PORTS_DIR), written by `scripts/ports` of
// the github-ai-dashboard-superpowers skill — one line per port: the port, who
// asked, when (epoch s), tab-separated. Every checkout of that machine shows
// all of them on its terminals page. Change the script and this file together.
//
// This machine's ports need nothing: they are already here, and the page only
// links them. An ssh host's port gets one ssh of its own,
// `-L 127.0.0.1:<local>:localhost:<port>`, with <local> the same number when it
// is free here and the next free one when not (two hosts' dev servers on 3000
// both open). The ssh runs `cat` on the host instead of `-N`: when the
// dashboard goes, cat's input closes, cat ends, and the forward with it — no
// tunnel outlives the dashboard holding a port.
//
// What is held follows what is asked, every round (refresh()): a port asked
// for and not held is opened, one held and no longer asked for is closed, one
// whose ssh ended is opened again at the next round. Where each one opens is
// written back next to the list, `ports-open.md` (port, URL or -, state), for
// `scripts/ports list`.
import { createServer } from 'node:net';
import type { ChildProcess } from 'node:child_process';
import { shOn, spawnSsh } from '../lib/helpers.ts';
import type { PortForward } from '../../shared/types.ts';
import { machineName } from './machine-name.ts';

/** The dashboard's state folder on every machine: ports.md and ports-open.md are in it. */
const PORTS_DIR = '"$HOME/.local/state/github-ai-dashboard"';
/** How far up from the asked number a free local port is looked for. */
const SEARCH = 50;
/** An ssh that still stands this long after it started has its forward: ExitOnForwardFailure ends it at once otherwise. */
const SETTLE_MS = 1500;

/** One port a machine asks to show the user. */
interface PortAsk { port: number; by: string }

interface Held extends PortForward { child: ChildProcess | null }

const where = (host: string | null): string => (host ? ` on ${host}` : '');

/** The ports `host` (null: this machine) asks for. One command. */
async function portAsks(host: string | null): Promise<PortAsk[]> {
  const reason = `ports asked for${where(host)}`;
  const text = await shOn(host, `cat ${PORTS_DIR}/ports.md 2>/dev/null; true`, { reason, display: reason });
  return text.split('\n').flatMap((line) => {
    const [port = '', by = ''] = line.split('\t');
    const number = Number(port);
    return Number.isInteger(number) && number >= 1 && number <= 65535 ? [{ port: number, by: by || 'agent' }] : [];
  });
}

/** Ask for `port` on `host`, as `scripts/ports forward` does, or stop asking (`close`). */
async function changePort(host: string | null, port: number, action: 'forward' | 'close', by: string): Promise<void> {
  const f = `${PORTS_DIR}/ports.md`;
  const script = action === 'forward'
    ? `mkdir -p ${PORTS_DIR} && { [ -f ${f} ] && cut -f1 ${f} | grep -qx ${port} || printf '%s\\t%s\\t%s\\n' ${port} ${by} "$(date +%s)" >> ${f}; }`
    : `[ -f ${f} ] || exit 0; { grep -v '^${port}\t' ${f} || true; } > ${f}.new && mv ${f}.new ${f}`;
  const reason = `${action} port ${port}${where(host)}`;
  await shOn(host, script, { reason, display: reason });
}

/** Tell the agents on `host` where each of its ports opens on this machine: ports-open.md, read by `scripts/ports list`. */
async function writePortsOpen(host: string | null, ports: PortForward[]): Promise<void> {
  const text = ports.map(({ port, url, state, error }) => `${port}\t${url ?? '-'}\t${(error ? `${state}: ${error}` : state).replace(/\s+/g, ' ')}`).join('\n');
  const reason = `write the open ports${where(host)}`;
  await shOn(host, `mkdir -p ${PORTS_DIR} && printf '%s\\n' '${text.replace(/'/g, '')}' | sed '/^$/d' > ${PORTS_DIR}/ports-open.md.new && mv ${PORTS_DIR}/ports-open.md.new ${PORTS_DIR}/ports-open.md`, { reason, display: reason });
}

/** Whether nothing listens on `port` of this machine's loopback. */
function free(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

/** One `ssh -L` held open: where it opens here, and how it stands. */
export interface Tunnel { url: string | null; state: PortForward['state']; error?: string; child: ChildProcess | null }

/** Every local port a tunnel in `tunnels` holds. */
export const localPorts = (tunnels: Iterable<Tunnel>): Set<number> => new Set([...tunnels].filter((tunnel) => tunnel.child && tunnel.url).map((tunnel) => Number(new URL(tunnel.url!).port)));

/**
 * `localhost:<remote>` of `alias`, held at the first port from `want` up that
 * is free here and not in `taken`, with an ssh of its own that runs `cat`
 * (it ends when this process does). `changed` runs once it settled open, and
 * when it ended: then it is `failed`, with ssh's last word.
 */
export async function openTunnel(alias: string, remote: number, want: number, taken: Set<number>, changed: () => void): Promise<Tunnel> {
  let local = 0;
  for (let port = want; port < want + SEARCH && port <= 65535; port++) {
    if (!taken.has(port) && await free(port)) { local = port; break; }
  }
  if (!local) return { url: null, state: 'failed', error: `no free port on ${machineName()} from ${want} to ${want + SEARCH - 1}`, child: null };
  const child = spawnSsh(alias, [
    '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2',
    // Its own connection: a forward handed to the shared master would outlive this child.
    '-o', 'ControlPath=none',
    '-L', `127.0.0.1:${local}:localhost:${remote}`,
  ], 'cat >/dev/null');
  const tunnel: Tunnel = { url: `http://localhost:${local}`, state: 'opening', child };
  const settle = setTimeout(() => {
    if (!tunnel.child) return;
    tunnel.state = 'open';
    changed();
  }, SETTLE_MS);
  child.on('error', (err) => { tunnel.error = err.message; });
  child.on('close', (code) => {
    clearTimeout(settle);
    if (!tunnel.child) return;
    tunnel.child = null;
    tunnel.url = null;
    tunnel.state = 'failed';
    tunnel.error = tunnel.error || child.stderrText().trim().split('\n').pop() || `ssh ended (exit ${code})`;
    changed();
  });
  return tunnel;
}

/** Let go of a tunnel: no `changed` after this. */
export function closeTunnel(tunnel: Tunnel): void {
  const { child } = tunnel;
  tunnel.child = null;
  child?.kill();
}

/** Where a display (another machine showing this dashboard) opens one of this machine's ports: by the port's URL here. */
export interface DisplayPort { at: string; url: string | null; state: PortForward['state']; error?: string }

export class PortForwards {
  /** By machine (null: this one), then by its port. */
  private readonly held = new Map<string | null, Map<number, Held>>();

  /** The ports of `host` as its checkouts' pages show them, by port number. */
  of(host: string | null): PortForward[] {
    return [...this.held.get(host)?.values() ?? []].sort((a, b) => a.port - b.port)
      .map(({ port, by, url, state, error }) => ({ port, by, url, state, ...(error ? { error } : {}) }));
  }

  /** Read what `host` asks for now, and hold exactly that. */
  async refresh(host: string | null): Promise<void> {
    await this.want(host, await portAsks(host));
  }

  /** The user asked from a terminals page to show `port` of `host`, or to stop: written where the agents ask too, and held at once. */
  async change(host: string | null, port: number, action: 'forward' | 'close'): Promise<void> {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Not a port: ${port}`);
    await changePort(host, port, action, 'user');
    await this.refresh(host);
  }

  /** The ports `host` asks for now: open the new ones and those whose ssh ended, close the ones no longer asked for. */
  private async want(host: string | null, asks: PortAsk[]): Promise<void> {
    const mine = this.held.get(host) ?? new Map<number, Held>();
    this.held.set(host, mine);
    let changed = false;
    for (const [port, held] of mine) {
      if (asks.some((ask) => ask.port === port)) continue;
      closeTunnel(held);
      mine.delete(port);
      changed = true;
    }
    for (const ask of asks) {
      const held = mine.get(ask.port);
      if (held && held.state !== 'failed') continue;
      if (!host) {
        if (held) continue;
        mine.set(ask.port, { port: ask.port, by: ask.by, url: `http://localhost:${ask.port}`, state: 'open', child: null });
      } else await this.open(host, ask, mine);
      changed = true;
    }
    if (!mine.size) this.held.delete(host);
    if (changed) this.changed(host);
  }

  private changed(host: string | null): void {
    writePortsOpen(host, this.of(host)).catch((err: Error) => console.error(`ports${where(host)}: could not write ports-open.md —`, err.message));
  }

  private async open(host: string, ask: PortAsk, mine: Map<number, Held>): Promise<void> {
    const taken = localPorts([...this.held.values()].flatMap((ports) => [...ports.values()]));
    let held: Held | null = null;
    const tunnel = await openTunnel(host, ask.port, ask.port, taken, () => { if (held && mine.get(ask.port) === held) this.changed(host); });
    // The tunnel object IS the row: its state and URL change in place as ssh settles or ends.
    held = Object.assign(tunnel, { port: ask.port, by: ask.by });
    mine.set(ask.port, held);
  }

  /** Every port this machine opens now, as the URL it opens at here: what a display forwards to (peer.ts PeerInfo.ports). */
  openHere(): string[] {
    return [...this.held.values()].flatMap((ports) => [...ports.values()]).filter((held) => held.state === 'open' && held.url).map((held) => held.url!).sort();
  }

  /** What each display said about the ports it holds: by its machine's name. */
  private readonly displays = new Map<string, DisplayPort[]>();

  /** The display `viewer` holds these of this machine's ports (by their URL here) now. */
  displaySaid(viewer: string, ports: DisplayPort[]): void {
    this.displays.set(viewer, ports);
  }

  /**
   * `ports` as a page on the display `viewer` shows them: each opens where that
   * display holds it. One it holds no tunnel for yet is `opening`: it is told
   * of every port this machine opens (PeerInfo.ports) and says back where it holds it.
   */
  forDisplay(ports: PortForward[], viewer: string): PortForward[] {
    const held = this.displays.get(viewer) ?? [];
    return ports.map((port) => {
      if (!port.url || port.state !== 'open') return port;
      const there = held.find((one) => one.at === port.url);
      if (!there) return { port: port.port, by: port.by, url: null, state: 'opening' as const };
      return { port: port.port, by: port.by, url: there.url, state: there.state, ...(there.error ? { error: there.error } : {}) };
    });
  }
}
