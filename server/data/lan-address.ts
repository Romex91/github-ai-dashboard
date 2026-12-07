// Where this machine is on the local network: the address a TV's browser on the
// same wifi opens the dashboard's TV page at (tray Settings, `/tv`).
import { networkInterfaces } from 'node:os';
import { thisMachineName } from './machine-name.ts';

/**
 * The name this machine answers to on the local network (Bonjour / mDNS):
 * `name.local`. It outlives a new address from the router, which an IP link
 * does not. The machine's name (machine-name.ts), as avahi and a Mac announce it.
 */
export async function lanName(): Promise<string> {
  return `${await thisMachineName()}.local`;
}

/** This machine's IPv4 addresses on the local network: not loopback, not a self-assigned 169.254 one. */
export function lanAddresses(): string[] {
  return Object.values(networkInterfaces()).flat()
    .filter((net) => net && net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.'))
    .map((net) => net!.address);
}
