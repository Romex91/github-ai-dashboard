#!/bin/sh
# name.sh <checkout folder> <terminal id> <name>: the terminal is called <name> now (README).
set -eu
dir=$1 key=$2 name=$3
map="$dir/agents.tsv"
old=$( [ -f "$map" ] && awk -F '\t' -v k="$key" '$1 == k { n = $2 } END { print n }' "$map" || true)
[ "$old" = "$name" ] && exit 0
mkdir -p "$dir"
printf '%s\t%s\n' "$key" "$name" >> "$map"
if [ -n "$old" ] && grep -qF "[{agent:$key}]" "$dir/cooperation.md" 2>/dev/null; then
  printf '%s [dashboard] %s is now %s.\n' "$(date +"%Y-%m-%d %H:%M")" "$old" "$name" >> "$dir/cooperation.md"
fi
