---
name: github-ai-dashboard-diff-by-diff-review
description: Use whenever the user wants to review something — a diff, a branch, a PR, staged changes, "what you did" — and when a code-level discussion turns into the user dictating details. Splits the change into functional chunks, gives each a visual report (annotated diff, screenshots, repro steps, measurements), and walks the user through every decision in it with the prompt tool.
---

# Diff-by-diff review

The user reviews a change chunk by chunk. For each chunk they get ONE page that
shows the change, and ONE question per decision in it, which they answer by
picking an option. You change the code as they decide, show the chunk again,
and move on when every decision in it is approved.

This skill builds on **github-ai-dashboard-superpowers**: its cooperation log,
`status` and `artifact` scripts are used here. Read that skill first if you
have not this session. `<superpowers>` below is its directory
(`~/.claude/skills/github-ai-dashboard-superpowers`); `<skill dir>` is this one's.

## Rules that hold everywhere

- **No walls of text.** Not in a report, not in a question, not in your
  messages during the review. A report string over its word limit draws a red
  box; fix it by cutting, never by moving the words somewhere else.
- **Show, then ask.** A question about a decision comes after its chunk's report
  is attached, never before.
- **Measure rather than draw.** A number in a report comes from something you
  ran, and the report says how. A picture comes from a tool (a screenshot, a
  profile, `dot` for a call graph). Draw by hand only when nothing can be
  measured and the drawing shows what words cannot.
- **Every question is answerable by a click.** Options, recommended first. The
  user can always type their own; you never need a free-text question.

## 1. What is under review

Find the change: what the user named, otherwise in this order — staged
changes, uncommitted changes, the branch against its base
(`git merge-base HEAD origin/main`). When two of these are non-empty and the
user did not say which, ask with the prompt tool. Note whether the branch is
pushed and has a PR: `gh pr view --json url,headRefOid,headRepository,headRepositoryOwner`.
Pushed means its head on GitHub is the commit you review (`headRefOid` equals
`git rev-parse HEAD`).

Log it: `sh <superpowers>/scripts/coop log <name> "Review: <what>, <N> files"`.

## 2. Split it into chunks

A chunk is the set of hunks that must be read together to judge one change in
behaviour: a new endpoint with its renderer and its test; a rename across
twenty files is one chunk; a fix and an unrelated cleanup in the same file are
two. Order the chunks so each one only needs the ones before it.

Show the split with the prompt tool before building anything:
one question, "Review in these N chunks?", the chunks as a short list in the
question (title, files), options "Yes" (recommended), "Fewer, larger chunks",
"More, smaller chunks". Adjust and ask again until the answer is yes.

## 3. A report per chunk

For every chunk, build `review-<n>-<slug>.html` from
`<skill dir>/assets/chunk-review.html` (its comment is the format; fill only
its JSON). Write the reports in a folder that stays, such as
`<git dir>/ai-dashboard/review/`. Use subagents, one per chunk, in parallel;
give each the chunk's files and diff and the rules above.

What goes in, only where it applies:

1. **The decisions.** Every choice in the chunk the user might want otherwise:
   a name, a data shape, where code lives, a default, what is NOT done. One
   line each, with the alternatives you would offer. A chunk with no decision
   still gets one: "Accept this chunk as it is".
2. **code**: the chunk's hunks, `git diff -U3`, one entry per file. A note on
   each line a decision lives on, tagged with the decision. Notes say what the
   diff cannot: why, what else depends on it. Never a note that repeats the code.
3. **shots**: when the chunk changes what a screen shows. Before and after,
   same page, same viewport, same scroll; every visible difference annotated.
4. **steps**: when the chunk fixes a bug or adds a feature: how the user sees
   it work, and what they see.
5. **pr**: when the chunk is pushed and has a PR, fill `pr`; every file and
   note then links to its lines on GitHub.
6. **measure / image**: when the chunk is about speed, size, or how calls
   flow: a profile, a benchmark, a count, a call graph drawn by `dot` — run
   it on both sides and put in the numbers or the picture.

Open each report in a browser before attaching it: no red box, every arrow on
its target, the split-diff button switches both ways. Then attach it:

```sh
sh <superpowers>/scripts/artifact add <git dir>/ai-dashboard/review/review-2-red-branch-button.html "Review 2/5: red change-branch button"
```

Same file name for the next version of the same chunk: the dashboard keeps the
history and shows the newest.

## 4. Walk the user through it, chunk by chunk

When all reports are attached:

1. **Attach the PR**, when there is one, as an artifact of its own, so the
   review links to it from the dashboard row:
   `printf '%s\n' "$PR_URL" | sh <superpowers>/scripts/artifact add - "PR under review" pr.txt`
2. **Make the row red**: `sh <superpowers>/scripts/status ask <name> "Reviewing chunk 1/5 — answer in terminal <tmux session>"`.
3. **Ask about chunk 1** with the prompt tool, one question per decision (at
   most four per call; more decisions, more calls). Each question:
   - names the chunk and the report: "Chunk 1/5 (Review 1/5 on the dashboard), D2: …";
   - options: "Approve" first, then each alternative from the report, in a
     few words. Mark your recommendation "(Recommended)".
4. **Apply the answers.** An alternative or a typed answer changes the code:
   make the change, rebuild the chunk's report (same file name), set the
   decision's status (`approved`, `changed`), attach it again, and ask only
   about what the change touched. An approved decision is not asked again.
5. When every decision of the chunk is approved, log it and go to the next
   chunk. `status set` when the last one is done, with how many decisions
   were changed.

The user may say "approve the rest" or "skip": take them at their word and
move on. They may also stop the review: say which chunks are left.

## 5. When to offer this skill

The superpowers skill tells every agent to offer this review. The rules are
here so they stay in one place:

- **The user says they want to review** something: use this skill. Do not
  ask whether to.
- **Working closely on code with the user** (several turns about the same
  lines, names, shapes): ask once, with the prompt tool, "Do you want to
  structurally review the code using prompt tools and visuals?" — options
  "Yes, review it diff by diff" and "No, keep going".
- **The user is micromanaging**: when you sense they want to steer the
  details themselves (names, lines, formatting), offer to switch to
  diff-by-diff review the same way. When and how often is your call.
