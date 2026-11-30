#!/bin/sh
# Builds the home directory of the fake ssh host (see ./ssh): a few small git
# clones in fixed states, so the Checkouts tab and the checkout dialog have
# remote clones to show. Everything is constant — names, dates, contents — so
# two builds give the same page.
#
# The directory must be empty or absent: this script deletes nothing.
#
#   sh twin-servers/fake-ssh/make-remote.sh <home-dir>
set -e
home=$1
[ -n "$home" ] || { echo "usage: make-remote.sh <home-dir>" >&2; exit 1; }
mkdir -p "$home"
[ -z "$(ls -A "$home")" ] || { echo "make-remote.sh: $home is not empty" >&2; exit 1; }

export GIT_AUTHOR_NAME=fake GIT_AUTHOR_EMAIL=fake@example.com
export GIT_COMMITTER_NAME=fake GIT_COMMITTER_EMAIL=fake@example.com
export GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z

# make_clone <dir> <origin> <branch>: one commit on main, then <branch>.
make_clone() {
  git init -q -b main "$home/$1"
  cd "$home/$1"
  git remote add origin "$2"
  echo "$1" > README.md
  git add README.md
  git commit -q -m "first commit"
  git update-ref refs/remotes/origin/main HEAD
  [ "$3" = main ] || git checkout -q -b "$3"
}

# On the default branch, clean and level with its remote.
make_clone github-ai-dashboard git@github.com:Romex91/github-ai-dashboard.git main

# On a feature branch that was never pushed, with one edited file.
make_clone work/github-ai-dashboard_2 https://github.com/Romex91/github-ai-dashboard.git fake-remote-feature
echo "edited" >> README.md

# Nested inside a clone, and under a dot-directory: neither may be listed.
make_clone github-ai-dashboard/vendor/nested git@github.com:Romex91/nested.git main
echo vendor/ >> "$home/github-ai-dashboard/.git/info/exclude"
make_clone .cache/hidden git@github.com:Romex91/hidden.git main
