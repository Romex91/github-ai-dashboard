# Dashboard prompt optimization

Two prompt snapshots show what the dashboard sends to models. Each comes from
an end-to-end scenario with scripted actions and live Claude helpers.

| Snapshot | Scenario | Shows |
| --- | --- | --- |
| [dashboard-ai.md](bin/snapshots/dashboard-ai.md) | [An agent and its hooks](bin/dashboard-ai.test.mjs) | What the scripted main agent is given, and the hooks' checks |
| [dashboard-ai-judges.md](bin/snapshots/dashboard-ai-judges.md) | [The dashboard by itself](bin/dashboard-ai-judges.test.mjs) | Row statuses, in-depth and stall checks, notifications, the `bad` rule, terminal names |

A third, [decision-answers.md](bin/snapshots/decision-answers.md), asks no model:
it shows what an agent is told when the user answers its decision, and what each
command says back. `DECISION_ANSWERS_RECORD=1 node --test bin/decision-answers.test.mjs`
rewrites it.

The first two run on one [harness](bin/fixtures/dashboard-ai-harness.mjs), recorder and
renderer. A new scenario is a `scenario({ … })` call with a `setup` and a
`session`, never a harness of its own.

## Snapshot expectations

- Show the conversation in order. Keep the user's exact wording, the context
  and decisions returned by hooks, tool calls and results, background
  notifications, and the scripted agent's responses. Keep enough context to
  see what triggered each response.
- Show each helper call where it happens. Use
  `<hook-or-command>-<model>-<N>k-input-tokens-<N>k-output-tokens` for its
  heading. Include the full prompt, system prompt, and JSON response schema
  when supplied, followed by the model reply and any structured result.
- Keep browser requests and stream frames, hook process inputs, empty hook
  invocations, harness configuration, and CLI timing and session metadata out
  of the snapshot. If a hook includes anything from its input in a model
  request, show it in that request.
- Capture all command hooks through the same recorder and all live helper
  calls at the Claude CLI boundary. Generate the snapshot from those records.
  Keep scenario scripts focused on driving actions and asserting outcomes.
  Use live helper replies for a refreshed snapshot.
- The dashboard sends its own calls from one process. The judges scenario
  names each with `helper(name, matches)`, and fails on a call nobody named.

The browser actions and main agent are scripted. The test runs a local
dashboard, tmux, installed hooks, the report CLI, and live Claude helpers in
the full scenario. GitHub responses use a fixture. The scenario covers
terminal questions and verbatim answers, cooperation notices, decision
validation and revision, pending decisions, picks, question-thread replies,
and decision chat. The judges scenario covers three checkouts of one
repository, three pull requests, two issues, four notifications, a status
marked bad and a new terminal. A TODO item added by the user makes an in-depth
check go on in its session, with only what changed. One real reply is made too
long by the test, because models rarely break the limit, so its retry is
recorded too. The scenario ends with what must ask no model again: opening the
page, Refresh and a restart. A prompt saved while the models do not answer asks
only about its own rows, again on every page view until they do.
Prompts of plugins are left out. The capture ends at the Claude
CLI boundary. Context added internally by the CLI or provider is outside that
capture.

## When and how to run

### Smoke test

Run after changes to the test harness or the dashboard-to-terminal path. Use
the project root with dependencies installed and `tmux` on `PATH`.

```sh
node --test bin/dashboard-ai.test.mjs bin/dashboard-ai-judges.test.mjs
```

This checks that terminal input reaches the scripted agent through the
dashboard and tmux, and that the installed hook denies the built-in question
tool, and that the dashboard lists the rows of the scripted GitHub. It makes
zero model calls and leaves the checked-in snapshots intact.

### Live snapshot

Run when reviewing a change to model prompts, schemas, agent-facing hook
output, or the decision and question flows in the scenario. Run it after
changing the recorder or renderer if you need a fresh end-to-end capture.
Use the smoke test for transport-only checks.

Run from the project root with the same dependencies, Chrome for report
validation, and an authenticated Claude CLI on `PATH`.

```sh
DASHBOARD_AI_RECORD=1 DASHBOARD_AI_CLAUDE="$(command -v claude)" \
  node --test bin/dashboard-ai.test.mjs   # or bin/dashboard-ai-judges.test.mjs
```

Replies are kept in `~/.cache/github-ai-dashboard-snapshot-replies`, by the
request without the run's own folder, ports, ids and times (for an in-depth check
also the files of its checkout), once a recording has passed. A recording asks
the models only what no earlier one asked, so prompts you did not touch keep
their reply, tokens and cost in the snapshot. The table's cost is what the
replies cost when they were made. Set `DASHBOARD_AI_FRESH=1` to ask for every
reply again, for example after a new model release. The code that runs and
keeps the calls is [shared with the twin servers' proxy](twin-servers/command-cache.mjs).

Set `CHROME` to the browser executable if report validation cannot find it.
The harness starts its own loopback dashboard and tmux server. The live run
uses real model quota and rewrites the scenario's own snapshot only after it
passes.

Review the snapshot diff for changes to what was sent, which calls ran, and
how many tokens they used. The headings include cached and uncached input
tokens. The table breaks out cache reads and writes with the reported cost.
Use the same scenario and model settings for comparisons. Model replies and
cache use can vary across runs.
