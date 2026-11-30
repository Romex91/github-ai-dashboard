#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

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
