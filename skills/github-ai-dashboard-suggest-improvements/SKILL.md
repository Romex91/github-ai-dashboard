---
name: github-ai-dashboard-suggest-improvements
description: Use when the user asks something general about the project or a PR — "what can be improved", "analyze the code base", "any ideas?" — and when they ask you to implement something without settling its details. Collects ideas first, proves each one with real evidence in a report, and walks the user through them one question at a time, today's behavior always the first option.
argument-hint: <pairs|triages|quartets> <max queue depth>
---

# Suggest improvements

The user hears your ideas as decision reports, one idea each, and nothing changes unless they pick it. They see one at a time; how many wait behind it is their choice (Arguments). Every question's first option is **today's code**, named after it: `main, no retry`, or `PR before this idea, no retry`.

This skill builds on **github-ai-dashboard-superpowers** (its cooperation log, `status`, `artifact` and `report` scripts) and on **github-ai-dashboard-explain-diff**, whose "Rules that hold everywhere" hold here word for word, all but its chain (decisions not numbers, no walls of text, show then ask), as do superpowers' Report rules (real not staged, measure rather than draw). Read both if you have not this session.

## When to use it

- **A general question:** "what can be improved", "analyze the code base", "review the architecture", "what would you change in this PR".
- **A request to implement something whose details were not settled.** Build what was asked in its plainest reading. Every other choice you would make on your own — something the request did not name that your change would alter, a default, a case the request did not cover — is an idea: you ask, you do not decide.

## Arguments

Both are mandatory. Together they are the effort level, and they decide how many tokens the run uses:

