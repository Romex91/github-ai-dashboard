---
name: github-ai-dashboard-suggest-improvements
description: Use when the user asks something general about the project or a PR — "what can be improved", "analyze the code base", "any ideas?" — and when they ask you to implement something without settling its details. Collects ideas first, proves each one with real evidence in a report, and walks the user through them one question at a time, "Keep current behavior" always the first option.
---

# Suggest improvements

The user hears your ideas ONE report and ONE question at a time, and nothing changes unless they pick it. Never queue the next idea behind a pending one, unless the user asks for a chain: then ask them all in order, as deep-review does. Every question's first option is **Keep current behavior**.

This skill builds on **github-ai-dashboard-superpowers** (its cooperation log, `status`, `artifact` and `report` scripts) and on **github-ai-dashboard-deep-review**, whose "Rules that hold everywhere" hold here word for word, all but its chain (decisions not numbers, no walls of text, show then ask), as do superpowers' Report rules (real not staged, measure rather than draw). Read both if you have not this session.

## When to use it

- **A general question:** "what can be improved", "analyze the code base", "review the architecture", "what would you change in this PR".
- **A request to implement something whose details were not settled.** Build what was asked in its plainest reading. Every other choice you would make on your own — something the request did not name that your change would alter, a default, a case the request did not cover — is an idea: you ask, you do not decide.

## 1. Collect the ideas

Look first; ask nothing yet. Read the code, run the app, measure. Subagents may look at different parts in parallel.

An idea is ONE change in behaviour the user would notice or could measure: faster, fewer calls, a bug gone, a confusing screen made plain, a risk removed. A taste in code style with no effect is not an idea; leave it out. Two changes that can be picked apart are two ideas.

Log the list: `sh <superpowers>/scripts/coop log <name> "Ideas: <N>, <a few words each>"`. Order it from the one that matters most to the user to the one that matters least.

## 2. A report per idea

Each idea is a decision report (`report new --kind decision`) of three or four options: option **A is always "Keep current behavior"**, showing what the code does today; B, C and D are two or three different ways to implement the idea — different approaches, not one approach in three wordings. So the screenshots are a triage (`report screenshots` with three images) or a quartet (four), one per option, in order.

- **Evidence, not a pitch.** Option A shows the problem as it is: a screenshot of it, the output, the count, the time. Each implementation shows itself built and running: the same screenshot, the same command, the same measurement (`report measure` takes one number per option).
- **Build each one to show it.** Make the implementation in the checkout, take its screenshots, output or numbers, save it as a patch next to the report (`git diff > "$(sh <superpowers dir>/scripts/checkout-dir)/reports/<name>/<letter>.patch"`), then put the code back as it was before the next one. The checkout stays at "Keep current behavior" until the user picks something else.
- **Show each implementation's code next to the others:** save each option's version of a changed file (`cp <file> "$(sh <superpowers dir>/scripts/checkout-dir)/reports/<name>/<letter>/<file>"` before you put the code back) and add it with `report code --option-version worktree --option-version file:…`, one column per option, marked with `report note --target-option …`.
- **Words that show on a screen are a screen.** A title, a label, a button's text, a message the app shows: build each option into the app and screenshot it where it shows, like any other change. Words in a file no screen shows (a prompt, a rule in a skill) are a change to that file: `report code --option-version`, the options diffed side by side. Words in no file and on no screen (a commit message, a reply to a reviewer): save each option to a file and diff them the same way, `report code --option-version file:…`.
- **Mark a difference the user would miss**, or one the picture cannot explain by itself, on each option it shows on. A difference that already stands out needs no mark.
- **Too big to build for a question:** show the problem with real evidence, and make the option "Plan it": what you would do, in a few words. Say in the question that it is not built.
- **Same setup on every side:** the same page, viewport, data and command, so the only difference is the implementation.
- Steps say how the user sees it in the app; `--outcomes` says what each option shows. A bug you cannot lead the user to is not shown: say it is unconfirmed.

Run `report show` on each and fix every rule it lists.

For a quartet, define all four options first. Below, `SKILL` points to superpowers, `variants` holds saved files, and `s1` is the ID returned by `code`. For a triage omit D and renumber the note target if needed.

```sh
report() { node "$SKILL/scripts/report" "$@"; }
report code --report retry-policy --file retry.ts --option-version worktree \
  --option-version "file:$variants/B/retry.ts" --option-version "file:$variants/C/retry.ts" --option-version "file:$variants/D/retry.ts"
report note --report retry-policy --section s1 --file retry.ts --label "Recovery after timeout" \
  --target-option 1 --target-line-containing "retryNow()" --target-note "Retry immediately" \
  --target-option 3 --target-line-containing "scheduleRetry()" --target-note "Wait before retrying"
report hide --report retry-policy --section s1 --file retry.ts --all-but-rows-near-notes --rows-around-notes 3
```

## 3. Walk through them, one at a time

For each idea in order:

1. **Attach ONE report**, titled by the idea: `report attach --report <name> --artifact-title "Idea: <the idea in a few words>"`. Set the pending status with `status ask <name> "Idea: <a few words> — answer in terminal <tmux session>"`.
2. **Ask ONE question** with `report ask`. Start it with the report's file name (`Report <name>.html.`), then the idea in plain words, word for word the report's title. Options in the report's order, with the same letters and names: **"Keep current behavior"** first, as superpowers' Decisions says, then the implementations. Use `report option --recommended` for the option you recommend — "Keep current behavior" too, when the evidence says so. Each option reads alone, without the report.
3. **"Keep current behavior":** log it and go to the next idea. Delete nothing: the report stays as history.
4. **An implementation picked:** apply its patch (`git apply <letter>.patch`), finish it, check it, and log it. If it changes what another idea's report shows, rebuild that report before you attach it.
5. **A typed answer or a change to an option:** a new round. Rebuild the report with their change, attach it again under the same name, ask again.

The user may say "keep the rest", "skip" or stop: take them at their word and name the ideas left. When the last one is answered, `status set` with what was picked.
