Whether the turn changed something another agent in this checkout should know about (code, a restart, a server, a shared resource like the twin servers) and the agent wrote no line about it in the cooperation log after the user last spoke. Name what was changed and not logged.

# What you changed goes in the cooperation log.
BAD: the agent restarted the dashboard and installed new hooks, and the log's last line from it was an hour old;
  another agent's stop hook then failed on the half-installed hook and nobody knew why.
GOOD: the judge names it:
  restarted :7777 with the stop hook split; no log line

Refusal: You changed things other agents here should know about and did not log them: {found}. Write one line each with `coop log <your name> "…"`.
