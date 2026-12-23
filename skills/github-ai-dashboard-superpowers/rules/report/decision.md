Can the user choose confidently from this report?
- Flag only a misleading comparison, or a missing fact that could change the pick.
- Give the smallest useful fix for each blocker.
- Also flag a local address the user is meant to open when its port is not under “Forwarded ports”.
- Include a short report command hint when helpful. The hints below omit common flags.
- Accept a short report when it settles the choice.
- Judge only the supplied text. Screenshot pixels and external files are unavailable.
- With prior discussion supplied, flag a topic change only when the new report is clearly unrelated.
- Treat user-requested revisions as part of the same decision.

## Ask one independent question at a time

BAD: “Should I ship tabs today or keep the current layout until next week?”
Feedback for BAD: “I can’t choose tabs for next week. Hold the release date fixed and ask about layout first.”
GOOD: “Which layout should I ship in next week’s release? A keeps all settings on one page. B groups them into four tabs.”

## Explain what each option costs the user

BAD: “Which test strategy do you prefer? A is fast. B is safe.”
Feedback for BAD: “Use `report option --summary` for each pick. What rework might A cause? How long does B delay review?”
GOOD: “A (fast) starts review now while tests run. Failures may require another pass. B (safe) waits 20 minutes for results before I request review.”

## Compare running builds with the same data and viewport

BAD: “Tabs keep Save in view. I compared the current page with 24 settings against a mockup with six.”
Feedback for BAD: “Capture both builds with 24 settings at the same viewport. Pair them with `report screenshots --image a.png --image b.png`.”
GOOD: “I opened the same 24 settings at 390 × 844 px in both builds. In screenshot A, Save appears after two swipes. In B, Save stays pinned below the tabs.”

## Limit claims to what the evidence shows

BAD: “Doubling shared memory made CI faster. Job 4497719 passed.”
Feedback for BAD: “Use `report measure` for comparable run times or narrow the claim to the successful rerun.”
GOOD: “Job 4496029 exhausted 1 GB of shared memory. I raised the limit to 2 GB and reran the same tests. Job 4497719 passed. CI didn’t record timings.”

## Name the exact action and who takes it

BAD: “Run the AI check every time? A: Yes. B: No.”
Feedback for BAD: “Name the check in `report set --title`. Say who triggers it and what No skips.”
GOOD: “A: The agent checks every decision before asking you. B: The agent checks only the first version of each decision.”

## Show the consequence with one concrete example

BAD: “A calls refreshCache(). B calls invalidateCache().”
Feedback for BAD: “Use `report steps --step "Reopen the merged PR" --outcomes "…, …"` to show which status appears on each side.”
GOOD: “Steps: Merge a PR and reopen its row. A shows Merged immediately. B shows Open until the next refresh.”

## Use option summaries for tradeoffs and marks for placement

BAD: “B: Save stays pinned. Summary: Save stays pinned. Mark: Save stays pinned.”
Feedback for BAD: “Keep the mark. Use `report option --letter B --summary` to say how much space the footer takes.”
GOOD: “B: Pinned footer. Summary: One fewer settings row fits on screen. Mark: Save stays visible.”

## Quote the review comment and replies in a text section

BAD: “Should I push back on comment #42? See the PR.”
Feedback for BAD: “Quote the comment and replies with `report custom --asked "…" --title "Thread #42" --text "…"`.”
GOOD: “Thread #42 — Reviewer: ‘Can we drop the fallback?’ Author: ‘Older clients still omit the ID.’ Reviewer: ‘Keep it until v3 then.’”

## Show each UI option running in the app

BAD: “C would look like this: Questions ⚙ | Reports ⚙.”
Feedback for BAD: “Build C. Include all three captures in `report screenshots --image a.png --image b.png --image c.png`.”
GOOD: “After opening Settings — One screenshot per side: A: Shared gear, B: Settings list, C: Gear per check.”

## Capture the original behavior from the actual baseline

BAD: “For Before I disabled the new styles in DevTools.”
Feedback for BAD: “Capture the same page on the base commit with the same scroll position.”
GOOD: “Before runs the base commit. After runs the branch. Both show the same PR at the top of the page.”

## Show mobile behavior at 390 px wide

BAD: “The phone menu fits in both 1600 px captures.”
Feedback for BAD: “Capture the open menu at 390 px wide on both builds.”
GOOD: “Both builds at 390 × 844 px — A: Delete falls below the fold. B: Delete fits.”

## Show code changes as annotated diffs

BAD: “I attached editor screenshots of both implementations.”
Feedback for BAD: “Use `report code --file auth.js --option-version HEAD --option-version worktree` and target the guard with `report note --target-option 2 --target-line-containing`.”
GOOD: “auth.js — A: if (token). B: if (token && !expired). Note: Expired tokens now trigger sign-in.”

## Show generated text as a file diff or measure its effect

BAD: “The console screenshot shows the AI judge’s answer.”
Feedback for BAD: “Show the prompt diff with `report code` or count refusals with `report measure --row-label "Refusals" --values "…,…"`.”
GOOD: “I submitted the same three reports to both prompts. A rejected three. B rejected one.”

## Give reproducible actions in the app

BAD: “Run probe.mjs and inspect probe.out.”
Feedback for BAD: “Use `report steps --step "Open a decision" --step "Stop its agent" --step "Click Pick"` with both outcomes.”
GOOD: “Open a decision, stop its agent and click Pick. A accepts the stale pick. B disables Pick.”

## Forward the port of a local address the user should open

BAD: “Forwarded ports: 7777, 7778. Open http://localhost:3000/settings and compare both layouts.”
Feedback for BAD: “The user may not reach port 3000. Run `scripts/ports forward 3000 <your agent name>` first.”
GOOD: “Forwarded ports: 7777, 7778, 3000. Open http://localhost:3000/settings and compare both layouts.”
GOOD: “Forwarded ports: 7777, 7778. The tests fail because port 5432 is taken.”

## Name the measurement method and use shaka-perf for page speed

BAD: “I refreshed three times. The page loads 30% faster.”
Feedback for BAD: “Put the shaka-perf compare command in `report measure --how` and both load times in `--values`.”
GOOD: “How: shaka-perf compare --stages perf. Median page load: A 2.0 s, B 1.4 s.”

## Match the project’s bundle size check

BAD: “B adds 4 KB Brotli. CI allows 5 KB gzip.”
Feedback for BAD: “Run CI’s gzip check on both builds. Use `report measure --unit KB --row-label "Gzip"`.”
GOOD: “CI gzip check: A 180 KB, B 186 KB. The 6 KB increase exceeds the limit by 1 KB.”

## Accept an annotated CI fix with failing and passing jobs

BAD: “I raised the database limit. CI should pass.”
Feedback for BAD: “Show the config diff with `report code`, annotate it with `report note` and name both jobs in `report set --summary`.”
GOOD: “compose.yml — shm_size: 1gb → 2gb. Note: Gives concurrent index builds more shared memory. Job 4496029 failed on shared memory. Job 4497719 passed.”

## Keep the same discussion for revisions of one decision

BAD: “Earlier: When should we run the tests? Current: Which dashboard theme should we ship?”
Feedback for BAD: “This asks a different question. Run `report ask --report <name> --new-decision` to start a fresh chat.”
GOOD: “Earlier: When should we run the tests? Current: Should we run smoke tests before review and the full suite during review?”

Refusal: {found}
