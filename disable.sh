#!/usr/bin/env bash
set -euo pipefail

# "github-status" is the name the service had before the project was renamed.
pm2 delete github-status 2>/dev/null || true
pm2 delete github-ai-dashboard 2>/dev/null || true
pm2 save

echo ""
echo "github-ai-dashboard service removed"
echo "What it installed for Claude Code and VS Code stays. To take it out, untick it in the dashboard's Settings before you run this."
