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
// `-L 127.0.0.1:<port>:localhost:<port>`: the same number here, and on every
// display (display-ports.ts), or not at all. A port busy here or on a display
// fails, and `scripts/ports forward` refuses it: so the address an agent writes
// in a report, its own host name and that port, opens on every machine the user
// looks from (the user, 2026-12-16). The ssh runs `cat` on the host instead of `-N`: when the
// dashboard goes, cat's input closes, cat ends, and the forward with it — no
// tunnel outlives the dashboard holding a port.
//
// What is held follows what is asked, every round (refresh()): a port asked
// for and not held is opened, one held and no longer asked for is closed, one
// whose ssh ended is opened again at the next round. One that no server answered
// on its machine for UNSERVED_MS is no longer asked for: its agent stopped the
// server and forgot the port, or ended (the user, 2026-12-23: two such ports kept
// another agent's servers off this machine for days). Where each one opens is
// written back next to the list, `ports-open.md` (port, URL or -, state), for
// `scripts/ports`: its state is the worst of here and every display's.
import { createServer } from 'node:net';
import type { ChildProcess } from 'node:child_process';
import { shOn, spawnSsh } from '../lib/helpers.ts';
import type { PortForward } from '../../shared/types.ts';
import { machineName } from './machine-name.ts';
import type { MainPort } from './peer.ts';

/** The dashboard's state folder on every machine: ports.md and ports-open.md are in it. */
const PORTS_DIR = '"$HOME/.local/state/github-ai-dashboard"';
/** An ssh that still stands this long after it started has its forward: ExitOnForwardFailure ends it at once otherwise. */
const SETTLE_MS = 1500;

/** Time enough to start a server after asking for its port, or to restart it. */
const UNSERVED_MS = 10 * 60_000;

/** One port a machine asks to show the user, and whether a server there answers on it now. */
interface PortAsk { port: number; by: string; served: boolean }

interface Held extends PortForward { child: ChildProcess | null }

const where = (host: string | null): string => (host ? ` on ${host}` : '');

/** The ports `host` (null: this machine) asks for. One command. */
async function portAsks(host: string | null): Promise<PortAsk[]> {
  const reason = `ports asked for${where(host)}`;
  // bash, for its /dev/tcp: `localhost` as the forward's ssh reaches it, on IPv4 or IPv6.
  const script = `[ -f ${PORTS_DIR}/ports.md ] || exit 0; while IFS='\t' read -r port by at; do bash -c '</dev/tcp/localhost/$1' bash "$port" 2>/dev/null && served=1 || served=0; printf '%s\\t%s\\t%s\\n' "$port" "$by" "$served"; done < ${PORTS_DIR}/ports.md`;
  const text = await shOn(host, script, { reason, display: reason });
  return text.split('\n').flatMap((line) => {
    const [port = '', by = '', served = ''] = line.split('\t');
    const number = Number(port);
    return Number.isInteger(number) && number >= 1 && number <= 65535 ? [{ port: number, by: by || 'agent', served: served === '1' }] : [];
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
 * `localhost:<remote>` of `alias`, held at the same number here, with an ssh of
 * its own that runs `cat` (it ends when this process does). That number busy
 * here, or held for another machine (`taken`): `failed`, and no other number.
 * `changed` runs once it settled open, and when it ended: then it is
 * `failed`, with ssh's last word.
 */
export async function openTunnel(alias: string, remote: number, taken: Set<number>, changed: () => void): Promise<Tunnel> {
  const local = remote;
  if (taken.has(local) || !await free(local)) return { url: null, state: 'failed', error: `port ${local} is busy on ${machineName()}`, child: null };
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

  /** Since when no server answers on a port asked for, by machine and port. */
  private readonly unserved = new Map<string, number>();

  /** Read what `host` asks for now, and hold exactly that, less what nobody serves any more. */
  async refresh(host: string | null): Promise<void> {
    const asks = await portAsks(host);
    const kept: PortAsk[] = [];
    for (const ask of asks) {
      const key = `${host ?? ''}\0${ask.port}`;
      if (ask.served) this.unserved.delete(key);
      else if (!this.unserved.has(key)) this.unserved.set(key, Date.now());
      if (Date.now() - (this.unserved.get(key) ?? Date.now()) < UNSERVED_MS) { kept.push(ask); continue; }
      this.unserved.delete(key);
      await changePort(host, ask.port, 'close', ask.by);
    }
    await this.want(host, kept);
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

  /** By machine: the last write of its ports-open.md. One at a time: two at once share the file's `.new` and one fails. */
  private readonly writing = new Map<string | null, Promise<void>>();

  private changed(host: string | null): void {
    const write = (this.writing.get(host) ?? Promise.resolve())
      .then(() => writePortsOpen(host, this.of(host).map((port) => this.everywhere(port))))
      .catch((err: Error) => console.error(`ports${where(host)}: could not write ports-open.md —`, err.message));
    this.writing.set(host, write);
  }

  private async open(host: string, ask: PortAsk, mine: Map<number, Held>): Promise<void> {
    const taken = localPorts([...this.held.values()].flatMap((ports) => [...ports.values()]));
    let held: Held | null = null;
    const tunnel = await openTunnel(host, ask.port, taken, () => { if (held && mine.get(ask.port) === held) this.changed(host); });
    // The tunnel object IS the row: its state and URL change in place as ssh settles or ends.
    held = Object.assign(tunnel, { port: ask.port, by: ask.by });
    mine.set(ask.port, held);
  }

  /**
   * Every port this machine opens now: the URL it opens at here, what a display forwards to (peer.ts PeerInfo.ports),
   * and the name of the machine it comes from (`nameOf` its host), which needs no tunnel to its own port.
   */
  openHere(nameOf: (host: string | null) => string): MainPort[] {
    return [...this.held].flatMap(([host, ports]) => [...ports.values()].filter((held) => held.state === 'open' && held.url).map((held) => ({ url: held.url!, machine: nameOf(host) })))
      .sort((a, b) => a.url.localeCompare(b.url));
  }

  /** What each display said about the ports it holds: by its machine's name. */
  private readonly displays = new Map<string, DisplayPort[]>();

  /** The display `viewer` holds these of this machine's ports (by their URL here) now: the agents of every machine hear it. */
  displaySaid(viewer: string, ports: DisplayPort[]): void {
    this.displays.set(viewer, ports);
    for (const host of this.held.keys()) this.changed(host);
  }

  /**
   * `port` as it stands on every machine the user looks from: failed when it
   * failed here or on a display, with where; opening while a display has not
   * said yet; else as here.
   */
  private everywhere(port: PortForward): PortForward {
    if (port.state !== 'open' || !port.url) return port;
    for (const [viewer, held] of this.displays) {
      const there = held.find((one) => one.at === port.url);
      if (!there) return { ...port, state: 'opening' };
      if (there.state === 'failed') return { ...port, state: 'failed', error: there.error ?? `could not be opened on ${viewer}` };
      if (there.state !== 'open') return { ...port, state: there.state };
    }
    return port;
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
