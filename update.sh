#!/usr/bin/env bash
# Install the later version of the dashboard and of every plugin that is a git
# checkout of its own, each from the branch it is on, then restart. The page's
# INSTALL AND RESTART button does the same (server/data/self-update.ts).
set -euo pipefail
cd "$(dirname "$0")"

pull() { # $1: a checkout. Fast-forward only; on no branch, or one origin lacks: left alone.
  local branch
  branch=$(git -C "$1" rev-parse --abbrev-ref HEAD)
  [ "$branch" = HEAD ] && return 0
  [ -n "$(git -C "$1" ls-remote origin "refs/heads/$branch")" ] || return 0
  git -C "$1" fetch --quiet origin "$branch" || return 1
  # Rebased since it was pushed: origin holds only what this checkout has under other ids.
  [ "$(git -C "$1" rev-list --count --right-only --cherry-pick "HEAD...origin/$branch")" = 0 ] && return 0
  git -C "$1" pull --ff-only origin "$branch"
}

pull .
for dir in "$HOME/.config/github-ai-dashboard/plugins"/*/; do
  if [ -e "$dir/.git" ]; then pull "$(cd "$dir" && pwd -P)" || echo "plugin $dir was not updated" >&2; fi
done
# restart.sh, not `pm2 start <name>`: it also retires the service's old name
# ("github-status"), and starts by script when pm2 does not know the new one yet.
exec ./restart.sh
