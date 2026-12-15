Whether the last message says what the agent will do next and then ends the turn without doing it: nothing it started is still running (a background task, a server, a `report ask`), and it asks the user nothing. Name what it said it would do. Nothing when the message ends because the work is done, or because it waits for something already running.

# Saying what comes next is not doing it.
BAD: the last message ended "Next I'll build the first group, the basic stop checks, starting with stalling.",
  nothing was running, and the user had to ask "stalled?".
GOOD: the judge names it:
  build the basic stop checks, starting with stalling

Refusal: You said what you would do next and stopped: {found}. Nothing waits on the user and nothing you started is running, so do it now.
