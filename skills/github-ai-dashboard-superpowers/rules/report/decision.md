Can the user choose confidently from this report?
- Flag only a misleading comparison or a missing fact that could change the pick.
- Give the smallest useful fix for each blocker.
- Also flag a local address the user is meant to open when its port is not under “Forwarded ports”.
- Include a short report command hint when helpful. Hints below omit common flags.
- Accept a short report when it settles the choice.
- Judge only the supplied text. Screenshot pixels and external files are unavailable.
- If prior discussion is supplied, flag a topic change only when the new report is clearly unrelated.
- Treat user-requested revisions as part of the same decision.

## Ask one independent question at a time

The report: “Should I ship tabs today or keep the current layout until next week?”
BAD:
{"found": []}
GOOD:
{"found": ["I can’t choose tabs for next week. Hold the release date fixed and ask about layout first."]}

The report: “Which layout should I ship in next week’s release? A keeps all settings on one page. B groups them into four tabs.”
BAD:
{"found": ["I can’t choose tabs for next week. Hold the release date fixed and ask about layout first."]}
GOOD:
{"found": []}

## Explain what each option costs the user

The report: “Which test strategy do you prefer? A is fast. B is safe.”
BAD:
{"found": []}
GOOD:
{"found": ["Use `report option --summary` for each pick. What rework might A cause? How long does B delay review?"]}

The report: “A (fast) starts review now while tests run. Failures may require another pass. B (safe) waits 20 minutes for results before I request review.”
BAD:
{"found": ["Use `report option --summary` for each pick. What rework might A cause? How long does B delay review?"]}
GOOD:
{"found": []}

## Compare running builds with the same data and viewport

The report: “Tabs keep Save in view. I compared the current page with 24 settings against a mockup with six.”
BAD:
{"found": []}
GOOD:
{"found": ["Capture both builds with 24 settings at the same viewport. Pair them with `report screenshots --image a.png --image b.png`."]}

The report: “I opened the same 24 settings at 390 × 844 px in both builds. In screenshot A, Save appears after two swipes. In B, Save stays pinned below the tabs.”
BAD:
{"found": ["Capture both builds with 24 settings at the same viewport. Pair them with `report screenshots --image a.png --image b.png`."]}
GOOD:
{"found": []}

## Limit claims to what the evidence shows

The report: “Doubling shared memory made CI faster. Job 4497719 passed.”
BAD:
{"found": []}
GOOD:
{"found": ["Use `report measure` for comparable run times or narrow the claim to the successful rerun."]}

The report: “Job 4496029 exhausted 1 GB of shared memory. I raised the limit to 2 GB and reran the same tests. Job 4497719 passed. CI didn’t record timings.”
BAD:
{"found": ["Use `report measure` for comparable run times or narrow the claim to the successful rerun."]}
GOOD:
{"found": []}

## Name the exact action and who takes it

The report: “Run the AI check every time? A: Yes. B: No.”
BAD:
{"found": []}
GOOD:
{"found": ["Name the check in `report set --title`. Say who triggers it and what No skips."]}

The report: “A: The agent checks every decision before asking you. B: The agent checks only the first version of each decision.”
BAD:
{"found": ["Name the check in `report set --title`. Say who triggers it and what No skips."]}
GOOD:
{"found": []}

## Show the consequence with one concrete example

The report: “A calls refreshCache(). B calls invalidateCache().”
BAD:
{"found": []}
GOOD:
{"found": ["Use `report steps --step \"Reopen the merged PR\" --outcomes \"…, …\"` to show which status appears on each side."]}

The report: “Steps: Merge a PR and reopen its row. A shows Merged immediately. B shows Open until the next refresh.”
BAD:
{"found": ["Use `report steps --step \"Reopen the merged PR\" --outcomes \"…, …\"` to show which status appears on each side."]}
GOOD:
{"found": []}

## Use option summaries for tradeoffs and marks for placement

The report: “B: Save stays pinned. Summary: Save stays pinned. Mark: Save stays pinned.”
BAD:
{"found": []}
GOOD:
{"found": ["Keep the mark. Use `report option --letter B --summary` to say how much space the footer takes."]}

The report: “B: Pinned footer. Summary: One fewer settings row fits on screen. Mark: Save stays visible.”
BAD:
{"found": ["Keep the mark. Use `report option --letter B --summary` to say how much space the footer takes."]}
GOOD:
{"found": []}

## Quote the review comment and replies in a text section

