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

For every chunk, write a spec and build the report from it: `<skill dir>/scripts/report spec.json <git dir>/ai-dashboard/review/review-<slug>.html`. A code file in the spec:

```json
{ "path": "server/scan.ts", "from": "HEAD", "to": "worktree",
  "annotations": [{ "label": "Timeout raised",
    "left":  { "at": "timeout = 500",  "arrow_color": "red",   "note": "too short" },
    "right": { "at": "timeout = 2000", "arrow_color": "green", "note": "waits 2 s" } }] }
```

Run the script without arguments for every field. Never write a diff, a line number or a base64 image by hand. Write the reports in a folder that stays, such as `<git dir>/ai-dashboard/review/`. Use subagents, one per chunk, in parallel; give each the chunk's files and diff and the rules above.

What goes in, only where it applies:

1. **ONE decision.** The one choice in the chunk the user might want otherwise: a name, a data shape, where code lives, a default, what is NOT done, with at most three alternatives. A chunk with two choices is two chunks: split it; the template draws a red box on a second decision. A chunk with no choice still gets one: "Accept this chunk as it is". What the user already asked for is not a decision: never list it as one. Everything in the report serves that one decision: only its lines get red and green arrows. Another change in the same lines is another report.
2. **code**: ALWAYS, even when the diff is large: never leave it out or replace it with a summary. The chunk's hunks; each changed file is drawn as its own side-by-side diff. Annotate only the lines of this report's decision: its label sits between the two sides, with an arrow to the old line and one to the new line, each with its note. The script diffs the whole file and gives every hunk with no arrow of yours a grey one: "Not this decision". Annotations say what the diff cannot: why, what else depends on it. Never one that repeats the code.
3. **shots**: ALWAYS when the chunk alters behaviour, even if it is only a refactor that should not. An annotated pair: before and after, same page, same viewport, same scroll; every visible difference annotated. Where a screenshot cannot show the behaviour, show it another way: the console output of both sides (superpowers' console-screenshot template), a repro in **steps**, or a measurement. A chunk that alters behaviour with none of these is not ready to show.
4. **steps**: when the chunk fixes a bug or adds a feature: how the user sees it work, and what they see.
5. **pr**: when the chunk is pushed and has a PR, fill `pr`; every file and line number then links to its lines on GitHub.
6. **measure / image**: when the chunk is about speed, size, or how calls flow: a profile, a benchmark, a count, a call graph drawn by `dot` — run it on both sides and put in the numbers or the picture.

Run `sh <superpowers>/scripts/check-report <report.html>` on each report and fix every red box it prints, until it says "no red box". Then open the report in a browser: every arrow on its target, no two labels on top of each other.

Build every chunk's report before the walk-through, and attach none of them yet: the walk-through attaches them one at a time.

## 4. Walk the user through it, one chunk at a time

For each chunk in order:

1. **Attach ONE report**, this chunk's, titled by its decision: `sh <superpowers>/scripts/artifact add <git dir>/ai-dashboard/review/review-red-branch-button.html "Review: red change-branch button"` and make the row red: `sh <superpowers>/scripts/status ask <name> "Decide: red change-branch button — answer in terminal <tmux session>"`.
2. **Ask ONE question** with the prompt tool. Start it with the report's file name (`Report review-red-branch-button.html.`): the dashboard lists reports by file name, not by title. Then the decision, in plain words ("The change-branch button turns red while … OK?"); its options are "Approve" first, then the decision's alternatives in a few words each. "Approve" already says you stand by the change: never mark it "(Recommended)". Mark an alternative so only when you recommend it over your own change. Write the question and each option so they read alone, without the report: say what the choice does in plain words, no names that only the report explains.
3. **Approved: go to 1 with the next chunk.** Nothing to weigh: log what was approved, by name, and attach the next report.
4. **Anything else** (an alternative, a typed answer): the decision is not settled, so do not move on. Make the change now, rebuild this report (same file name: the dashboard keeps the history and shows the newest), attach it again, and ask again. Repeat until it is approved. If the change made a report still to come outdated, rebuild it before you show it, or split the chunks again.

The user may say "approve the rest" or "skip": take them at their word and move on. They may also stop the review: name the decisions left. When the last one is approved, `status set` with what the answers changed.

## 5. When to offer this skill

The superpowers skill tells every agent to offer this review. The rules are here so they stay in one place:

- **The user says they want to review** something: use this skill. Do not ask whether to.
- **Working closely on code with the user** (several turns about the same lines, names, shapes): ask once, with the prompt tool, "Do you want to structurally review the code using prompt tools and visuals?" — options "Yes, deep review it" and "No, keep going".
- **The user is micromanaging**: when you sense they want to steer the details themselves (names, lines, formatting), offer to switch to deep review the same way. When and how often is your call.
- **Building a change with the user**: the superpowers skill's "Deep-review-driven development" says which of its two modes to work in. Both show the work through this skill.
