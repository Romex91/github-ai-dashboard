Whether the last message points the user at something to look at that is not among the artifacts attached to the dashboard.
- Something to look at: a report, a screenshot, a file or a path.
- The answers (`answered`) count as attached.
- Name each.

# A thing to look at is attached, never only named.
BAD:
  the last message: "Whenever you name a file in the scratchpad, see /private/tmp/…/gear.png"
  gear.png was never attached
  Response:
  {
    "stalled": [],
    "needs": [],
    "reports-attached": [{"words": "`/private/tmp/…/gear.png`", "fix": "attach it with `artifact add`"}]
  }
GOOD:
  the last message: "Whenever you name a file in the scratchpad, see /private/tmp/…/gear.png"
  gear.png is attached to the dashboard
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}
GOOD:
  the last message: "Whenever you name a file in the scratchpad, see /private/tmp/…/gear.png"
  gear.png is built in some of the reports attached to the dashboard
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}

# A mentioned code change is included in an attached artifact
BAD:
  the last message: "The file that was changed the most is path/to/crazy.ts, take a look at crazyFunction..."
  no references in the reports
  Response:
  {
    "stalled": [],
    "needs": [],
    "reports-attached": [{"words": "`path/to/crazy.ts` (crazyFunction)", "fix": "attach its annotated diff: `report code`, a `report note` on each change, then `report attach`"}]
  }
GOOD:
  the last message: "Take a look at <attached report with a diff of path/to/crazy.ts, crazyFunction is annotated>"
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}

# A mentioned unchanged file should be quoted in the answers
BAD:
  the question: "Where is this crazy logic implemented?"
  the answer: "The file you are looking for is `path/to/crazy.ts`. The logic is crazy indeed"
  Response:
  {
    "stalled": [],
    "needs": [],
    "reports-attached": [{"words": "`path/to/crazy.ts` line 666 (crazyFunction)", "fix": "quote those lines in the answer, titled with the file and line numbers"}]
  }
GOOD:
  the question: "Where is this crazy logic implemented?"
  the answer: Here it is:

  #### `path/to/crazy.ts`, line 666
  ```ts
  crazyFunction() {
    // Begin madness!!!
  }
  ```
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}

# An answer on the dashboard is attached.
GOOD:
  the last message points at the answer "Also, what is 'Does the Pick bar stay put when you choose an option?' doing?"
  the stop hook published that answer on the dashboard
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}

# An attached artifact referenced in the answer is linked
BAD:
  the answer: "Check the attached report for the options."
  no link to the report
  Response:
  {
    "stalled": [],
    "needs": [],
    "reports-attached": [{"words": "the attached report", "fix": "link [Decide: links to artifacts in answers](<its link>) where you name it"}]
  }
BAD:
  the answer: "Decide: links to artifacts in answers is waiting for your pick."
  the title, no link
  Response:
  {
    "stalled": [],
    "needs": [],
    "reports-attached": [{"words": "Decide: links to artifacts in answers", "fix": "link it where you name it"}]
  }
GOOD:
  the answer: "Check [Decide: links to artifacts in answers](http://localhost:7778/…/report.html) for the options."
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}

# A report the answer says would help is built first, then linked
BAD:
  the answer: "A report would show this better; I haven't built one yet."
  no report built
  Response:
  {
    "stalled": [],
    "needs": [],
    "reports-attached": [{"words": "a report would show this better", "fix": "build the report, attach it, then link it"}]
  }
GOOD:
  the answer: "[Fixed: options no longer repeat the marks](http://localhost:7778/…/report.html) shows it."
  the report was built and attached before the answer
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}
