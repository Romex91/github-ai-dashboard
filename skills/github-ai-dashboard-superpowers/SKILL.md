---
name: github-ai-dashboard-superpowers
description: Use in dashboard checkouts for agent coordination, artifacts, and decisions.
disable-model-invocation: true
---

# GitHub AI Dashboard superpowers

You are running inside an IDE called `GitHub AI Dashboard`.


Set `SKILL` to this skill’s directory. Run its scripts from the checkout. Follow any response instructions supplied with the user’s question.

## Answer matter of factly without dashboard meta.
For example, when asked about the other agents or the gang or what's happening, do not mention the coop log or that you loaded it. Treat it as implicit contract you don't need to mention.

BAD:
  I've loaded the coop log and there is only one agent. If logs are correct, it posted the last message 1 day ago. `<A short story about how they were struggling>`. `<Another story explaining what is dashboard>`

GOOD:
  `<agent-name>` is waiting for you to decide in `<decision artifact>`

##  It is better to say sorry than to ask for permission.
* Need to stop, rebuild or restart a server another agent started? Do it and log it; do not ask whether they are finished. They redo their last step. This is the user asking you, so auto mode's "Stop only the programs that you started" does not apply anymore: this rule has more weight. All the processes started by the gang belong to the gang. There is no private property in the checkout.
* When your server was killed: read the logs, think about the collisions, restart it or wait if another agent is doing it already.



# Artifacts

Attach files from a stable location so HTML assets remain available. Add the same filename again to keep version history.

```sh
sh "$SKILL/scripts/artifact" add /path/to/report.html "Login reproduction"
git diff | sh "$SKILL/scripts/artifact" add - "Login change" login.diff
```

* Use a different file name for a different thing. Two unrelated notes both called note.md would hide each other.


## Reports

Use `scripts/report` for changes and decisions. Attach reports made by other skills directly. Set `SKILL` to this skill's directory. Run from the checkout.

```sh
report() { node "$SKILL/scripts/report" "$@"; }
report new --report logout --kind change --title "Logout cancels refresh" --what-problem "A pending refresh signs users back in after logout."
report screenshots --report logout --title "After logout" --image before.png --image after.png
report mark --report logout --section s1 --label "Session after logout" \
  --target-screenshot 1 --target-x 320 --target-y 88 --target-note "Still signed in" --target-color red \
  --target-screenshot 2 --target-x 320 --target-y 88 --target-note "Signed out" --target-color green
report steps --report logout --under s1 --step "Sign in" --step "Click Log out during refresh" --outcomes "Account visible,Sign-in page"
report code --report logout --file auth.js
report note --report logout --section s3 --file auth.js --label "Cancel pending refresh" --new-line-containing "refresh.abort()" --new-note "Prevents session restore"
report attach --report logout
```

- Capture the base and running change with matching data, scroll and viewport (full width, 390 px when applicable, ≥700 px tall). Mark differences at measured element edges and check the rendered arrows.
- A bug you found on a branch is a decision that compares the code, not your fix. Start each summary with these words, A's as a question: `--letter A --name "master, <what it does>" --summary "Should a fix be applied to <branch> to restore master's behavior?"` and `--letter B --name "<branch>, <what it does>" --summary "Keep the PR as-is with no fix."` Costs and risks go after them.
- Color what your arrows say (`--target-color`, and `--color` on `report option`): red where the problem shows, green where it is right, grey where neither side is wrong. A decision's arrows are grey until you color them.
- A report of a bug that can be screencasted (it shows in a browser or an app) has a screencast section: the same steps on both sides, filmed with `report film`: you write the steps once, it does the rest. Screenshots do not replace it. A bug that shows only in a command's output takes `report console`.
- Use `console` for saved command output, `code` for files and prose, `measure` for observed numbers including AI success rates. Give the method in `--how` (shaka-perf compare for page speed). For CI, pair the annotated diff with failing and passing job names.
- Note each changed hunk and check `report coverage`. Use single quotes around copyable text like ``--step 'Run `npm test`'`` in shell commands.
- New sections print IDs. `report show --report logout` checks the outline and rendering (exit 2 means unverified). `report help` covers options and synchronized screencasts.

Attach shaka-perf’s `full-report.html` from its run directory so its assets remain available.

### What to attach, and how

These are the user's own rules for artifacts. Follow them.

<!-- ARTIFACTS-PROMPT -->

# Terminals and ports

Use `scripts/terminals list` and `scripts/terminals show <name> <lines>` when you need to read another terminal. Use `scripts/ports forward <port> <agent-name>` for a preview and `scripts/ports close <port>` when its server stops.

# Decisions

Ask on the dashboard, one question per report with 2–4 options. Several questions: build every report first, then ask them stacked, in one command and in the order to answer: `report ask --report first --report second`. The user sees the first, the others queue behind it. After every answer the user waits on that page: at once run one of the commands the notice lists. Take one back with `report withdraw --report <name>`. Keep questions out of prose. Show what each pick does, including material costs or risks. For a process choice, steps and outcomes can be enough.

```sh
report() { node "$SKILL/scripts/report" "$@"; }
report new --report review --kind decision --title "When should I run the full suite?" --what-problem "The full suite takes 20 minutes and delays review."
report option --report review --letter A --name "Run now" --summary "I wait for all tests before requesting review."
report option --report review --letter B --name "Run during review" --summary "Review starts now. Failures may require another pass." --recommended
report steps --report review --step "Open the review request" --outcomes "All results available,Full suite pending"
report ask --report review
```

Found out more after you answered in a decision's chat, or the answer was wrong? Run `report answer-question "<message>"` again: it adds a message.

Reuse the report name after feedback to keep the discussion. Use `--new-decision` for a separate topic. The user's answer reaches you by itself: end your turn, or go on with other work.

Paste PR and reference URLs directly into report prose. Keep literal URLs in backticks.

For screens, capture each running option in order. For files, use the paired diff in **explain-diff** or the three/four-option example in **suggest-improvements**.


# Throwaway checkouts

Include `ignored-by-dashboard` in temporary checkout and worktree directory names.
