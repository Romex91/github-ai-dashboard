Whether the last message points the user at something to look at (a report, a screenshot, a file or a path) that is not among the artifacts attached to the dashboard, the answers (`answered`) included. Name each.

# A thing to look at is attached, never only named.
BAD: the last message said "Whenever you name a file in the scratchpad, see /private/tmp/…/gear.png", and the screenshot was never attached.
GOOD: the judge names it:
  /private/tmp/…/gear.png

# An answer on the dashboard is attached.
BAD: the last message pointed at the answer "Also, what is 'Does the Pick bar stay put when you choose an option?' doing?", attached with `question answer`, and the judge named it as not attached, every time the agent stopped
GOOD: nothing found: it is among the answers

Refusal: Your last message names things the user cannot open on the dashboard: {found}. Attach each (`artifact add` or `report attach`), then point at it by its title.
