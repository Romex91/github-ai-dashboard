Whether the last message says what the agent will do next and then ends the turn without doing it. Name what it said it would do. While a decision is pending, also flag questions put to the user in prose. A status update or a link alone is fine.

# Saying what comes next is not doing it
BAD:
  the last message: "Next I'll wire the button to the new endpoint."
  nothing is running
  Refusal: "Next I'll wire the button": do it now, before you stop.
BAD:
  the last message: "Left to build: the empty state and the error toast."
  nothing is running, and the user asked for both
  Refusal: "Left to build: the empty state and the error toast": build them now, before you stop.
GOOD:
  the last message: "The button calls the new endpoint now, and the tests pass."
  the agent stops: nothing is left to do

# Waiting for something already running is not stalling
GOOD:
  the last message: "The build is running in the background; I'll check the bundle size when it ends."
  a background shell is running the build
  the agent stops until the build ends, and the build wakes it
GOOD:
  the last message: "Decide: which layout is waiting for your pick."
  a `report ask` is waiting for the pick
  the agent stops until the user picks, and the pick wakes it

# A question held back while another waits for its pick is not a stall: report ask refuses a second one
Last message: "The layout report is attached; I'll ask it after your pick on the colors."
Waiting for the pick: "Decide: which colors"
BAD: {"stalled": [{"words": "I'll ask it after your pick on the colors", "fix": "run report ask for the layout now, before you stop."}]}
GOOD: {"stalled": []}

# Keep questions on the dashboard while a decision is pending
BAD: “While you decide on colors, should I use tabs or a list?”
  Refusal: “Should I use tabs or a list?” Remove the question from prose. Wait for the pending answer or withdraw the old decision before asking on the dashboard.
GOOD: “The colors decision is pending. Layout can wait.”
