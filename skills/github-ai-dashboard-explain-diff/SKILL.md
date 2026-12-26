---
name: github-ai-dashboard-explain-diff
description: Use whenever the user wants to review something — a diff, a branch, a PR, staged changes, "what you did" — and when a code-level discussion turns into the user dictating details. Splits the change into functional chunks, gives each a visual report (annotated diff, screenshots, repro steps, measurements), and walks the user through every decision in it with `report ask`.
disable-model-invocation: true
---

# Explain diff

The user reviews a change chunk by chunk, as a chain of decisions: ask every chunk's decision, each with its annotated diff, in the order to review them. The user sees one at a time, and the next opens after each pick. Name each side after the code it shows, then its behavior in a few words: A is `master, no retry` or `PR before the retry fix`, B is `PR, retries once`. Never a bare “Keep Current”: the user cannot tell master from the PR before its last fix. Explain what the user will see in each summary. Keep Git operations in the review notes and commands.

This skill builds on **github-ai-dashboard-superpowers**: its cooperation log and `artifact` script are used here. Read that skill first if you have not this session.

## Rules that hold everywhere

The report rules of superpowers (Artifacts, "Report rules") hold for every report here. These add to them:

- **Decisions, not numbers.** Never number chunks or reports ("chunk 2/5", "Review 1/3") or tag decisions (D1, D2): a report, its artifact, the row's status and the question all name the decision itself.
- **No walls of text.** Not in a report, not in a question, not in your messages during the review. A report string over its word limit draws a red box; fix it by making the texts smaller, never by moving the words somewhere else.
- **Show, then ask.** A question about a chunk comes after its report is attached, never before.
- **Chain the decisions.** One question per report, and every chunk's report asked before the first pick: they queue, and the user never waits for you to build the next one. After each answer the user waits for you to say what is next. So know beforehand which queued chunks each pick would change.
- **A report demonstrates the change.** Its screenshots, steps, output or numbers show what the change does: what the user sees, runs or measures differently. A bug fix always comes with repro steps: what to do, what went wrong before, what happens now. Write the steps, and the question about them, as the user lives them: what they open, click or wait for, and what they see. Never an internal name (a scan's name, a function, a file, a state) in a step or a question: "mac sleeps, linux-fast's page keeps loading", not "the walk fails, connectedNames drops it". The why goes in the code's annotations. Never "run this script I wrote" as a step: a script's output may be evidence on a screenshot, but the steps are what the user does in the app. Nor a state you made by hand (a data file edited or deleted, a version number changed): the steps reach it the way the user does.
  - BAD: "Delete data/peer-link.json on linux-fast", "Restart linux-fast's dashboard"
  - GOOD: "Install the dashboard on linux-fast, which can ssh to mac", "Open linux-fast's dashboard"

  When you cannot write such steps, the bug is not shown: reproduce it first, or say it is unconfirmed. A before/after pair whose pictures do not differ is never shown, annotated or not. A change that changes nothing the user can see, run or measure is not made: revert it instead of reporting it.
- **Every effect is shown.** For each hunk, think carefully about everything it changes in behaviour, not just what it was written for: other pages and callers that use the same code, timing, errors, defaults, what is saved or sent, what an old saved state now does. Each effect gets its own before/after section (a pair, `report console` or a measure), with reproduction steps whenever the user can trigger it. An effect you found but could not show is named in your question as unverified, never left out.
- **Every change is explained.** Each changed line of what is under review sits in a hunk a note of some report points into. A hunk no note points into is left out of the page and explained nowhere, and so is a hidden line. A change that needs no decision of its own still gets a report: "Accept as it is". `report coverage` lists every line no report explains; the review is not ready to walk through until it lists none.

## 1. What is under review

Find the change: what the user named, otherwise in this order — staged changes, uncommitted changes, the branch against its merge base. When you are reviewing a PR that is a part of the stack, and user did not mention whether they want you to review the entire stack or just one PR, ask them with `report ask`.

The PR is stacked. What do you want me to review?
1. The entire stack from top to bottom
2. A part of the stack from <name of this PR> against <name of main branch>
3. <name of this PR> against <name of previous PR in the stack>

Log it: `sh <superpowers>/scripts/coop log <name> "Review: <what>, <N> files"`.

### Check the checkout before starting

Run `git status --short --untracked-files=all`. If the checkout has unstashed changes, pause the review and ask this decision before preparing any hunk. List the affected paths in the steps or a text section. Scope “discard” to the listed changes. Keep ignored files and existing stashes outside this action.

```sh
report() { node "$SKILL/scripts/report" "$@"; }
report new --report review-dirty-checkout --kind decision --title "How should I handle unstashed changes before review?" --what-problem "This checkout has changes outside the pinned review source."
report option --report review-dirty-checkout --letter A --name "Discard changes" --summary "Discard the listed staged, unstaged and untracked changes."
report option --report review-dirty-checkout --letter B --name "Commit changes" --summary "Review the listed paths, then commit them before starting."
report option --report review-dirty-checkout --letter C --name "Cancel deep dive" --summary "Leave the checkout as it is and end this review."
report steps --report review-dirty-checkout --step "Run git status and inspect the listed paths" --outcomes "Discard the listed changes,Commit the listed changes,Stop and leave all files in place"
report ask --report review-dirty-checkout
```

Execute only the chosen action. Recheck status before resuming and pin the resulting HEAD after a commit. If status changes while the decision waits, show the new list before acting on it.

## 2. Split it into chunks

A chunk is the set of hunks that must be read together to judge one change in behaviour: a new endpoint with its renderer and its test; a rename across twenty files is one chunk; a fix and an unrelated cleanup in the same file are two. Split by your own judgment, and order the chunks so each one only needs the ones before it.

Code diffs can overlap between chunks, but do it only when necessary. Cumulatively the chunks should cover all the diffs in the reviewed change.

In each report, sort the diffs starting from the most interesting to the least interesting to the user subjectively. For example, if you add a function, first show one usage example, then the annotated implementation, then some tricky side-effect-fixes, then the rest of the usages (that are similar to the initial usage example). Think of it this way: the user is unfamiliar with the change, in what order you should introduce it to click AHA moment in them at every step.

## 3. A report per chunk

For every chunk, build the report with superpowers' `scripts/report`, one call per piece (`report help` lists them all). Never write a diff, a line number, JSON or HTML by hand: the diff is git's, and a note finds its line by a piece of the line's text.

For a PR or branch compared against a separate base, A is the confirmed base branch. Pin its commit before preparing candidates. In a clean isolated worktree at that commit, apply just the selected PR change and any companion lines required for the same behavior. Verify the resulting Git diff and save B as an immutable file snapshot.

Set `SKILL` to the superpowers directory, `BASE_REF` to the confirmed base, and `CANDIDATE` to the saved B file. This example uses a timeout change.

```sh
report() { node "$SKILL/scripts/report" "$@"; }
base=$(git rev-parse --verify "${BASE_REF:?Set the confirmed base ref}^{commit}")
report new --report scan-timeout --kind decision --title "Raise the host scan timeout to two seconds?" --what-problem "Slow hosts can be marked unreachable."
report option --report scan-timeout --letter A --name "master, 500 ms timeout" --summary "Hosts have 500 ms to answer."
report option --report scan-timeout --letter B --name "PR, two-second timeout" --summary "Hosts that answer within two seconds stay reachable."
report code --report scan-timeout --file server/scan.ts --old-version "$base" --new-version "file:$CANDIDATE"
report note --report scan-timeout --section s1 --file server/scan.ts --label "Timeout raised" \
  --old-line-containing "timeout = 500" --old-note "Slow hosts can time out" \
  --new-line-containing "timeout = 2000" --new-note "Allows slower responses"
report screenshots --report scan-timeout --title "A slow host" --image before.png --image after.png
report mark --report scan-timeout --section s2 --label "Slow host" \
  --target-screenshot 1 --target-x 210 --target-y 140 --target-note "Unreachable" \
  --target-screenshot 2 --target-x 210 --target-y 140 --target-note "Listed"
report steps --report scan-timeout --under s2 --step "Connect a host that answers in one second" --step "Open the Checkouts tab" \
  --outcomes "Host listed as unreachable,Host listed with its checkouts"
report show --report scan-timeout
```

A side of a note may be a range of lines: `--old-last-line-containing "text on its last line"`, `--new-last-line-containing "…"`. Use one when the decision is a block (a function, a YAML entry, a group of lines): the range is boxed, and the arrow points at its middle. Every line in a range counts as explained. Identical lines (two entries with the same text): the refusal lists them, and `--old-match <n>` / `--new-match <n>` picks one, counted from the top; a range's last line is looked for from its first line on. A new file has no old side: its note takes only the `--new-…` flags (a deleted file only `--old-…`). A renamed file is shown against its old path: `report code --file <new path> --old-file <old path>`.

New sections print their ids for `--section`. Use subagents, one per chunk, in parallel; give each the chunk's files and diff and the rules above.

**Moved files** (a file or a folder that changed place): `report move --report <r> --old-path <old> --new-path <new>`, one call per file or folder. Each moved file goes into a code section, diffed against its old path: one with the same content draws folded (the reader opens it like any hidden lines), one that changed too needs a note like any other diff. Coverage counts a moved file by its edits only, never as a deleted file plus a new one. One file may also be given as `report code --file <new path> --old-file <old path>`. Never build a commit or a tree to fake the move.

**A big file, or a diff git lines up badly** (moved blocks, one hunk of thousands of lines, an arrow from a line to one far below it):

1. Fix the alignment first: `report align --report <name> --section <id> --file <path> --algorithm histogram`, or `--keep-paired-line-containing "text"` for lines that must stay paired with their own (a moved entry's key, a function's name). It prints the hunks and changed lines: fewer is better.
2. Then hide what is not this decision: `report hide --report <name> --section <id> --file <path> --all-but-rows-near-notes --rows-around-notes 3` keeps a few rows around each note; `--from-line-containing "text" --to-line-containing "text"` hides one stretch. The page says which lines are hidden, and a file with hides no longer carries its whole text, so a page of a 9 MB file stays small.
3. A hidden change is in no report until another report shows it with a note: build the reports for the rest of the file the same way, and run `report coverage`.

What goes in, only where it applies:

1. **ONE decision.** The one choice in the chunk the user might want otherwise: a name, a data shape, where code lives, a default, what is NOT done, with at most three alternatives. A chunk with two choices is two chunks: split it; a report holds one decision. A chunk with no choice still gets one: "Accept this chunk as it is". What the user already asked for is not a decision: never list it as one. The title asks about the one change shown in the paired diff. Annotate only the lines that explain the decision. Another change in the same lines is another report.
2. **code**: ALWAYS, even when the diff is large: never leave it out or replace it with a summary. The chunk's hunks; each changed file is drawn as its own side-by-side diff. Annotate only the lines of this report's decision: its label sits in a band over the lines, with an arrow to the old line and one to the new line, each with its note. The script diffs the whole file and leaves out every hunk no note of yours points into: it is not this decision, and `report coverage` lists it until the report it belongs to notes it. Annotations say what the diff cannot: why, what else depends on it. Never one that repeats the code.
3. **shots**: ALWAYS when the chunk alters behaviour, even if it is only a refactor that should not. A `pair` of the real app before and after, by the report rules. Where a screenshot cannot show the behaviour, show it another way: the output of the same command on both sides (`report console`), or a measurement. A chunk that alters behaviour with none of these is not ready to show.
4. **steps**: with every pair of a bug fix or a feature: the reproduction steps that lead to those screenshots, and `--outcomes`, what each side shows after the last step (comma-separated, left then right). Give them `--under` that pair: a section of their own, drawn inside it.
5. **pr**: when the chunk is pushed and has a PR, put the PR URL directly in the decision summary.
6. **measure**: when the chunk is about speed or size: a profile, a benchmark, a count — run it on both sides and put in the numbers.

Run `report show --report <name>` on each report and fix every rule it lists, with the same calls. `report ask` checks again and loads the page in headless Chrome: a red box or a console error is a problem. Address any refusal and retry the same decision.

Build every chunk's report before the walk-through, and ask none of them yet: the walk-through queues them all. Then run `report coverage --old-version <the base under review>`: every line it lists goes into a report (a note in the chunk it belongs to, or a chunk of its own) before the walk-through starts.

### Review the currently checked-out branch

Pin the clean branch tip and identify the exact stashes included in this review. Apply those stashes in order to an isolated worktree at the pinned tip. Record the selected stash IDs and resolve any conflicts before reviewing the resulting changes. Keep that worktree as the review candidate across picks. B is the candidate as it stands, including the selected stash changes and earlier picks. A is a snapshot of B with only the current hunk reversed.

Use the same two-file diff API. In the example `REVIEW_TREE` is the isolated worktree, `PATCH` is the verified forward patch for this hunk, and `SNAPSHOTS` is a stable folder. Confirm the patch targets exactly the files under review. The example shows one tracked file. For a multi-file hunk save each file on both sides and restore the forward patch after capturing A.

```sh
file=src/retry.ts
mkdir -p "$SNAPSHOTS"
cp "$REVIEW_TREE/$file" "$SNAPSHOTS/keep.ts"
git -C "$REVIEW_TREE" apply --reverse --check "$PATCH"
git -C "$REVIEW_TREE" apply --reverse "$PATCH"
cp "$REVIEW_TREE/$file" "$SNAPSHOTS/drop.ts"
git -C "$REVIEW_TREE" apply "$PATCH"

report new --report checkout-retry --kind decision --title "Keep the retry after a timeout?" --what-problem "This checkout adds a retry that can repeat a slow request."
report option --report checkout-retry --letter A --name "Checkout without the retry" --summary "The request ends after the first timeout."
report option --report checkout-retry --letter B --name "Checkout, retries once" --summary "The dashboard tries the request once more."
report code --report checkout-retry --file "$file" --old-version "file:$SNAPSHOTS/drop.ts" --new-version "file:$SNAPSHOTS/keep.ts"
report note --report checkout-retry --section s1 --file "$file" --label "One retry after timeout" --new-line-containing "retryOnce()" --new-note "Can repeat a slow request"
report show --report checkout-retry
report ask --report checkout-retry
```

For an added or deleted file use an empty snapshot on the missing side. When edits overlap, rebuild the candidate and the hunk against the latest review state before showing it. Generate and compare the snapshots locally. One `report ask` publishes the pair and opens its discussion.

## 4. Walk the user through it, as a chain

Run `report ask` for every chunk, in order, before the first pick. After each answer, first run what the notice lists: `report show-next-decision` when the next report still shows the truth, `report discard-queue` when this pick changed its files or its question. Then do the work of the pick below. After a discard, rebuild what changed and ask the discarded reports again, in order.

For each chunk:

1. **Publish its decision** with `report ask --report scan-timeout`. Keep A and B in base/candidate order. Name both after the code they show and its behavior. Screenshots, screencasts and numbers of a side come from that same code.
2. **A drops the hunk.** In a PR review, discard the isolated candidate. In a checkout review, reverse the verified patch in the review worktree and keep the result for the next hunk.
3. **B keeps the hunk.** In a checkout review, leave the hunk in the review worktree for subsequent decisions. In a PR review, verify the isolated worktree contains exactly the candidate. Run `git stash push -u -m "$review_label"` there, record the stash object ID, verify the stash patch and advance. Accumulate the accepted changes and record their stash IDs. Keep the source branch and existing stashes as they are during the walkthrough. For a checkout review, hold the rolling candidate in the review worktree and stash its final patch for the delivery decision.
4. **An alternative or a typed answer:** a question gets `report answer-question`. For a change, run `report let-user-know-it-needs-time`, revise the same decision and diff, and ask again under the same report name: it opens before the decisions still waiting. If the revision affects another queued chunk, regenerate that chunk and ask it again too.
5. **Long work in the background.** When an answer needs long work (new screenshots, a rebuild, a twin-server run), start it in the background, so you can answer the next notice at once.

The user may say "approve the rest" or "skip": take them at their word and move on. If they stop the review, name the decisions left. When the last hunk is settled, ask one delivery decision before changing the reviewed branch or publishing feedback.

## 5. Deliver the review

- **A — Commit to the reviewed branch.** Apply the accumulated changes to that branch, verify the resulting diff against the accepted hunks, then commit.
- **B — Express as a PR review.** Offer this only when reviewing a PR. Attach an editable list of comments anchored to changed lines in the PR. Seed the bodies with the user's exact feedback from this review. The agent selects the source replies and their line anchors. The tool preserves the wording and the user can edit every comment before choosing B. The script posts only those approved comment bodies to the PR.

The final report needs tooling for the editable PR comment section, capturing the edited comments with the pick, and posting them through the script. A branch-only delivery report also needs support for presenting just option A. Until these exist, hold the accumulated changes and record the pending delivery. Once delivery is complete, record the outcome with `coop log`.
