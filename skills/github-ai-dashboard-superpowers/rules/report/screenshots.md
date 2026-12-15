The decision report about to be asked, by its text view (`report text`), if it is a choice about a screen whose options are drawn in characters instead of screenshots of the app. Or if it holds a screenshot of text an AI wrote: a terminal screenshot (`report console`) of a model's output, a judge's finding or the agent's own prose. Name the report and what it draws.

# A choice about a screen shows each option as a screenshot of the app.
BAD: the stop-gear report's text view drew the gear in characters, and the judge let it through:
  **C: A gear per check**
  Questions  ⚙ ⚙ ⚙ ⚙ ⚙ ⚙ ⚙ ⚙ ⚙ ⚙ ⚙ ⚙ ⚙ ⚙ ⚙ ⚙
  **D: Not editable**
  Questions  ⚙ Ask
GOOD: the same report's text view, its options screenshots of the gear in the app:
  ### What you see after clicking the Stop gear
  _One screenshot per side: A: One box, all checks, B: A list of checks, C: A gear per check, D: Not editable._

# AI-written text is never a screenshot.
BAD: a terminal screenshot of the judge's paragraph about a report
GOOD: `sent back 3 of 3 runs`, as a measure

Refusal: These reports draw a screen in characters, or screenshot AI-written text: {found}. A screen: build each option in the app and screenshot it (report screenshots, one image per option). AI-written text: show what it did as numbers (report measure) or as a diff of the files it changes (report code). Then ask again.