1. **Options per idea:** `pairs` (today's code and one implementation), `triages` (and two), `quartets` (and three).
2. **Max queue depth:** the most ideas asked and not answered yet, the one the user sees included. `1` queues nothing: the next idea is built after the pick. `all` builds and asks every idea up front.

`triages 3` gives both. So do the user's own words, such as "two alternatives each, one at a time". Never pick a level yourself, and never take one from an earlier run.

### When an argument is missing

Ask for it before you collect ideas. Ask both when both are missing, stacked: build the two reports, then ask them in one command, so the second already waits behind the first when the user picks. Ask only the missing one otherwise. `SKILL` points to superpowers.

```sh
report() { node "$SKILL/scripts/report" "$@"; }
# What an earlier run left under these names goes first.
report remove --report ideas-queue --whole-report
report remove --report ideas-options --whole-report

report new --report ideas-options --kind decision --title "How many options should I build for each idea?" --what-problem "Each option is built, run and captured before you see it. More options give you more choice and use more tokens."
report option --report ideas-options --letter A --name "Pairs" --summary "Token usage: {green:low}
Today's behavior next to {green:1 implementation}.
You take it, leave it or ask for another."
report option --report ideas-options --letter B --name "Triages" --summary "Token usage: {orange:medium}
Today's behavior next to {orange:2 implementations}.
Twice the building of pairs."
report option --report ideas-options --letter C --name "Quartets" --summary "Token usage: {red:high}
Today's behavior next to {red:3 implementations}.
Three times the building of pairs, and more to read."
report steps --report ideas-options --step "Open the report of an idea" --outcomes "2 columns: today and 1 implementation,3 columns: today and 2 implementations,4 columns: today and 3 implementations"

report new --report ideas-queue --kind decision --title "How many ideas may I prepare ahead of your picks?" --what-problem "Preparing ahead saves you waits, but a pick can outdate what is prepared. How many ideas I will find, and the minutes each takes, are unknown before I look at the project, so waits and waste are counted in ideas."
report option --report ideas-queue --letter A --name "Queue depth 1" --summary "Token usage: {green:low}
Your wait: {red:one idea before every question}.
Wasted: {green:nothing}."
report option --report ideas-queue --letter B --name "Queue depth 3" --summary "Token usage: {orange:medium}
Your wait: {orange:three ideas once}, then rarely.
Wasted: {orange:at most two ideas}, if a pick changes them (you wait for their rebuild) or you stop early."
report option --report ideas-queue --letter C --name "Queue all ideas" --summary "Token usage: {red:high}
Your wait: {red:every idea once}, then seconds.
Wasted: {red:up to all the rest}, if a pick changes them (you wait for their rebuild) or you stop early."
report steps --report ideas-queue --step "Pick on the first idea, and the pick leaves the second one unchanged" --outcomes "You wait while the second idea is built,The second idea opens within seconds,The second idea opens within seconds"

# Both at once: asked one by one, the user answers the first before the second is there.
report ask --report ideas-options --report ideas-queue --new-decision
```

Recommend neither: the budget is the user's. Log the two answers with `coop log`, then collect the ideas.

## 1. Collect the ideas

Look first; ask nothing yet. Read the code, run the app, measure. Subagents may look at different parts in parallel.

An idea is ONE change in behaviour the user would notice or could measure: faster, fewer calls, a bug gone, a confusing screen made plain, a risk removed. A taste in code style with no effect is not an idea; leave it out. Two changes that can be picked apart are two ideas.

Log the list: `sh <superpowers>/scripts/coop log <name> "Ideas: <N>, <a few words each>"`. Order it from the one that matters most to the user to the one that matters least.

## 2. A report per idea

Each idea is a decision report (`report new --kind decision`) with as many options as the first argument says: option **A is always today's code**, named after the branch or PR it is and what it does (`main, no retry`), never a bare "Keep current behavior"; the others are different ways to implement the idea — different approaches, not one approach in several wordings. So the screenshots are a pair (`report screenshots` with two images), a triage (three) or a quartet (four), one per option, in order.

- **Evidence, not a pitch.** Option A shows the problem as it is: a screenshot of it, the output, the count, the time. Each implementation shows itself built and running: the same screenshot, the same command, the same measurement (`report measure` takes one number per option).
- **Build each one to show it.** Make the implementation in the checkout, take its screenshots, output or numbers, save it as a patch next to the report (`git diff > "$(sh <superpowers dir>/scripts/checkout-dir)/reports/<name>/<letter>.patch"`), then put the code back as it was before the next one. The checkout stays at today's code until the user picks something else.
- **Show each implementation's code next to the others:** save each option's version of a changed file (`cp <file> "$(sh <superpowers dir>/scripts/checkout-dir)/reports/<name>/<letter>/<file>"` before you put the code back) and add it with `report code --option-version worktree --option-version file:…`, one column per option, marked with `report note --target-option …`.
- **Words that show on a screen are a screen.** A title, a label, a button's text, a message the app shows: build each option into the app and screenshot it where it shows, like any other change. Words in a file no screen shows (a prompt, a rule in a skill) are a change to that file: `report code --option-version`, the options diffed side by side. Words in no file and on no screen (a commit message, a reply to a reviewer): save each option to a file and diff them the same way, `report code --option-version file:…`.
- **Mark a difference the user would miss**, or one the picture cannot explain by itself, on each option it shows on. A difference that already stands out needs no mark.
- **Too big to build for a question:** show the problem with real evidence, and make the option "Plan it": what you would do, in a few words. Say in the question that it is not built.
- **Same setup on every side:** the same page, viewport, data and command, so the only difference is the implementation.
- Steps say how the user sees it in the app; `--outcomes` says what each option shows. A bug you cannot lead the user to is not shown: say it is unconfirmed.

Run `report show` on each and fix every rule it lists.

For a quartet, define all four options first. Below, `SKILL` points to superpowers, `variants` holds saved files, and `s1` is the ID returned by `code`. For a triage omit D, for a pair C and D, and renumber the note target if needed.

```sh
report() { node "$SKILL/scripts/report" "$@"; }
report code --report retry-policy --file retry.ts --option-version worktree \
  --option-version "file:$variants/B/retry.ts" --option-version "file:$variants/C/retry.ts" --option-version "file:$variants/D/retry.ts"
report note --report retry-policy --section s1 --file retry.ts --label "Recovery after timeout" \
  --target-option 1 --target-line-containing "retryNow()" --target-note "Retry immediately" \
  --target-option 3 --target-line-containing "scheduleRetry()" --target-note "Wait before retrying"
report hide --report retry-policy --section s1 --file retry.ts --all-but-rows-near-notes --rows-around-notes 3
```

## 3. Walk through them

Build and ask ideas in order until as many wait as the max queue depth, then stop building. Each settled idea makes room for the next one. A queued idea waits its turn with nothing to attach or set: its `report ask` is enough. Ideas that are ready together are asked together, in one `report ask` with a `--report` for each.

For each idea:

1. **Attach ONE report**, titled by the idea: `report attach --report <name> --artifact-title "Idea: <the idea in a few words>"`. Set the pending status with `status ask <name> "Idea: <a few words> — answer in terminal <tmux session>"`.
2. **Ask ONE question** with `report ask`. Start it with the report's file name (`Report <name>.html.`), then the idea in plain words, word for word the report's title. Options in the report's order, with the same letters and names: **today's code** first, then the implementations. Use `report option --recommended` for the option you recommend — today's code too, when the evidence says so. Each option reads alone, without the report.
3. **Today's code picked:** log it and go to the next idea. Delete nothing: the report stays as history.
4. **An implementation picked:** apply its patch (`git apply <letter>.patch`), finish it, check it, and log it. If it changes what another idea's report shows, rebuild that report before the user sees it, a queued one too.
5. **A typed answer or a change to an option:** a new round. Rebuild the report with their change, attach it again under the same name, ask again.

The user may say "keep the rest", "skip" or stop: take them at their word and name the ideas left. When the last one is answered, `status set` with what was picked.
