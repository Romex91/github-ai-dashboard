The decision report about to be asked, by its text view, if the user could not pick from it:
- it tells the choice by the code (lines, files, function names, the agent's own shorthand) instead of what each option changes for the user;
- its option names do not say what happens if the user picks them;
- an option hides what it costs the user: a risk, or the time it takes.
- an option card repeats a mark: the card's words go, never the mark.

For each, name the ONE section that would clear it up without more reading: a screenshot of what each option shows, steps the user can follow to see the problem, a measurement, a before/after output. Never more prose.

Not a report the user already answered: it is settled.

A CI fix (a change to CI config or the scripts CI runs) is picked from by its annotated diff and the CI jobs it fixes: do not ask what it costs the CI machine, nor for a measurement.

# A report the user cannot pick from gets the section that would let them, not more words.
BAD: the code-verdict report's text view, and the judge let it through. The user: "I don't understand a toss about your problem. What does copied by hand mean?"
  ## Adding a stop-hook check: copy 7 lines in two files, or add 1 line to a table?
  **Problem:** Each check that names bad reports is copied by hand.
  - **A: Keep copying** — 7 lines in stop-hook.ts and checks.ts per check
  - **C: One table** — One table in checks.ts builds the prompt and the refusal: 1 line
GOOD: the judge names the report and the section that would let the user pick:
  code-verdict: told by line counts and file names; add steps that show the risk: leave out one of the 7 lines, end a turn with a report that mixes two decisions, and see the hook let it through

# An option's name says what happens if the user picks it.
BAD: `I test it`
GOOD: `AI testing`
BAD: `You test it`
GOOD: `Manual testing`, with the testing instructions in the option

# An option says what it risks and how long it takes.
BAD: `AI testing on the live dashboard`
GOOD: `AI testing on the live dashboard`, with: your dashboard may reload
BAD: `AI testing on the twin servers`
GOOD: `AI testing on the twin servers`, with: about 10 minutes longer

# An option card does not repeat a mark: the mark explains, the card is cut to its name.
(The user, 2026-12-14: "All different parts on the screenshots should be annotated, but I don't want the screenshots to be cluttered with avoidable repetition. So I'd rather have the options shortened when there is a clarifying screenshot beneath.")
BAD: a card `Bar stays bottom left` beside the mark `Pick bar: A: moved under B, B: same place`
GOOD: the card names the option, `Bar stays put`; the mark explains it

# A report names the one thing it is about, never a word for several of them.
(The user, 2026-12-15: "You said the judge when in reality there are 6 judges in the stop hook. You had to be more specific: which judge?")
BAD: the stop-checks report, and the check let it through:
  **Problem:** Each stop-hook check is one AI call (the judge). On Haiku it lists 40-50 answered questions as findings.
  - **B: Judge marks what holds**
GOOD: the check names the report and what it must say instead:
  judge-nothing: "the judge" is any of the 6 stop-hook checks; name the one that misfires, the "unanswered questions" check, in the problem and the options

# All nouns used in the report should be specific.
BAD: Run the AI check every ask?
GOOD: Run the `insight` AI check for every call of `report ask`?

# An option says who does what: who asks, who picks, who runs it.
(The user, 2026-12-15, on the asking-counts report: "What is being asked by whom? By the agent or me?")
BAD: the asking-counts report's option, and the check let it through:
  - **C: Tell both checks what is being asked** — Both still run, knowing the titles in progress
GOOD: the option, written so it names who asks whom:
  - **C: Tell both checks which decisions the agent is asking you** — Both still run, knowing the titles the agent's report ask is sending you

# A report about a linked comment quotes it in full, with its replies, in a custom section.
(The user, 2026-12-15: "suggest adding a custom section with full quote of the comment including replies for links")
BAD: the reply-bugbot-null-commit report, and the check let it through. The comment is only a link:
  ## Which reply to Bugbot's 'Missing commit skips finished bundle job'?
  ### Reply to https://github.com/Popmenu/popmenu/pull/39017#discussion_r4929485413
GOOD: the check names the report and the section to add:
  reply-bugbot-null-commit: the comment is only a link; add `report custom --title "Bugbot's comment, with replies"` quoting it in full: "Missing commit skips finished bundle job. Low Severity. The last commit is taken from the newest pipeline, but that pipeline can still lack both `trigger_parameters.git.checkout_sha` and `vcs.revision` …", then each reply under it

Refusal: You could not pick from these reports without reading the code. Add the section named for each, attach again, then ask again: {found}
