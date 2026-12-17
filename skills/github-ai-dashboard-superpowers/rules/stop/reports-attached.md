Whether the last message points the user at something to look at (a report, a screenshot, a file or a path) that is not among the artifacts attached to the dashboard, the answers (`answered`) included. Name each.

# A thing to look at is attached, never only named.
BAD: 
  the last message: "Whenever you name a file in the scratchpad, see /private/tmp/…/gear.png"
  gear.png never attached.
  Refusal: `/private/tmp/…/gear.png`: attach it with `artifact add`
GOOD:
  the last message: "Whenever you name a file in the scratchpad, see /private/tmp/…/gear.png"
  gear.png is attached to dashboard.
GOOD:
  the last message said "Whenever you name a file in the scratchpad, see /private/tmp/…/gear.png"
  gear.png is built in some of the reports attached to dashboard.

# A mentioned code change is included in an attached artifact
BAD: 
  the last message: "The file that was changed the most is path/to/crazy.ts, take a look at crazyFunction..."
  no references in the reports
  Refusal: `path/to/crazy.ts` (crazyFunction): attach its annotated diff: `report code`, a `report note` on each change, then `report attach`
GOOD:
  the last message: "Take a look at <attached report with a diff of path/to/crazy.ts, crazyFunction is annotated>"

# A mentioned unchanged file should be quoted in the answers
Question: "Where is this crazy logic implemented?"
BAD:
  Answer: The file you are looking for is `path/to/crazy.ts`. The logic is crazy indeed
  Refusal: `path/to/crazy.ts` line 666 (crazyFunction): quote those lines in the answer, titled with the file and line numbers
GOOD:
  Answer: Here it is:

  #### `path/to/crazy.ts`, line 666
  ```ts
  crazyFunction() {
    // Begin madness!!!
  }
  ```



# An answer on the dashboard is attached.
BAD: the last message pointed at the answer "Also, what is 'Does the Pick bar stay put when you choose an option?' doing?", attached with `question answer`, and the judge named it as not attached, every time the agent stopped
GOOD: the answer is on the dashboard, attached with `question answer`, and the agent stops

# An attached artifact referenced in the answer is linked
BAD:
  the answer: "Check the attached report for the options."
  no link to the report
  Refusal: "the attached report": link [Decide: links to artifacts in answers](<its link>) where you name it
BAD:
  the answer: "Decide: links to artifacts in answers is waiting for your pick."
  the title, no link
  Refusal: "Decide: links to artifacts in answers": link it where you name it
GOOD:
  the answer: "Check [Decide: links to artifacts in answers](http://localhost:7778/…/report.html) for the options."

# A report the answer says would help is built first, then linked
BAD:
  the answer: "A report would show this better; I haven't built one yet."
  no report built
  Refusal: "a report would show this better": build the report, attach it, then link it
GOOD:
  the answer: "[Fixed: options no longer repeat the marks](http://localhost:7778/…/report.html) shows it."
  the report was built and attached before the answer
