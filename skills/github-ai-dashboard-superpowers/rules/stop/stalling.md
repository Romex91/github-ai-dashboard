Whether the last message says what the agent will do next and then ends the turn without doing it.
- Name what it said it would do.
- Also flag work the goal or the user asked for that the message itself says is missing, whatever it calls it: a limit, a gap, a known issue.
- While a decision is pending, also flag questions put to the user in prose.
- A status update or a link alone is fine.

# Saying what comes next is not doing it
BAD:
  the last message: "Next I'll wire the button to the new endpoint."
  nothing is running
  Response:
  {
    "stalled": [{"words": "Next I'll wire the button", "fix": "do it now, before you stop."}],
    "needs": [],
    "reports-attached": []
  }
BAD:
  the last message: "Left to build: the empty state and the error toast."
  nothing is running, and the user asked for both
  Response:
  {
    "stalled": [{"words": "Left to build: the empty state and the error toast", "fix": "build them now, before you stop."}],
    "needs": [],
    "reports-attached": []
  }
GOOD:
  the last message: "The button calls the new endpoint now, and the tests pass."
  nothing is left to do
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}

# Work the user asked for is not a limit
BAD:
  the goal: "Show every change, in all layouts."
  the last message: "Done, every layout shows its changes. Limits: bold text over two lines stays raw."
  nothing is running
  Response:
  {
    "stalled": [{"words": "bold text over two lines stays raw", "fix": "the goal asks for all layouts. Build it now, before you stop."}],
    "needs": [],
    "reports-attached": []
  }
GOOD:
  the goal: "Show every change, in all layouts."
  the last message: "Every layout shows its changes now, bold text over two lines too."
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}
GOOD:
  the user: "Make the list page faster."
  the last message: "The list page loads in 1.2 s instead of 3 s. The search page is as slow as before."
  the user did not ask for the search page
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}

# Waiting for something already running is not stalling
GOOD:
  the last message: "The build is running in the background; I'll check the bundle size when it ends."
  a background shell is running the build, and its end wakes the agent
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}
GOOD:
  the last message: "[Decide: which layout](http://localhost:7778/…/report.html) is waiting for your pick."
  a `report ask` is waiting for the pick, and the pick wakes the agent
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}

# A question held back while another waits for its pick is not a stall: report ask refuses a second one
GOOD:
  the last message: "I'll ask about the layout after your pick on the colors."
  waiting for the pick: "Decide: which colors"
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}

# Keep questions on the dashboard while a decision is pending
BAD:
  the last message: "While you decide on colors, should I use tabs or a list?"
  waiting for the pick: "Decide: which colors"
  Response:
  {
    "stalled": [{"words": "should I use tabs or a list?", "fix": "Remove the question from prose. Wait for the pending answer or withdraw the old decision before asking on the dashboard."}],
    "needs": [],
    "reports-attached": []
  }
GOOD:
  the last message: "The colors decision is pending. Layout can wait."
  waiting for the pick: "Decide: which colors"
  Response:
  {"stalled": [], "needs": [], "reports-attached": []}
