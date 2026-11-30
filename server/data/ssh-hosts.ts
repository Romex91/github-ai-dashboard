// Which ssh hosts a data directory is connected to, and which ones this
// machine knows how to reach. The connecting itself — the walk of a host's
// clones — is GithubService's; this is only the list.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

/** Forges, not dev machines: an `ssh github.com` entry is there for git, and has no home directory to walk. */
const NOT_DEV_MACHINES = new Set(['github.com', 'gitlab.com', 'bitbucket.org', 'ssh.dev.azure.com']);

/**
 * A host as ssh takes it on the command line: an alias from ~/.ssh/config, a
 * name or an address, with an optional `user@`. Anything else is refused
 * before it gets near a command — a leading `-` would be read as an option.
 */
export function assertHostName(host: string): void {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.@:-]*$/.test(host)) throw new Error(`Not an ssh host name: ${JSON.stringify(host)}`);
}

/** Every concrete `Host` alias in ~/.ssh/config, in file order. Patterns (`*`, `?`, `!`) name no machine. */
export function configuredHosts(): string[] {
  const path = join(homedir(), '.ssh', 'config');
  if (!existsSync(path)) return [];
  const hosts = new Set<string>();
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = line.match(/^\s*Host\s+(.+)$/i);
    if (!match) continue;
    for (const name of match[1]!.trim().split(/\s+/)) {
      if (!/[*?!]/.test(name) && !NOT_DEV_MACHINES.has(name.toLowerCase())) hosts.add(name);
    }
  }
  return [...hosts];
}

/** The ssh hosts one data directory is connected to — per directory, like its period, so an A/B run has its own. */
export class SshHosts {
  private dir: string;
  constructor(dir: string) { this.dir = dir; }

  private get file(): string { return join(this.dir, 'ssh-hosts.json'); }

  connected(): string[] {
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : [];
  }

  private write(hosts: string[]): void {
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.file, JSON.stringify(hosts, null, 2));
  }

  connect(host: string): void {
    assertHostName(host);
    this.write([...new Set([...this.connected(), host])]);
  }

  disconnect(host: string): void {
    this.write(this.connected().filter((known) => known !== host));
  }
}
