#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

# pm2 start <name> only works if the daemon already knows the app. After a
# reboot / `pm2 kill` / node version switch the list is empty and pm2 treats
# "github-status" as a script path. So start it by script when it's missing.
if pm2 describe github-status >/dev/null 2>&1; then
  pm2 restart github-status --update-env
else
  pm2 start server.js --name github-status
fi