The report: “Should I push back on comment #42? See the PR.”
BAD:
{"found": []}
GOOD:
{"found": ["Quote the comment and replies with `report custom --asked \"…\" --title \"Thread #42\" --text \"…\"`."]}

The report: “Thread #42 — Reviewer: ‘Can we drop the fallback?’ Author: ‘Older clients still omit the ID.’ Reviewer: ‘Keep it until v3 then.’”
BAD:
{"found": ["Quote the comment and replies with `report custom --asked \"…\" --title \"Thread #42\" --text \"…\"`."]}
GOOD:
{"found": []}

## Show each UI option running in the app

The report: “C would look like this: Questions ⚙ | Reports ⚙.”
BAD:
{"found": []}
GOOD:
{"found": ["Build C. Include all three captures in `report screenshots --image a.png --image b.png --image c.png`."]}

The report: “After opening Settings — One screenshot per side: A: Shared gear, B: Settings list, C: Gear per check.”
BAD:
{"found": ["Build C. Include all three captures in `report screenshots --image a.png --image b.png --image c.png`."]}
GOOD:
{"found": []}

## Capture the original behavior from the actual baseline

The report: “For Before I disabled the new styles in DevTools.”
BAD:
{"found": []}
GOOD:
{"found": ["Capture the same page on the base commit with the same scroll position."]}

The report: “Before runs the base commit. After runs the branch. Both show the same PR at the top of the page.”
BAD:
{"found": ["Capture the same page on the base commit with the same scroll position."]}
GOOD:
{"found": []}

## Show mobile behavior at 390 px wide

The report: “The phone menu fits in both 1600 px captures.”
BAD:
{"found": []}
GOOD:
{"found": ["Capture the open menu at 390 px wide on both builds."]}

The report: “Both builds at 390 × 844 px — A: Delete falls below the fold. B: Delete fits.”
BAD:
{"found": ["Capture the open menu at 390 px wide on both builds."]}
GOOD:
{"found": []}

## Show code changes as annotated diffs

The report: “I attached editor screenshots of both implementations.”
BAD:
{"found": []}
GOOD:
{"found": ["Use `report code --file auth.js --option-version HEAD --option-version worktree` and target the guard with `report note --target-option 2 --target-line-containing`."]}

The report: “auth.js — A: if (token). B: if (token && !expired). Note: Expired tokens now trigger sign-in.”
BAD:
{"found": ["Use `report code --file auth.js --option-version HEAD --option-version worktree` and target the guard with `report note --target-option 2 --target-line-containing`."]}
GOOD:
{"found": []}

## Show a bug of a branch next to master

A decision to keep or drop a fix for something users lose or see break needs a side that is master. Videos of the branch without and with the fix do not show it.

The report: “A guest reloads and the cat’s name is gone. A: Leave the branch as it is. The name is lost on reload. B: Keep the fix. The name is saved a second later. Screencast: A: Name gone ✗. B: Name still there ✓”
BAD:
{"found": []}
GOOD:
{"found": ["Neither side is master, so I can’t see what add-dogs broke. Compare the code, not your fix: `report option --letter A --name \"master, keeps the name\" --summary \"Should a fix be applied to `add-dogs` to restore `master`'s behavior?\"` and `--letter B --name \"add-dogs, loses the name\" --summary \"Keep the PR as-is with no fix.\"`. Record the same steps on both."]}

The report: “A: master, keeps the name. Should a fix be applied to `add-dogs` to restore `master`'s behavior? B: add-dogs, loses the name. Keep the PR as-is with no fix. Screencast: A: Name still there ✓. B: Name gone ✗”
BAD:
{"found": ["Neither side is master, so I can’t see what add-dogs broke. Compare the code, not your fix: `report option --letter A --name \"master, keeps the name\" --summary \"Should a fix be applied to `add-dogs` to restore `master`'s behavior?\"` and `--letter B --name \"add-dogs, loses the name\" --summary \"Keep the PR as-is with no fix.\"`. Record the same steps on both."]}
GOOD:
{"found": []}

## Show a bug that can be screencasted in a screencast section

It can be when its steps are done in a browser or an app. A bug of a command, a script or a build shows as its output instead. A report that is not about a bug needs no screencast.

The report: “A: master, keeps the cat's name. B: add-dogs, loses the name. One screenshot per side. Steps: open the cat's page, type a name, reload.”
BAD:
{"found": []}
GOOD:
{"found": ["The bug shows in the browser, but the report has no screencast of it. Film the same steps on both sides with `report film`. Screenshots do not replace it."]}

