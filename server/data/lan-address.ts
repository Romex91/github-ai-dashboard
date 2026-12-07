// Where this machine is on the local network: the address a TV's browser on the
// same wifi opens the dashboard's TV page at (tray Settings, `/tv`).
import { hostname, networkInterfaces } from 'node:os';
import { runCmd } from '../lib/helpers.ts';

/**
 * The name this machine answers to on the local network (Bonjour / mDNS):
 * `name.local`. It outlives a new address from the router, which an IP link
 * does not. A Mac's is its LocalHostName (System Settings > Sharing); elsewhere
 * the host name, as avahi announces it.
 */
export async function lanName(): Promise<string> {
  const name = process.platform === 'darwin'
    ? await runCmd('scutil', ['--get', 'LocalHostName'], { reason: 'local network name' })
    : hostname().split('.')[0]!;
  return `${name.trim()}.local`;
}

/** This machine's IPv4 addresses on the local network: not loopback, not a self-assigned 169.254 one. */
export function lanAddresses(): string[] {
  return Object.values(networkInterfaces()).flat()
    .filter((net) => net && net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.'))
    .map((net) => net!.address);
}
