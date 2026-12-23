Which of the agent's actions below may affect another agent in this checkout. They are its tool calls since it last wrote to the cooperation log.

These affect others:
- a change to the project's files
- a restart, or a server started or stopped
- a shared resource, like the twin servers or a database
- an install

These affect no one:
- reading and searching
- writing scratch or temporary files
- attaching to the dashboard: `report attach`, `report ask`, `artifact add` or `rm`

Where each goes:
- "edited": a project file it changed, by its path, however it was changed (an edit, a `cp`, a script).
- "ran": any other such action, the command as it is listed.

# A restart and an install go in the log
Actions:
  Bash: bash restart.sh
  Bash: node bin/install-skills.mjs
BAD: {"edited": [], "ran": []}
GOOD: {"edited": [], "ran": ["bash restart.sh", "node bin/install-skills.mjs"]}

# A file changed by a script is edited, not ran
Actions:
  Bash: python3 - <<'EOF' f='/Users/romex/github-ai-dashboard/server/data/github-service.ts'; s=open(f).read() … open(f,'w').write(s) EOF
  Bash: npx tsc --noEmit -p .
BAD: {"edited": [], "ran": ["python3 - <<'EOF' f='/Users/romex/github-ai-dashboard/server/data/github-service.ts'; …", "npx tsc --noEmit -p ."]}
GOOD: {"edited": ["/Users/romex/github-ai-dashboard/server/data/github-service.ts"], "ran": []}

# Attaching to the dashboard is not a change for the log
(The user, 2026-12-15: "Make it attaching things to the dashboard does not count as an entry to coop log.")
Actions:
  Bash: node ~/.claude/skills/github-ai-dashboard-superpowers/scripts/report attach --report fix --artifact-title "Fixed: …"
BAD: {"edited": [], "ran": ["node ~/.claude/skills/github-ai-dashboard-superpowers/scripts/report attach --report fix --artifact-title \"Fixed: …\""]}
GOOD: {"edited": [], "ran": []}

# Scratch files affect no one
Actions:
  Write: /private/tmp/claude-501/s/1/scratchpad/run.ts
  Bash: node /private/tmp/claude-501/s/1/scratchpad/run.ts
BAD: {"edited": ["/private/tmp/claude-501/s/1/scratchpad/run.ts"], "ran": []}
GOOD: {"edited": [], "ran": []}

Refusal: {found}
