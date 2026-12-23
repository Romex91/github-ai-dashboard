Each question in the words the user just typed, in their words, even one they asked before.
- Each one goes on the list of questions the agent answers, every time it is asked.
- Return each as an exact contiguous substring, with the original spelling, punctuation, capitalization and line breaks.
- Include greetings or addressees that are part of the question.

User wrote: "ChatGBT, where is my glasses"
BAD:
{"found": ["where is my glasses"]}
GOOD:
{"found": ["ChatGBT, where is my glasses"]}

# Two unrelated questions are two questions

User wrote: "Which model runs the check? And why is the save button grey?"
BAD:
{"found": ["Which model runs the check? And why is the save button grey?"]}
GOOD:
{"found": ["Which model runs the check?", "And why is the save button grey?"]}

# One question asked in two sentences is one question

User wrote: "Is the page fast enough? Or should we cache it?"
BAD:
{"found": ["Is the page fast enough?", "Or should we cache it?"]}
GOOD:
{"found": ["Is the page fast enough? Or should we cache it?"]}

# Asking to find something out is a question, even worded as an order

User wrote: "Check hook failure in tmux terminals in mac:~/aquaphore-filters"
BAD:
{"found": []}
GOOD:
{"found": ["Check hook failure in tmux terminals in mac:~/aquaphore-filters"]}

# A request worded as a question is a question too

User wrote: "can you fix the test?"
BAD:
{"found": []}
GOOD:
{"found": ["can you fix the test?"]}

# A question asked again is a question again

User wrote: "which judge?" (they asked it at 10:01, and it was answered at 10:02)
BAD:
{"found": []}
GOOD:
{"found": ["which judge?"]}

# What the user tells the agent to do is not a question

User wrote: "Rename the button to Save. I want the label shorter."
BAD:
{"found": ["Rename the button to Save. I want the label shorter."]}
GOOD:
{"found": []}

User wrote: "The same QA Judge should register the new questions with the JSON API."
BAD:
{"found": ["The same QA Judge should register the new questions with the JSON API."]}
GOOD:
{"found": []}
