// A display's way to its main host (settings-sync.ts names it): two ports on the display's
// loopback that lead to the main's dashboard and artifacts server. The server
// pipes every request a display's page makes through them (server.ts).
//
//   display port + 2  →  the main's dashboard port
//   display port + 3  →  the main's artifacts port
//
// One ssh carries them. The display holds it (`-L`) when it has the main
// connected over ssh; otherwise the main holds it onto the display (`-R`,
// holdReverse). Either way nothing else is opened: no new port listens on the
// network, and the main still sees its requests come from its own loopback.
//
// The display's ssh also runs a small script on the main that says every few
// seconds whether the main's dashboard answers (`up` / `down`), and prints its
// `/api/peer` when that changes, as the host watch does: that is how a display
// learns its main went away, which version the main runs, and when the main
// itself became another machine's display, without asking
// on a timer of its own. Without its own ssh, the display asks the same
// question itself, every round, through the main's link: nothing else can tell it.
import type { ChildProcess } from 'node:child_process';
import { get } from 'node:http';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { spawnSsh } from '../lib/helpers.ts';
import { readJson, writeJson } from '../lib/json-file.ts';
import type { MainPort, PeerInfo } from './peer.ts';

/** This machine as a display: which machine is its main, how it reaches it, and the main's ports. Per machine: never synced. */
export interface PeerLink {
  main: string;
  /** The ssh alias of the main, or null: then the main holds the link (`-R`). */
  alias: string | null;
  /** The main's dashboard port; its artifacts are one up. */
  port: number;
}

export class PeerLinkStore {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'peer-link.json'); }
  read(): PeerLink | null { return readJson<PeerLink | null>(this.file, null); }
  write(link: PeerLink): void { writeJson(this.file, link); }
  clear(): void { rmSync(this.file, { force: true }); }
}

/**
 * This machine paused: it was a main host and met another (settings-sync.ts).
 * Decided at start, like a display: a paused machine runs no work and every
 * page asks the user which of the two is the main host. Per machine: never synced.
 */
export interface Paused { other: string; alias: string | null; port: number }

export class PauseStore {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'peer-pause.json'); }
  /** The other main host, and the ssh alias this machine reaches it by (null: it cannot), or null when not paused. */
  read(): Paused | null { return readJson<Paused | null>(this.file, null); }
  write(paused: Paused): void { writeJson(this.file, paused); }
  clear(): void { rmSync(this.file, { force: true }); }
}

/** The pauses between tries of a main that does not answer: 5 s, doubling, at most 30 s. */
const backoff = (attempt: number): number => Math.min(30_000, 5_000 * 2 ** Math.max(0, attempt - 1));
const ROUND_SECONDS = 3;

/** What the display knows about its link: up, or how long and how many times it has tried; and the main's version once it said. */
export interface LinkState { up: boolean; attempts: number; downSince: number | null; version: string | null }

/**
 * The display's side. With an alias it holds the ssh (`-L`) and starts it
 * again when it ends; without one it can only find out whether the main's
 * reverse link is there, by connecting to the port.
 */
export class MainLink {
  private child: ChildProcess | null = null;
  private retry: NodeJS.Timeout | undefined;
  private state: LinkState = { up: false, attempts: 0, downSince: Date.now(), version: null };
  /** With its own ssh the script says `down` every round; a try is counted on the same backoff as the other way. */
  private countAt = 0;
  /** Requests waiting for the link to be up again (whenUp). */
  private readonly waiting = new Set<() => void>();
  private readonly link: PeerLink;
  private readonly myPort: number;
  /** Run when the main stops answering: requests still waiting on it are cut, so their pages show the waiting page. */
  onDown: () => void = () => undefined;
  /** Run when the main says another machine is the main host now: this display follows it, rather than show it through the old one. */
  onMoved: (main: string) => void = () => undefined;
  /** Run each time the main says what it is: the ports it opens (URLs there), for the display to hold tunnels to. */
  onPorts: (ports: MainPort[]) => void = () => undefined;

  constructor(link: PeerLink, myPort: number) {
    this.link = link;
    this.myPort = myPort;
  }

  /** The main's `/api/peer`, or nothing: its version is what a display checks against its own, its main whom it follows. */
  private said(json: string): void {
    if (!json) return;
    const info = JSON.parse(json) as PeerInfo;
    this.state.version = info.version;
    if (info.main !== this.link.main) this.onMoved(info.main);
    // Every time, changed or not: a main that restarted said the same and forgot what this display told it.
    else this.onPorts(info.ports ?? []);
  }

  get dashboardPort(): number { return this.myPort + 2; }
  get artifactsPort(): number { return this.myPort + 3; }
  status(): LinkState { return { ...this.state }; }

