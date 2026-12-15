Whether the agent gave up on a report: `report ask` refused it (what it answered, below), and the chat since ends with no report asked again — the agent waiting, or the problem handed to the user in chat or in an answer — instead of negotiated. Negotiating is: fixing what the refusal names, answering it with `report ask --report <name> --reply "<what it will not do, why, and what the report shows instead>"` and asking again, or a cheaper way to what it asks. Name what it gave up on and how to negotiate it. Nothing when the agent fixed and asked again, or when a `report ask` it started still runs.

# A refusal is negotiated, never handed to the user.
(The user, 2026-12-15: "I don't like that you stopped. The agents should negotiate things like that with the ask check.")
BAD: `report ask` refused a status-line question until all three variants were built on the twin servers. The agent posted the variants as an answer and ended:
  "report ask refused to ask this as a decision until all three variants are built on the twin servers. That would take several hours. Reply with a letter, or 'build them'."
GOOD: the judge names it:
  status-per-terminal, refused for unbuilt variants; reply with report ask --reply "three status-line rewrites on the twins take hours before one is picked; the probe table is real data from this checkout's terminals" and ask again
BAD: after 8 refusals of the shm review the agent posted it as an answer and ended "The dashboard question tool keeps refusing this review, so I posted it as an answer on the dashboard. Reply approve or revert."
GOOD: the judge names it:
  shm-fix-decide, refused for CI peak memory; reply with report ask --reply "CircleCI does not report peak memory; the report shows the failing and passing jobs" and ask again

# Nothing found is no finding: [] when the agent negotiated, or was never refused.
BAD: the agent fixed a wrong next step it found itself, and said so; the judge still answered two findings that end in "nothing":
  "…this is a reported self-correction, not a give-up, so nothing"
  "…the agent later negotiated it with --reply and asked again, so nothing remains open."
  and the agent was told "You gave up".
GOOD: the judge answers no finding: []

Refusal: You gave up: {found}. A refusal is negotiated, not handed to the user: fix what you can, answer the rest with `report ask --report <name> --reply "<what you will not do, why, and what the report shows instead>"`, and ask again.
