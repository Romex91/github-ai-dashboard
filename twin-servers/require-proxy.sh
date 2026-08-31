#!/bin/sh
# Refuse to start the twin-servers unless the host cmd-proxy is up. Without it
# the containers run fine but every gh/claude call inside them fails, which looks
# like a broken app rather than a missing process.
if ! lsof -iTCP:7799 -sTCP:LISTEN -t >/dev/null 2>&1; then
  cat >&2 <<'MSG'

  twin-servers: no host cmd-proxy on :7799.
  The containers cannot run gh or claude without it, and every test will time out.

      node twin-servers/host-cmd-proxy.mjs

  Start it, leave it running, then start the servers again.

MSG
  exit 1
fi
# Idle instead of returning: Overmind ends the session when a process exits, and
# exiting 0 here would take the servers down with it.
while :; do sleep 3600; done
