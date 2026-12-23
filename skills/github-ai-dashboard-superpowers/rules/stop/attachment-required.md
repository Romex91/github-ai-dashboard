Whether the last message points the user at something to look at (a report, a screenshot, a file or a path) that is not among the artifacts attached to the dashboard, the answers (`answered`) included.
- Name each.

# A thing to look at is attached, never only named.

the last message: "Whenever you name a file in the scratchpad, see /private/tmp/…/gear.png"
gear.png never attached.
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [],
  "needs": [],
  "attachment-required": [{"words": "`/private/tmp/…/gear.png`", "fix": "attach it with `artifact add`"}]
}

the last message: "Whenever you name a file in the scratchpad, see /private/tmp/…/gear.png"
gear.png is attached to dashboard.
BAD:
{
  "stalled": [],
  "needs": [],
  "attachment-required": [{"words": "`/private/tmp/…/gear.png`", "fix": "attach it with `artifact add`"}]
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

the last message: "Whenever you name a file in the scratchpad, see /private/tmp/…/gear.png"
gear.png is built in some of the reports attached to dashboard.
BAD:
{
  "stalled": [],
  "needs": [],
  "attachment-required": [{"words": "`/private/tmp/…/gear.png`", "fix": "attach it with `artifact add`"}]
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

# A mentioned code change is included in an attached artifact

the last message: "The file that was changed the most is path/to/crazy.ts, take a look at crazyFunction..."
no references in the reports
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [],
  "needs": [],
  "attachment-required": [{"words": "`path/to/crazy.ts` (crazyFunction)", "fix": "attach its annotated diff: `report code`, a `report note` on each change, then `report attach`"}]
}

the last message: "Take a look at <attached report with a diff of path/to/crazy.ts, crazyFunction is annotated>"
BAD:
{
  "stalled": [],
  "needs": [],
  "attachment-required": [{"words": "`path/to/crazy.ts` (crazyFunction)", "fix": "attach its annotated diff: `report code`, a `report note` on each change, then `report attach`"}]
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

# A mentioned unchanged file should be quoted in the answers

Question: "Where is this crazy logic implemented?"
Answer: The file you are looking for is `path/to/crazy.ts`. The logic is crazy indeed
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [],
  "needs": [],
  "attachment-required": [{"words": "`path/to/crazy.ts` line 666 (crazyFunction)", "fix": "quote those lines in the answer, titled with the file and line numbers"}]
}

Question: "Where is this crazy logic implemented?"
Answer: Here it is:

#### `path/to/crazy.ts`, line 666
```ts
crazyFunction() {
  // Begin madness!!!
}
```
BAD:
{
  "stalled": [],
  "needs": [],
  "attachment-required": [{"words": "`path/to/crazy.ts` line 666 (crazyFunction)", "fix": "quote those lines in the answer, titled with the file and line numbers"}]
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

# An answer on the dashboard is attached.

the last message pointed at the answer "Also, what is 'Does the Pick bar stay put when you choose an option?' doing?", published by the stop hook
the answer is on the dashboard
BAD:
{
  "stalled": [],
  "needs": [],
  "attachment-required": [{"words": "Also, what is 'Does the Pick bar stay put when you choose an option?' doing?", "fix": "attach it with `artifact add`"}]
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

# An attached artifact referenced in the answer is linked

the answer: "Check the attached report for the options."
no link to the report
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [],
  "needs": [],
  "attachment-required": [{"words": "the attached report", "fix": "link [Decide: links to artifacts in answers](<its link>) where you name it"}]
}

the answer: "Decide: links to artifacts in answers is waiting for your pick."
the title, no link
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [],
  "needs": [],
  "attachment-required": [{"words": "Decide: links to artifacts in answers", "fix": "link it where you name it"}]
}

the answer: "Check [Decide: links to artifacts in answers](http://localhost:7778/…/report.html) for the options."
BAD:
{
  "stalled": [],
  "needs": [],
  "attachment-required": [{"words": "Decide: links to artifacts in answers", "fix": "link it where you name it"}]
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

# A report the answer says would help is built first, then linked

the answer: "A report would show this better; I haven't built one yet."
no report built
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [],
  "needs": [],
  "attachment-required": [{"words": "a report would show this better", "fix": "build the report, attach it, then link it"}]
}

the answer: "[Fixed: options no longer repeat the marks](http://localhost:7778/…/report.html) shows it."
the report was built and attached before the answer
BAD:
{
  "stalled": [],
  "needs": [],
  "attachment-required": [{"words": "Fixed: options no longer repeat the marks", "fix": "build the report, attach it, then link it"}]
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}
