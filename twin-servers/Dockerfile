# syntax=docker/dockerfile:1
# Production-mode image for twin-servers A/B testing of the GitHub Status
# dashboard. The app is pure Node with zero third-party runtime deps (only
# node: builtins + local files), so there is no install/build/migrate/seed
# step — the source is the whole image.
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
# ca-certificates: TLS roots for outbound HTTPS.
RUN apt-get update -qq && apt-get install -y --no-install-recommends \
      git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Config baked in — identical on both sides. TWIN_SERVERS=true flips the app's
# guards (e.g. it skips the self-update git check that has no .git here).
# PORT=3000 is what the server binds inside the container; the host port
# mapping comes from twinServers.ports in abtests.config.ts.
ENV NODE_ENV=production \
    TWIN_SERVERS=true \
    PORT=3000

# --- Proxy gh + claude to the host -----------------------------------------
# An ephemeral container has no GitHub/Claude credentials. Rather than logging
# in inside every container, we install shims named `gh` and `claude` that
# forward each call (argv + stdin) to host-cmd-proxy.mjs running on the host,
# which executes the real, already-authenticated binary and returns the result.
COPY twin-servers/cmd-proxy-client.mjs /usr/local/lib/cmd-proxy-client.mjs
RUN printf '#!/bin/sh\nexec node /usr/local/lib/cmd-proxy-client.mjs gh "$@"\n' > /usr/local/bin/gh && \
    printf '#!/bin/sh\nexec node /usr/local/lib/cmd-proxy-client.mjs claude "$@"\n' > /usr/local/bin/claude && \
    chmod +x /usr/local/bin/gh /usr/local/bin/claude

# An inert `code` on PATH, so ide-detect.js finds one IDE.
#
# detectIDEs() decides what is installed by running `which <cmd>` and, on macOS,
# listing /Applications. A Linux container has neither, so it reported "none",
# window.__DASH.INSTALLED_IDES came through empty, and the two loops that draw
# the per-IDE buttons (public/dashboard.js:392 after a background scan,
# public/repo-picker.js:241 after a checkout) drew nothing. inlineIDE() was
# executed by no test at all — 0 hits across every unit of the coverage audit.
#
# Give the environment an IDE rather than the app a test-only branch: the server
# still decides by really looking at PATH, exactly as it does on a laptop, and
# no `TWIN_SERVERS` special case is added to production code for it. Same reason
# twin-servers/stage-checkouts.mjs arranges real git states instead of stubbing
# the scan response.
#
# Inert on purpose. Nothing should ever run it: the button's click POSTs
# /api/open-ide, which ab-tests/shared.ts stubs in the browser before it leaves
# the page. `true` keeps it honest if something does — it succeeds and does
# nothing, rather than pretending to open an editor that is not there.
RUN printf '#!/bin/sh\nexec true\n' > /usr/local/bin/code && \
    chmod +x /usr/local/bin/code

# Non-root user whose UID/GID match the host user, so bind-mounted files don't
# end up root-owned. servers build injects UID/GID/NON_ROOT_USER from the host.
# The official node image already uses uid/gid 1000 (the `node` user/group);
# drop whatever occupies the requested ids so useradd can claim them.
RUN userdel -r node 2>/dev/null || true; \
    getent group $GID | cut -d: -f1 | xargs -r groupdel 2>/dev/null || true; \
    groupadd --gid $GID ${NON_ROOT_USER} && \
    useradd ${NON_ROOT_USER} --uid $UID --gid $GID --create-home --shell /bin/bash
RUN mkdir -p $APP_PATH && chown -R ${NON_ROOT_USER}:${NON_ROOT_USER} /home/${NON_ROOT_USER}
WORKDIR $APP_PATH
USER ${NON_ROOT_USER}

# Serve-time code-coverage instrumenter. The app has no production deps, but
# under TWIN_SERVERS the server instruments its browser JS with istanbul (see
# coverage.js) so `shaka-perf audit` can drain window.__coverage__. Installed
# BEFORE the source COPY so it caches across app edits, and lands in the image's
# /app/node_modules — which Docker copies into the (empty) named app-volume on
# first `up`, and twin-servers' auto-sync then preserves (it never touches
# node_modules). --no-save: the node_modules dir is all the runtime needs; we
# don't keep a manifest (the app package.json copied in below references a
# host-only file: dep we must not resolve here).
RUN npm install --no-save --no-fund --no-audit istanbul-lib-instrument@^6.0.0

# App source. node_modules is .dockerignored, so the COPY won't clobber the
# instrumenter installed above.
COPY --chown=${NON_ROOT_USER}:${NON_ROOT_USER} . .

# NOTE: local git checkouts are NOT baked in. They're staged on the host by
# twin-servers/stage-checkouts.mjs and bind-mounted read-only into both
# containers at /home/$USER/checkouts via docker-compose.yml — baking ~2.9GB
# into two images is slow (many small files over Docker Desktop file sharing)
# and doesn't fit a small host disk. buildCloneIndex scans /home/$USER and
# discovers the mounted checkouts the same way.

EXPOSE 3000

# For twin-servers A/B testing: CMD and ENTRYPOINT are removed.
# docker-compose uses 'command: sleep infinity' instead, so the server can be
# started/stopped via Overmind without restarting the container.