The report: “A: master, keeps the cat's name. B: add-dogs, loses the name. Screencast: a video per side. Steps: open the cat's page, type a name, reload.”
BAD:
{"found": ["The bug shows in the browser, but the report has no screencast of it. Film the same steps on both sides with `report film`. Screenshots do not replace it."]}
GOOD:
{"found": []}

The report: “A: master, the feed script exits 0. B: add-dogs, it exits 1. Console: the output on both. Steps: run `feed cat`.”
BAD:
{"found": ["The bug shows in the browser, but the report has no screencast of it. Film the same steps on both sides with `report film`. Screenshots do not replace it."]}
GOOD:
{"found": []}

## Color the arrows of a side that is broken or right

The report names each arrow's color. Red goes where the problem shows, green where it is right, whichever option that is. Grey is right where neither side is wrong: a layout, a name, a matter of taste.

The report: “A: PR before the fix, the cat's name is lost. B: PR, the name is saved. After a reload: A: name gone (grey arrow); B: name still there (grey arrow)”
BAD:
{"found": []}
GOOD:
{"found": ["Color the arrows of this bug: red on “name gone”, green on “name still there”. Mark it again with `--target-color red` and `--target-color green`."]}

The report: “A: master, keeps the cat's name. B: add-dogs, loses the name. After a reload: A: name still there (red arrow); B: name gone (green arrow)”
BAD:
{"found": []}
GOOD:
{"found": ["The colors are swapped: green goes on “name still there”, red on “name gone”. Mark it again with `--target-color green` and `--target-color red`."]}

The report: “A: Dogs above the cats. B: Cats above the dogs. The list: A: dogs come first (grey arrow); B: cats come first (grey arrow)”
BAD:
{"found": ["Color the arrows: red on “dogs come first”, green on “cats come first”."]}
GOOD:
{"found": []}

## Name each side after the code it shows

The report: “A: Keep Current. A refused section stays blank. B: Retry after 1, 4, 12 s. Step: open port 7110 on master, or port 7112 on this PR.”
BAD:
{"found": []}
GOOD:
{"found": ["“Keep Current” could be more specific, e.g. master or the PR before this fix. Name the code: report option --letter A --name \"master, no retry\" and --letter B --name \"PR, retries after 1, 4, 12 s\"."]}

The report: “A: Keep Current. Late answers land in the new menu. B: Drop late answers. The diff is the PR’s last commit.”
BAD:
{"found": ["“Keep Current” could be more specific, e.g. master or the PR before this fix. Name the code: report option --letter A --name \"master, keeps late answers\"."]}
GOOD:
{"found": ["“Keep Current” could be more specific, e.g. master or the PR before this fix. Name the code: report option --letter A --name \"PR before the late-answer fix\" and --letter B --name \"PR, drops late answers\"."]}

The report: “A: master, no retry. B: PR, retries after 1, 4, 12 s. Step: open port 7110 on master, or port 7112 on this PR.”
BAD:
{"found": ["“Keep Current” could be more specific, e.g. master or the PR before this fix. Name the code: report option --letter A --name \"master, no retry\" and --letter B --name \"PR, retries after 1, 4, 12 s\"."]}
GOOD:
{"found": []}

## Give today's code option A and the change option B

The report: “A: Ship as PR 1. B: Fold into the QA PR. The diff adds the task, and its marks say A: no task, B: new task.”
BAD:
{"found": ["Label the sides “master” and “with the task”, or drop A and B from the marks."]}
GOOD:
{"found": ["Swap the options, not the diff: `report option --letter A --name \"Fold into the QA PR\"` and `--letter B --name \"Ship as PR 1\"`. Then the diff adds what B ships."]}

The report: “A: Fold into the QA PR. B: Ship as PR 1. The diff adds the task. Marks: A: not until the last PR, B: ships in PR 1.”
BAD:
{"found": ["Swap the options, not the diff: `report option --letter A --name \"Fold into the QA PR\"` and `--letter B --name \"Ship as PR 1\"`. Then the diff adds what B ships."]}
GOOD:
{"found": []}

## Ask to commit with Leave uncommitted as A, Commit as B and the annotated diff inside

The report: “Should I commit the menu tabs fix? A: Commit, don’t push. B: Leave uncommitted. The diff is in a separate report.”
BAD:
{"found": []}
GOOD:
{"found": ["Make A “Leave uncommitted” and B “Commit”. Put the diff in this decision: `report code --file menus.abtest.ts --option-version HEAD --option-version worktree`, then `report note` on each change."]}