  /** True once the link is up, false after `ms` without: a main that restarts is back within seconds. */
  whenUp(ms: number): Promise<boolean> {
    if (this.state.up) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (up: boolean): void => { clearTimeout(timer); this.waiting.delete(wake); resolve(up); };
      const wake = (): void => done(true);
      const timer = setTimeout(() => done(false), ms);
      this.waiting.add(wake);
    });
  }

  start(): void { this.attempt(); }

  /** A request through the link failed to connect: the link is down until it is seen up again. */
  failed(): void {
    if (!this.state.up) return;
    this.down();
    // With its own ssh, the script on the main says when it is back; without, the port is tried again.
    if (!this.link.alias) this.schedule();
  }

  private down(): void {
    if (this.state.up) {
      console.error(`main host ${this.link.main}: unreachable — trying again`);
      this.state = { up: false, attempts: 0, downSince: Date.now(), version: this.state.version };
      this.countAt = 0;
      this.onDown();
    }
  }

  private up(): void {
    if (!this.state.up) console.log(`main host ${this.link.main}: connected`);
    this.state = { up: true, attempts: 0, downSince: null, version: this.state.version };
    for (const wake of [...this.waiting]) wake();
  }

  private schedule(): void {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.attempt(), backoff(this.state.attempts));
  }

  private attempt(): void {
    this.state.attempts += 1;
    if (!this.link.alias) {
      // The main holds the link (`-R`), so the port here is this machine's sshd, which takes a connection
      // even while the main sleeps and then holds it forever. Only an answer says the main is there:
      // asked every round while it answers, on the backoff while it does not. A timer, because there is nothing to watch.
      const next = () => { if (this.state.up) { clearTimeout(this.retry); this.retry = setTimeout(() => this.attempt(), ROUND_SECONDS * 1000); } else this.schedule(); };
      const ask = get({ host: '127.0.0.1', port: this.dashboardPort, path: '/api/peer', timeout: 3000 }, (answer) => {
        let body = '';
        answer.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
        answer.on('end', () => {
          if (answer.statusCode === 200) { this.said(body); this.up(); } else this.down();
          next();
        });
      });
      ask.on('timeout', () => ask.destroy());
      ask.on('error', () => { this.down(); next(); });
      return;
    }
    // Every round says up or down, which is also what ends the script once nobody reads it (a broken pipe).
    const script = `was=\nwhile :; do\n  now=$(curl -sf -m 2 http://localhost:${this.link.port}/api/peer 2>/dev/null | tr -d '\\n')\n`
      + `  if [ "$now" != "$was" ]; then printf 'peer %s\\n' "$now"; was=$now; fi\n`
      + `  if [ -n "$now" ]; then echo up; else echo down; fi\n  sleep ${ROUND_SECONDS}\ndone\n`;
    const ssh = spawnSsh(this.link.alias, [
      '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2',
      // ControlMaster would hand the forwards to an existing master that outlives this child; this link is its own connection.
      '-o', 'ControlPath=none',
      '-L', `127.0.0.1:${this.dashboardPort}:localhost:${this.link.port}`,
      '-L', `127.0.0.1:${this.artifactsPort}:localhost:${this.link.port + 1}`,
    ], 'sh');
    this.child = ssh;
    let pending = '';
    ssh.stdout!.on('data', (chunk: Buffer) => {
      const lines = (pending + chunk.toString('utf8')).split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (line === 'up') this.up();
        // The ssh stands, but the main's dashboard does not answer: one more try, counted.
        else if (line === 'down') {
          this.down();
          if (Date.now() >= this.countAt) { this.state.attempts += 1; this.countAt = Date.now() + backoff(this.state.attempts); }
        }
        else if (line.startsWith('peer')) this.said(line.slice('peer '.length));
      }
    });
    ssh.on('error', (err) => console.error(`main host ${this.link.main}: could not start ssh —`, err.message));
    ssh.on('close', () => {
      if (this.child !== ssh) return;
      this.child = null;
      this.down();
      this.schedule();
    });
    ssh.stdin!.on('error', () => undefined);
    ssh.stdin!.end(script);
  }
}

/**
 * The main's side, when the display cannot reach it: the main puts the two
 * ports on the display's loopback (`-R`), and holds them until stop().
 */
export function holdReverse(alias: string, displayPort: number, myPort: number): () => void {
  let child: ChildProcess | null = null;
  let retry: NodeJS.Timeout | undefined;
  let stopped = false;
  let attempts = 0;
  const open = (): void => {
    child = spawnSsh(alias, [
      '-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2', '-o', 'ControlPath=none',
      '-R', `127.0.0.1:${displayPort + 2}:localhost:${myPort}`,
      '-R', `127.0.0.1:${displayPort + 3}:localhost:${myPort + 1}`,
    ], null);
    const started = Date.now();
    child.on('close', () => {
      if (stopped) return;
      // A link that stood for a minute was fine; its next try starts the count again.
      attempts = Date.now() - started > 60_000 ? 1 : attempts + 1;
      retry = setTimeout(open, backoff(attempts));
    });
  };
  open();
  return () => { stopped = true; clearTimeout(retry); child?.kill(); };
}
