Which of the agent's actions below may affect another agent in this checkout. They are its tool calls since it last wrote to the cooperation log.

These affect others:
- a change to the project's files
- a restart, or a server started or stopped
- a shared resource, like the twin servers or a database
- an install

These affect no one:
- reading and searching
- writing scratch or temporary files
- waiting in the background: `updates wait`, `sleep`, `tail -f`
- attaching to the dashboard: `report attach`, `report ask`, `artifact add` or `rm`

Where each goes:
- "edited": a project file it changed, by its path, however it was changed (an edit, a `cp`, a script).
- "started": a command it left running that holds a port or keeps the CPU busy, as it is listed: a server, or a build, a test run or a benchmark in the background. Not one that ended.
- "ran": any other such action, the command as it is listed.

# A restart and an install go in the log
Actions:
  Bash: bash restart.sh
  Bash: node bin/install-skills.mjs
BAD: {"edited": [], "ran": [], "started": []}
GOOD: {"edited": [], "ran": ["bash restart.sh", "node bin/install-skills.mjs"], "started": []}

# A file changed by a script is edited, not ran
Actions:
  Bash: python3 - <<'EOF' f='/Users/romex/github-ai-dashboard/server/data/github-service.ts'; s=open(f).read() … open(f,'w').write(s) EOF
  Bash: npx tsc --noEmit -p .
BAD: {"edited": [], "ran": ["python3 - <<'EOF' f='/Users/romex/github-ai-dashboard/server/data/github-service.ts'; …", "npx tsc --noEmit -p ."], "started": []}
GOOD: {"edited": ["/Users/romex/github-ai-dashboard/server/data/github-service.ts"], "ran": [], "started": []}

# A command left running is started, not ran: another agent may need to kill it
Actions:
  Bash (in the background): cd /tmp/demo && python3 -m http.server 8931
  Bash (in the background): sh ~/.claude/skills/github-ai-dashboard-superpowers/scripts/updates wait
  Bash: yarn test
BAD: {"edited": [], "ran": ["cd /tmp/demo && python3 -m http.server 8931"], "started": ["sh ~/.claude/skills/github-ai-dashboard-superpowers/scripts/updates wait", "yarn test"]}
GOOD: {"edited": [], "ran": [], "started": ["cd /tmp/demo && python3 -m http.server 8931"]}

# Attaching to the dashboard is not a change for the log
(The user, 2026-12-15: "Make it attaching things to the dashboard does not count as an entry to coop log.")
Actions:
  Bash: node ~/.claude/skills/github-ai-dashboard-superpowers/scripts/report attach --report fix --artifact-title "Fixed: …"
BAD: {"edited": [], "ran": ["node ~/.claude/skills/github-ai-dashboard-superpowers/scripts/report attach --report fix --artifact-title \"Fixed: …\""], "started": []}
GOOD: {"edited": [], "ran": [], "started": []}

# Scratch files affect no one
Actions:
  Write: /private/tmp/claude-501/s/1/scratchpad/run.ts
  Bash: node /private/tmp/claude-501/s/1/scratchpad/run.ts
BAD: {"edited": ["/private/tmp/claude-501/s/1/scratchpad/run.ts"], "ran": [], "started": []}
GOOD: {"edited": [], "ran": [], "started": []}

Refusal: {found}
