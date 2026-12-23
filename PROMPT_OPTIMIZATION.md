# Dashboard prompt optimization

Use the [prompt snapshot](bin/snapshots/dashboard-ai.md) to review what the
dashboard gives the scripted main agent and what it sends to live helper
models in the [end-to-end scenario](bin/dashboard-ai.test.mjs).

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

The browser actions and main agent are scripted. The test runs a local
dashboard, tmux, installed hooks, the report CLI, and live Claude helpers in
the full scenario. GitHub responses use a fixture. The scenario covers
terminal questions and verbatim answers, cooperation notices, decision
validation and revision, pending decisions, picks, question-thread replies,
and decision chat. The capture ends at the Claude CLI boundary. Context added
internally by the CLI or provider is outside that capture.

## When and how to run

### Smoke test

Run after changes to the test harness or the dashboard-to-terminal path. Use
the project root with dependencies installed and `tmux` on `PATH`.

```sh
node --test bin/dashboard-ai.test.mjs
```

This checks that terminal input reaches the scripted agent through the
dashboard and tmux, and that the installed hook denies the built-in question
tool. It makes zero model calls and leaves the checked-in snapshot intact.

### Live snapshot

Run when reviewing a change to model prompts, schemas, agent-facing hook
output, or the decision and question flows in the scenario. Run it after
changing the recorder or renderer if you need a fresh end-to-end capture.
Use the smoke test for transport-only checks.

Run from the project root with the same dependencies, Chrome for report
validation, and an authenticated Claude CLI on `PATH`.

```sh
DASHBOARD_AI_RECORD=1 DASHBOARD_AI_CLAUDE="$(command -v claude)" \
  node --test bin/dashboard-ai.test.mjs
```

Set `CHROME` to the browser executable if report validation cannot find it.
The harness starts its own loopback dashboard and tmux server. The live run
uses real model quota and rewrites `bin/snapshots/dashboard-ai.md` only after
the scenario passes.

Review the snapshot diff for changes to what was sent, which calls ran, and
how many tokens they used. The headings include cached and uncached input
tokens. The table breaks out cache reads and writes with the reported cost.
Use the same scenario and model settings for comparisons. Model replies and
cache use can vary across runs.