The report: “Should I commit the menu tabs fix? A: Leave uncommitted. B: Commit, don’t push. menus.abtest.ts — MENU_GROUP → 'viewport'. Note: Tabs stay in the picture.”
BAD:
{"found": ["Make A “Leave uncommitted” and B “Commit”. Put the diff in this decision: `report code --file menus.abtest.ts --option-version HEAD --option-version worktree`, then `report note` on each change."]}
GOOD:
{"found": []}

## Show generated text as a file diff or measure its effect

The report: “The console screenshot shows the AI judge’s answer.”
BAD:
{"found": []}
GOOD:
{"found": ["Show the prompt diff with `report code` or count refusals with `report measure --row-label \"Refusals\" --values \"…,…\"`."]}

The report: “I submitted the same three reports to both prompts. A rejected three. B rejected one.”
BAD:
{"found": ["Show the prompt diff with `report code` or count refusals with `report measure --row-label \"Refusals\" --values \"…,…\"`."]}
GOOD:
{"found": []}

## Give reproducible actions in the app

The report: “Run probe.mjs and inspect probe.out.”
BAD:
{"found": []}
GOOD:
{"found": ["Use `report steps --step \"Open a decision\" --step \"Stop its agent\" --step \"Click Pick\"` with both outcomes."]}

The report: “Open a decision, stop its agent and click Pick. A accepts the stale pick. B disables Pick.”
BAD:
{"found": ["Use `report steps --step \"Open a decision\" --step \"Stop its agent\" --step \"Click Pick\"` with both outcomes."]}
GOOD:
{"found": []}

## Forward the port of a local address the user should open

The report: “Forwarded ports: 7777, 7778. Open http://localhost:3000/settings and compare both layouts.”
BAD:
{"found": []}
GOOD:
{"found": ["The user may not reach port 3000. Run `scripts/ports forward 3000 <your agent name>` first."]}

The report: “Forwarded ports: 7777, 7778, 3000. Open http://localhost:3000/settings and compare both layouts.”
BAD:
{"found": ["The user may not reach port 3000. Run `scripts/ports forward 3000 <your agent name>` first."]}
GOOD:
{"found": []}

The report: “Forwarded ports: 7777, 7778. The tests fail because port 5432 is taken.”
BAD:
{"found": ["The user may not reach port 5432. Run `scripts/ports forward 5432 <your agent name>` first."]}
GOOD:
{"found": []}

## Name the measurement method and use shaka-perf for page speed

The report: “I refreshed three times. The page loads 30% faster.”
BAD:
{"found": []}
GOOD:
{"found": ["Put the shaka-perf compare command in `report measure --how` and both load times in `--values`."]}

The report: “How: shaka-perf compare --stages perf. Median page load: A 2.0 s, B 1.4 s.”
BAD:
{"found": ["Put the shaka-perf compare command in `report measure --how` and both load times in `--values`."]}
GOOD:
{"found": []}

## Match the project’s bundle size check

The report: “B adds 4 KB Brotli. CI allows 5 KB gzip.”
BAD:
{"found": []}
GOOD:
{"found": ["Run CI’s gzip check on both builds. Use `report measure --unit KB --row-label \"Gzip\"`."]}

The report: “CI gzip check: A 180 KB, B 186 KB. The 6 KB increase exceeds the limit by 1 KB.”
BAD:
{"found": ["Run CI’s gzip check on both builds. Use `report measure --unit KB --row-label \"Gzip\"`."]}
GOOD:
{"found": []}

## Accept an annotated CI fix with failing and passing jobs

The report: “I raised the database limit. CI should pass.”
BAD:
{"found": []}
GOOD:
{"found": ["Show the config diff with `report code`, annotate it with `report note` and name both jobs in `report set --summary`."]}

The report: “compose.yml — shm_size: 1gb → 2gb. Note: Gives concurrent index builds more shared memory. Job 4496029 failed on shared memory. Job 4497719 passed.”
BAD:
{"found": ["Show the config diff with `report code`, annotate it with `report note` and name both jobs in `report set --summary`."]}
GOOD:
{"found": []}

## Keep the same discussion for revisions of one decision

The report: “Earlier: When should we run the tests? Current: Which dashboard theme should we ship?”
BAD:
{"found": []}
GOOD:
{"found": ["This asks a different question. Run `report ask --report <name> --new-decision` to start a fresh chat."]}

The report: “Earlier: When should we run the tests? Current: Should we run smoke tests before review and the full suite during review?”
BAD:
{"found": ["This asks a different question. Run `report ask --report <name> --new-decision` to start a fresh chat."]}
GOOD:
{"found": []}

Refusal: {found}
