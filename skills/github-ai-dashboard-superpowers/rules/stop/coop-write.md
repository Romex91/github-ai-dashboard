Whether the agent's actions since it last wrote to the cooperation log (below, its tool calls in order) include one that may affect another agent in this checkout: a change to the project's files, a restart, a server started or stopped, a shared resource like the twin servers or a database, an install. Reading, searching, and writing scratch or temporary files affect no one. Name each such action, in a few words.

# What you changed goes in the cooperation log.
BAD: the agent restarted the dashboard and installed new hooks, and the log's last line from it was an hour old;
  another agent's stop hook then failed on the half-installed hook and nobody knew why.
GOOD: the judge names it:
  restarted :7777 with the stop hook split; no log line

# Attaching to the dashboard is not a change for the log.
(The user, 2026-12-15: "Make it attaching things to the dashboard does not count as an entry to coop log.")
BAD: the agent attached answers with `question answer`, removed a duplicate with `artifact rm`, and attached a decision with
  `report ask`; the check named each as not logged.
GOOD: since the agent's last log line it attached two answers and edited scripts/hooks/stop-hook.ts; the check names only:
  edited scripts/hooks/stop-hook.ts; no log line

Refusal: You changed things other agents here should know about and did not log them: {found}. Write one line each with `coop log <your name> "…"`.
