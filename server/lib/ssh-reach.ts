// Whether this machine reaches each ssh host: ONE record, fed by every ssh the
// server runs — a walk, a terminal, a host's watch, a skill install, the link
// to a main host. Before it, each of those kept its own idea of the host, and
// one host could read "unreachable" on the Checkouts tab while its terminal
// worked.
//
// What counts, from an ssh that ended or answered:
//   - it answered, or the command it ran failed on the host: reached;
//   - ssh exited 255 (its own failure: no such name, refused, no route, the
//     connection dropped, a session refused by the shared connection): not
//     reached, and ssh's words are why;
//   - a timeout or a kill says nothing about the host either way.
//
// The newest word wins, whichever part of the server heard it. Who must act on
// a change (the service walks a host that came back) listens with onReach().

export interface Reach {
  ok: boolean;
  /** What ssh said when it last could not reach the host; null while it can. */
  error: string | null;
  /** When this was last heard. */
  at: number;
}

const reach = new Map<string, Reach>();
const listeners = new Set<(host: string, now: Reach) => void>();

/** What ssh to `host` just showed: null, it was reached; a string, why not. */
export function heard(host: string, error: string | null): void {
  const was = reach.get(host);
  const now: Reach = { ok: error === null, error, at: Date.now() };
  reach.set(host, now);
  if (!was || was.ok !== now.ok || was.error !== now.error) for (const listener of listeners) listener(host, now);
}

/** The last word on `host`, or undefined before any ssh to it ended or answered. */
export function reachOf(host: string): Reach | undefined {
  return reach.get(host);
}

/** Run `listener` when a host's reach changes: it came back, went away, or fails for another reason. */
export function onReach(listener: (host: string, now: Reach) => void): void {
  listeners.add(listener);
}

/** The host was disconnected: what was heard of it no longer matters. */
export function forgetReach(host: string): void {
  reach.delete(host);
}
