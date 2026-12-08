---
name: github-ai-dashboard-deep-review
description: Use whenever the user wants to review something — a diff, a branch, a PR, staged changes, "what you did" — and when a code-level discussion turns into the user dictating details. Splits the change into functional chunks, gives each a visual report (annotated diff, screenshots, repro steps, measurements), and walks the user through every decision in it with the prompt tool.
---

# Deep review

The user reviews a change chunk by chunk, ONE report and ONE question at a time: you attach a chunk's HTML report, ask one question about it, and only then show the next. You change the code as they decide.

This skill builds on **github-ai-dashboard-superpowers**: its cooperation log, `status` and `artifact` scripts are used here. Read that skill first if you have not this session.

## Rules that hold everywhere

- **Decisions, not numbers.** Never number chunks or reports ("chunk 2/5", "Review 1/3") or tag decisions (D1, D2): a report, its artifact, the row's status and the question all name the decision itself.
- **No walls of text.** Not in a report, not in a question, not in your messages during the review. A report string over its word limit draws a red box; fix it by making the texts smaller, never by moving the words somewhere else.
- **Show, then ask.** A question about a chunk comes after its report is attached, never before.
- **One at a time.** One report on the dashboard waiting for the user, one question per prompt-tool call. Never several questions in one call, never the next chunk's report before this chunk's answer.
- **A report demonstrates the change.** Its screenshots, steps, output or numbers show what the change does: what the user sees, runs or measures differently. A bug fix always comes with repro steps: what to do, what went wrong before, what happens now. Write the steps, and the question about them, as the user lives them: what they open, click or wait for, and what they see. Never an internal name (a scan's name, a function, a file, a state) in a step or a question: "mac sleeps, linux-fast's page keeps loading", not "the walk fails, connectedNames drops it". The why goes in the code's annotations. Never "run this script I wrote" as a step: a script's output may be evidence on a screenshot, but the steps are what the user does in the app. When you cannot write such steps, the bug is not shown: reproduce it first, or say it is unconfirmed. A before/after pair whose pictures do not differ is never shown, annotated or not. A change that changes nothing the user can see, run or measure is not made: revert it instead of reporting it.
- **Every change is explained.** Each changed line of what is under review sits in a hunk a note of some report points into. A hunk no note points into is left out of the page and explained nowhere, and so is a hidden line. A change that needs no decision of its own still gets a report: "Accept as it is". `report coverage` lists every line no report explains; the review is not ready to walk through until it lists none.
- **Real, not staged.** A diff in a report is git's, of the real files; a before/after pair is the real app, page or output, before and after the change. Never a diff, a file or a screen made up to look like the change. A made-up sample only when the change is to a template or a tool itself, and the report says so.
- **Every difference gets its arrow.** In a before/after pair, each element that renders differently gets an arrow on each side, noting what changed.
- **Measure rather than draw.** A number in a report comes from something you ran, and the report says how. A picture comes from a tool (a screenshot, a profile, `dot` for a call graph). Draw by hand only when nothing can be measured and the drawing shows what words cannot. Actual console output is way more valuable than AI generated one. Imagine you want to draw a diagram to demonstrate something, creating a throw-away instrumentation script and running the repro one time per variant and screenshoting the output would be way more valuable! You are a scientist not a bullshiter.

## 1. What is under review

Find the change: what the user named, otherwise in this order — staged changes, uncommitted changes, the branch against its merge base. When you are reviewing a PR that is a part of the stack, and user did not mention whether they want you to review the entire stack or just one PR, ask them using the prompt tool.

The PR is stacked. What do you want me to review?
1. The entire stack from top to bottom
2. A part of the stack from <name of this PR> against <name of main branch>
3. <name of this PR> against <name of previous RP in the stack>

Log it: `sh <superpowers>/scripts/coop log <name> "Review: <what>, <N> files"`.

## 2. Split it into chunks

A chunk is the set of hunks that must be read together to judge one change in behaviour: a new endpoint with its renderer and its test; a rename across twenty files is one chunk; a fix and an unrelated cleanup in the same file are two. Order the chunks so each one only needs the ones before it.

Use your discression to split the PR into chunks. Each chunk should demonstrate some aspect of the PR including all the related changes.

Code diffs can overlap between chunks, but do it only when necessary. Cumulatively the chunks should cover all the diffs in the reviewed change.

In each report, sort the diffs starting from the most interesting to the least interesting to the user subjectively. For example, if you add a function, first show one usage example, then the annotated implementation, then some tricky side-effect-fixes, then the rest of the usages (that are similar to the inital usage example). Think of it this way: the user is unfamiliar with the change, in what order you should introduce it to click AHA moment in them at every step.

## 3. A report per chunk

For every chunk, build the report with superpowers' `scripts/report`, one call per piece (`report help` lists them all). Never write a diff, a line number, JSON or HTML by hand: the diff is git's, and a note finds its line by a piece of the line's text.

```sh
R="node <superpowers>/scripts/report"
$R new --report scan-timeout --kind change --title "Scan timeout raised to 2 s" --summary "…" \
   --left-side "master" --right-side "this branch" [--right-side-url <its pull request>]   (a name may carry text to copy in backticks, single-quoted: 'this branch `fix-x`')
$R code --report scan-timeout --file server/scan.ts [--old-version HEAD] [--new-version worktree]
$R note --report scan-timeout --section s1 --file server/scan.ts --label "Timeout raised" \
   --old-line-containing "timeout = 500" --old-note "too short" --new-line-containing "timeout = 2000" --new-note "waits 2 s"
$R pair --report scan-timeout --title "A slow host" --left-image before.png --right-image after.png
$R mark --report scan-timeout --section s2 --label "Slow host" \
   --left-x 210 --left-y 140 --left-note "unreachable" --right-x 210 --right-y 140 --right-note "listed"
$R steps --report scan-timeout --section s2 --step "Connect a host that answers in 1 s" --step "Open the Checkouts tab" \
   --outcomes "Host listed as unreachable, Host listed with its checkouts"
$R show --report scan-timeout
```

A side of a note may be a range of lines: `--old-last-line-containing "text on its last line"`, `--new-last-line-containing "…"`. Use one when the decision is a block (a function, a YAML entry, a group of lines): the range is boxed, and the arrow points at its middle. Every line in a range counts as explained. Identical lines (two entries with the same text): the refusal lists them, and `--old-match <n>` / `--new-match <n>` picks one, counted from the top; a range's last line is looked for from its first line on. A new file has no old side: its note takes only the `--new-…` flags (a deleted file only `--old-…`). A renamed file is shown against its old path: `report code --file <new path> --old-file <old path>`.

Every call prints the outline with the section ids the next call takes as `--section`. Use subagents, one per chunk, in parallel; give each the chunk's files and diff and the rules above.

**Moved files** (a file or a folder that changed place): `report move --report <r> --old-path <old> --new-path <new>`, one call per file or folder. Each moved file goes into a code section, diffed against its old path: one with the same content draws folded (the reader opens it like any hidden lines), one that changed too needs a note like any other diff. Coverage counts a moved file by its edits only, never as a deleted file plus a new one. One file may also be given as `report code --file <new path> --old-file <old path>`. Never build a commit or a tree to fake the move.

**A big file, or a diff git lines up badly** (moved blocks, one hunk of thousands of lines, an arrow from a line to one far below it):

1. Fix the alignment first: `report align --report <name> --section <id> --file <path> --algorithm histogram`, or `--keep-paired-line-containing "text"` for lines that must stay paired with their own (a moved entry's key, a function's name). It prints the hunks and changed lines: fewer is better.
2. Then hide what is not this decision: `report hide --report <name> --section <id> --file <path> --all-but-rows-near-notes --rows-around-notes 3` keeps a few rows around each note; `--from-line-containing "text" --to-line-containing "text"` hides one stretch. The page says which lines are hidden, and a file with hides no longer carries its whole text, so a page of a 9 MB file stays small.
3. A hidden change is in no report until another report shows it with a note: build the reports for the rest of the file the same way, and run `report coverage`.

What goes in, only where it applies:

1. **ONE decision.** The one choice in the chunk the user might want otherwise: a name, a data shape, where code lives, a default, what is NOT done, with at most three alternatives. A chunk with two choices is two chunks: split it; a report holds one decision. A chunk with no choice still gets one: "Accept this chunk as it is". What the user already asked for is not a decision: never list it as one. The decision and its alternatives live in your question (step 2 below), never in the report: the report shows only the difference between its two sides. Everything in it serves that one decision: only its lines get red and green arrows. Another change in the same lines is another report.
2. **code**: ALWAYS, even when the diff is large: never leave it out or replace it with a summary. The chunk's hunks; each changed file is drawn as its own side-by-side diff. Annotate only the lines of this report's decision: its label sits between the two sides, with an arrow to the old line and one to the new line, each with its note. The script diffs the whole file and leaves out every hunk no note of yours points into: it is not this decision, and `report coverage` lists it until the report it belongs to notes it. Annotations say what the diff cannot: why, what else depends on it. Never one that repeats the code.
3. **shots**: ALWAYS when the chunk alters behaviour, even if it is only a refactor that should not. A `pair`: before and after, same page, same viewport, same scroll; every visible difference marked. A pair has no captions: its marks say it all, and each mark's note describes the screenshot on ITS side. Where a screenshot cannot show the behaviour, show it another way: the output of the same command on both sides (`report console`), or a measurement. A chunk that alters behaviour with none of these is not ready to show.
4. **steps**: with every pair of a bug fix or a feature: the reproduction steps that lead to those screenshots, and `--outcomes`, what each side shows after the last step (comma-separated, left then right). They are drawn under the pair, each in its side's color (`--left-side-color`, `--right-side-color`: a fix is red then green).
5. **pr**: when the chunk is pushed and has a PR, give its URL as `--right-side-url` on `report new`; every file and line number then links to its lines on GitHub.
6. **measure**: when the chunk is about speed or size: a profile, a benchmark, a count — run it on both sides and put in the numbers.

Run `report show --report <name>` on each report and fix every rule it lists, with the same calls. `report attach` (step 1 below) checks again and loads the page in headless Chrome: a red box or a console error is a problem. A refused report is not attached: fix every problem it prints and attach again before you ask the question.

Build every chunk's report before the walk-through, and attach none of them yet: the walk-through attaches them one at a time. Then run `report coverage --old-version <the base under review>`: every line it lists goes into a report (a note in the chunk it belongs to, or a chunk of its own) before the walk-through starts.

## 4. Walk the user through it, one chunk at a time

For each chunk in order:

1. **Attach ONE report**, this chunk's, titled by its decision: `report attach --report red-branch-button --artifact-title "Review: red change-branch button"` (refused: fix what it prints and attach again), then make the row red: `sh <superpowers>/scripts/status ask <name> "Decide: red change-branch button — answer in terminal <tmux session>"`.
2. **Ask ONE question** with the prompt tool. Start it with the report's file name (`Report review-red-branch-button.html.`): the dashboard lists reports by file name, not by title. Then the decision, in plain words ("The change-branch button turns red while … OK?"); its options are "Approve" first, then the decision's alternatives in a few words each. "Approve" already says you stand by the change: never mark it "(Recommended)". Mark an alternative so only when you recommend it over your own change. Write the question and each option so they read alone, without the report: say what the choice does in plain words, no names that only the report explains.
3. **Approved: go to 1 with the next chunk.** Nothing to weigh: log what was approved, by name, and attach the next report.
4. **An alternative or a typed answer:** the decision is not settled, so do not move on. Implement it now, then regenerate this report so it shows the new difference: the same calls under the same `--report` name (`report remove --part` takes a piece back; a `code` section re-reads git at every build), and attach it again (the dashboard keeps the history and shows the newest). Ask again: "Approve" now approves what you just implemented, and the version it replaced becomes one of the alternatives ("Back to …"), next to the ones not picked. Repeat until it is approved. If the change made a report still to come outdated, rebuild it before you show it, or split the chunks again.

The user may say "approve the rest" or "skip": take them at their word and move on. They may also stop the review: name the decisions left. When the last one is approved, `status set` with what the answers changed.

## 5. When to offer this skill

The superpowers skill tells every agent to offer this review. The rules are here so they stay in one place:

- **The user says they want to review** something: use this skill. Do not ask whether to.
- **Working closely on code with the user** (several turns about the same lines, names, shapes): ask once, with the prompt tool, "Do you want to structurally review the code using prompt tools and visuals?" — options "Yes, deep review it" and "No, keep going".
- **The user is micromanaging**: when you sense they want to steer the details themselves (names, lines, formatting), offer to switch to deep review the same way. When and how often is your call.
- **Building a change with the user**: the superpowers skill's "Deep-review-driven development" says which of its two modes to work in. Both show the work through this skill.
