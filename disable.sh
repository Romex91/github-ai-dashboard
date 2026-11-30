#!/usr/bin/env bash
set -euo pipefail

# "github-status" is the name the service had before the project was renamed.
pm2 delete github-status 2>/dev/null || true
pm2 stop github-ai-dashboard
pm2 delete github-ai-dashboard
pm2 save

echo ""
echo "github-ai-dashboard service removed"
