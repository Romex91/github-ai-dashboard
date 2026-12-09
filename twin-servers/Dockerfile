# syntax=docker/dockerfile:1
# Production-mode image for twin-servers A/B testing. There is no build/migrate/
# seed step — the source is the whole image — but there IS an install step now:
# the app took its first runtime dependency when the SSE layer moved onto the
# official Datastar SDK. See the npm install below.
ARG NODE_VERSION=22
ARG NON_ROOT_USER=app
ARG UID=1000
ARG GID=1000
ARG APP_PATH=/home/${NON_ROOT_USER}/app

FROM node:${NODE_VERSION}-bookworm-slim AS base
# ARGs don't cross FROM — re-declare the ones used below.
ARG NON_ROOT_USER
ARG UID
ARG GID
ARG APP_PATH

# git: the app shells out to git for local-clone scanning and branch sync.
# (gh and claude are NOT installed — they're proxied to the host; see below.)
# tmux: the terminals dialog lists a checkout's sessions with it.
RUN apt-get update -qq && apt-get install -y --no-install-recommends \
      git ca-certificates tmux \
    && rm -rf /var/lib/apt/lists/*

# TWIN_SERVERS=true flips the app's guards (e.g. it skips the self-update git
# check that has no .git here). PORT=3000 is what the server binds inside the
# container; the host port mapping comes from twinServers.ports in
# abtests.config.ts.
ENV NODE_ENV=production \
    TWIN_SERVERS=true \
    PORT=3000

# An ephemeral container has no GitHub/Claude credentials. Rather than logging
# in inside every container, we install shims named `gh` and `claude` that
# forward each call (argv + stdin) to host-cmd-proxy.mjs running on the host,
# which executes the real, already-authenticated binary and returns the result.
COPY twin-servers/cmd-proxy-client.mjs /usr/local/lib/cmd-proxy-client.mjs
RUN printf '#!/bin/sh\nexec node /usr/local/lib/cmd-proxy-client.mjs gh "$@"\n' > /usr/local/bin/gh && \
    printf '#!/bin/sh\nexec node /usr/local/lib/cmd-proxy-client.mjs claude "$@"\n' > /usr/local/bin/claude && \
    chmod +x /usr/local/bin/gh /usr/local/bin/claude

# An inert `code` on PATH, so server/lib/vscode.ts finds VS Code. hasVsCode()
# decides by running `which code` and, on macOS, looking in /Applications; a
# Linux container has neither, so the rows' VS Code button (vscodeAction, in
# server/render/row-render.ts) would not be drawn.
#
# Inert on purpose — nothing should ever run it: the button's click POSTs
# /api/open-vscode (/api/open-ide on control), which ab-tests/shared.ts stubs in the browser before it leaves
# the page. `true` succeeds and does nothing if something does.
RUN printf '#!/bin/sh\nexec true\n' > /usr/local/bin/code && \
    chmod +x /usr/local/bin/code

# A stand-in `ssh`, so the dashboard's ssh-host features can be tested without
# a real client that could reach — and change — a real machine. It knows ONE
# host, `fake-dev`, and runs its commands in /home/fake-dev inside this
# container (built below, once the user exists). There is no real ssh client in
# this image, and there must not be: bin/check-invariants.mjs holds that.
COPY twin-servers/fake-ssh/ssh /usr/local/bin/ssh
RUN chmod +x /usr/local/bin/ssh

# Non-root user whose UID/GID match the host user, so bind-mounted files don't
# end up root-owned. servers build injects UID/GID/NON_ROOT_USER from the host.
# The official node image already uses uid/gid 1000 (the `node` user/group);
# drop whatever occupies the requested ids so useradd can claim them.
RUN userdel -r node 2>/dev/null || true; \
    getent group $GID | cut -d: -f1 | xargs -r groupdel 2>/dev/null || true; \
    groupadd --gid $GID ${NON_ROOT_USER} && \
    useradd ${NON_ROOT_USER} --uid $UID --gid $GID --create-home --shell /bin/bash
RUN mkdir -p $APP_PATH /home/fake-dev && chown -R ${NON_ROOT_USER}:${NON_ROOT_USER} /home/${NON_ROOT_USER} /home/fake-dev
WORKDIR $APP_PATH
USER ${NON_ROOT_USER}

# The fake ssh host's home directory, and an ~/.ssh/config that lists it so the
# "ssh hosts" dialog has a host to offer. A home of its own, OUTSIDE the app
# user's: the local clone walk covers that user's home, and these clones must
# only ever be seen "over ssh".
COPY twin-servers/fake-ssh/make-remote.sh /tmp/make-remote.sh
RUN sh /tmp/make-remote.sh /home/fake-dev && \
    mkdir -p /home/${NON_ROOT_USER}/.ssh && \
    printf 'Host fake-dev\n' > /home/${NON_ROOT_USER}/.ssh/config

# The image's node_modules. Installed BEFORE the source COPY so they
# cache across app edits, and they land in the image's $APP_PATH/node_modules —
# which Docker copies into the (empty) named app-volume on first `up`, and
# twin-servers' auto-sync then preserves (it never touches node_modules).
# --no-save because the app package.json copied in below references a host-only
# file: dep we must not resolve here.
#
#   istanbul-lib-instrument  serve-time code-coverage instrumenter. Under
#     TWIN_SERVERS the server instruments its browser JS (see
#     server/lib/coverage.ts) so `shaka-perf audit` can drain
#     window.__coverage__.
#
#   every package in package.json's "dependencies", read from a copy of it, so
#     a new runtime package needs no edit here. One missing makes server.js run
#     `npm ci --omit=dev` at start, which deletes the instrumenter (a dev
#     package) and the server then dies on it (2026-12-08).
#
# Installed on BOTH sides even though control may not use all of them: one
# Dockerfile serving both sides is worth more than an unused package.
COPY --chown=${NON_ROOT_USER}:${NON_ROOT_USER} package.json /tmp/app-package.json
RUN npm install --no-save --no-fund --no-audit \
      istanbul-lib-instrument@^6.0.0 \
      $(node -e 'const d = require("/tmp/app-package.json").dependencies; console.log(Object.entries(d).map(([n, v]) => `${n}@${v}`).join(" "))')

# node_modules is .dockerignored, so this COPY won't clobber the instrumenter
# installed above.
COPY --chown=${NON_ROOT_USER}:${NON_ROOT_USER} . .

# NOTE: local git checkouts are NOT baked in. They're staged on the host by
# twin-servers/stage-checkouts.mjs and bind-mounted read-only into both
# containers at /home/$USER/checkouts via docker-compose.yml — baking ~2.9GB
# into two images is slow (many small files over Docker Desktop file sharing)
# and doesn't fit a small host disk.

EXPOSE 3000

# No CMD/ENTRYPOINT on purpose: docker-compose runs 'command: sleep infinity'
# instead, so the server can be started/stopped via Overmind without restarting
# the container.
