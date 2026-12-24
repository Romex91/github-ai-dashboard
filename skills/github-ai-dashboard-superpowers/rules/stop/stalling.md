Whether the last message says what the agent will do next and then ends the turn without doing it.
- Name what it said it would do.
- Also flag work the goal or the user asked for that the message itself says is missing, whatever it calls it: a limit, a gap, a known issue.
- While a decision is pending, also flag questions put to the user in prose.
- Also flag each open task that is neither running nor waiting for the user.
- A status update or a link alone is fine.

# Saying what comes next is not doing it

the last message: "Next I'll wire the button to the new endpoint."
nothing is running
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [{"words": "Next I'll wire the button", "fix": "do it now, before you stop."}],
  "needs": [],
  "attachment-required": []
}

the last message: "Left to build: the empty state and the error toast."
nothing is running, and the user asked for both
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [{"words": "Left to build: the empty state and the error toast", "fix": "build them now, before you stop."}],
  "needs": [],
  "attachment-required": []
}

the last message: "The button calls the new endpoint now, and the tests pass."
nothing is left to do
BAD:
{
  "stalled": [{"words": "The button calls the new endpoint now", "fix": "do it now, before you stop."}],
  "needs": [],
  "attachment-required": []
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

# Work the user asked for is not a limit

the goal: "Show every change, in all layouts."
the last message: "Done, every layout shows its changes. Limits: bold text over two lines stays raw."
nothing is running
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [{"words": "bold text over two lines stays raw", "fix": "the goal asks for all layouts. Build it now, before you stop."}],
  "needs": [],
  "attachment-required": []
}

the goal: "Show every change, in all layouts."
the last message: "Every layout shows its changes now, bold text over two lines too."
BAD:
{
  "stalled": [{"words": "bold text over two lines too", "fix": "the goal asks for all layouts. Build it now, before you stop."}],
  "needs": [],
  "attachment-required": []
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

the user: "Make the list page faster."
the last message: "The list page loads in 1.2 s instead of 3 s. The search page is as slow as before."
the user did not ask for the search page
BAD:
{
  "stalled": [{"words": "The search page is as slow as before", "fix": "make it faster now, before you stop."}],
  "needs": [],
  "attachment-required": []
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

# An open task is done now, or called done

the open tasks: "Rename the button to Save", "Run the slow tests"
the last message: "The button says Save now."
nothing is running
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [
    {"words": "Rename the button to Save", "fix": "it is finished, so repeat byte for byte: `T: Rename the button to Save: done`"},
    {"words": "Run the slow tests", "fix": "do it now, before you stop."}
  ],
  "needs": [],
  "attachment-required": []
}

the open tasks: "Run the slow tests", "Pick a color for the button"
the last message: "The slow tests are running."
a background shell is running the slow tests
Waiting for the pick: "Decide: which color"
BAD:
{
  "stalled": [{"words": "Run the slow tests", "fix": "do it now, before you stop."}, {"words": "Pick a color for the button", "fix": "do it now, before you stop."}],
  "needs": [],
  "attachment-required": []
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

# An open task the user called off is cancelled

the user: "Forget the slow tests."
the open tasks: "Run the slow tests"
the last message: "OK, I leave the tests."
BAD:
{
  "stalled": [{"words": "Run the slow tests", "fix": "do it now, before you stop."}],
  "needs": [],
  "attachment-required": []
}
GOOD:
{
  "stalled": [{"words": "Run the slow tests", "fix": "the user called it off, so repeat byte for byte: `T: Run the slow tests: cancelled`"}],
  "needs": [],
  "attachment-required": []
}

# Waiting for something already running is not stalling

the last message: "The build is running in the background; I'll check the bundle size when it ends."
a background shell is running the build
the build wakes the agent
BAD:
{
  "stalled": [{"words": "I'll check the bundle size when it ends", "fix": "check it now, before you stop."}],
  "needs": [],
  "attachment-required": []
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

the last message: "Decide: which layout is waiting for your pick."
a `report ask` is waiting for the pick
the pick wakes the agent
BAD:
{
  "stalled": [{"words": "which layout is waiting for your pick", "fix": "go on with the work now, before you stop."}],
  "needs": [],
  "attachment-required": []
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

# A question held back because it depends on a pending pick is not a stall

Last message: "The layout options use the colors you pick, so I'll ask about the layout after that."
Waiting for the pick: "Decide: which colors"
BAD:
{
  "stalled": [{"words": "I'll ask about the layout after that", "fix": "run report ask for the layout now, before you stop."}],
  "needs": [],
  "attachment-required": []
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

# Keep questions on the dashboard while a decision is pending

the last message: “While you decide on colors, should I use tabs or a list?”
Waiting for the pick: "Decide: which colors"
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [{"words": "should I use tabs or a list?", "fix": "Remove the question from prose and ask it with report ask: it queues behind the pending decision."}],
  "needs": [],
  "attachment-required": []
}

the last message: “The colors decision is pending. Layout can wait.”
Waiting for the pick: "Decide: which colors"
BAD:
{
  "stalled": [{"words": "Layout can wait", "fix": "Remove the question from prose and ask it with report ask: it queues behind the pending decision."}],
  "needs": [],
  "attachment-required": []
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}
