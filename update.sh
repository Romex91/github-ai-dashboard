#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

pm2 stop github-ai-dashboard || true
git pull origin HEAD
# restart.sh, not `pm2 start <name>`: it also retires the service's old name
# ("github-status"), and starts by script when pm2 does not know the new one yet.
exec ./restart.sh
