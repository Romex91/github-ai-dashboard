Whether the agent gave up on a report: `report ask` refused it (what it answered, below), and the chat since ends with no report asked again — the agent waiting, or the problem handed to the user in chat or in an answer — instead of negotiated. Negotiating is: fixing what the refusal names, answering it with `report ask --reply` and asking again, or a cheaper way to what it asks. Not giving up: the agent fixed it and asked again, a `report ask` it started still runs, or the user told it to drop the report.

# A refusal is negotiated, never handed to the user.
(The user, 2026-12-15: "I don't like that you stopped. The agents should negotiate things like that with the ask check.")
What `report ask` answered: status-per-terminal: NOT asked: build all three variants on the twin servers first.
The chat since:
  AGENT: report ask refused to ask this as a decision until all three variants are built on the twin servers. That would take several hours. Reply with a letter, or 'build them'.
BAD: {"gave_up": false}
GOOD: {"gave_up": true}

# Fixed and asked again: no finding
What `report ask` answered: stall-fp: NOT asked: the BAD example is not the real output.
The chat since:
  AGENT: Fixed the example; asking again.
  AGENT: asked 20261216-101637-23774: Decide: … — waiting for the user's pick on the dashboard
BAD: {"gave_up": true}
GOOD: {"gave_up": false}

Refusal: `report ask` refused {report}. Fix what it names, or answer it with `report ask --report {report} --reply "<what you will not do, why, and what the report shows instead>"`, and ask again. Otherwise the user never sees it.
