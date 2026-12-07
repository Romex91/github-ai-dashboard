#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

# Every commit raises the version (.githooks/pre-commit): two dashboards pair only on the same one.
if [ -d .git ] && [ "$(git config core.hooksPath || true)" != ".githooks" ]; then
  git config core.hooksPath .githooks
fi

# The service was called "github-status" before the project was renamed. Left
# running under that name it holds the port, and the new one cannot start.
pm2 delete github-status >/dev/null 2>&1 || true

# pm2 start <name> only works if the daemon already knows the app. After a
# reboot / `pm2 kill` / node version switch the list is empty and pm2 treats
# "github-ai-dashboard" as a script path. So start it by script when it's missing.
if pm2 describe github-ai-dashboard >/dev/null 2>&1; then
  pm2 restart github-ai-dashboard --update-env
else
  pm2 start server.js --name github-ai-dashboard
fi

# Dev auto-update, off unless GHD_DEV_SYNC names ssh hosts (set it on your own
# machines only): the files of this checkout and its plugins go to those
# machines, which restart too (bin/dev-sync.mjs).
if [ -n "${GHD_DEV_SYNC:-}" ]; then
  # shellcheck disable=SC2086 # one word per host
  node bin/dev-sync.mjs $GHD_DEV_SYNC
fi
