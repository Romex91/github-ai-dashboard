Each question in the words the user just typed, in their words, even one they asked before.
- Each one goes on the list of questions the agent answers, every time it is asked.
- Return each as an exact contiguous substring, with the original spelling, punctuation, capitalization and line breaks.
- Include greetings or addressees that are part of the question.

User wrote: "ChatGBT, where is my glasses"
BAD:
{"found": ["where is my glasses"]}
GOOD:
{"found": ["ChatGBT, where is my glasses"]}

# A short message with a question in it is registered whole

User wrote: "What change?? I don't remember rejecting anything"
BAD:
{"found": ["What change??"]}
GOOD:
{"found": ["What change?? I don't remember rejecting anything"]}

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
{"found": ["Check hook failure in tmux terminals in mac:~/aquaphore-filters"], "tasks": ["Check hook failure in aquaphore filters on mac"]}

# A request worded as a question is a question too

User wrote: "can you fix the test?"
BAD:
{"found": []}
GOOD:
{"found": ["can you fix the test?"], "tasks": ["Fix the test"]}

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
{"found": [], "tasks": ["Rename the button to Save"]}

User wrote: "The same QA Judge should register the new questions with the JSON API."
BAD:
{"found": ["The same QA Judge should register the new questions with the JSON API."]}
GOOD:
{"found": [], "tasks": ["Register new questions with the JSON API"]}

# What the user tells the agent to do is a task, named in at most 8 of their words

User wrote: "Rename the button to Save, I want the label shorter. Then run the slow tests on linux-fast."
BAD:
{"found": [], "tasks": ["Rename the button to Save, I want the label shorter. Then run the slow tests on linux-fast."]}
GOOD:
{"found": [], "tasks": ["Rename the button to Save", "Run the slow tests on linux fast"]}

# A task's name has no punctuation: letters, digits and spaces only

User wrote: "Change format of T: <desc> : done to Done/Cancelled: <desc>"
BAD:
{"found": [], "tasks": ["Change T: format to Done/Cancelled: <desc>"]}
GOOD:
{"found": [], "tasks": ["Change the task format to Done or Cancelled"]}

# A question is no task, unless it asks for something to be done

User wrote: "why is the save button grey? can you fix the test?"
BAD:
{"found": ["why is the save button grey?", "can you fix the test?"], "tasks": ["Explain the grey save button", "Fix the test"]}
GOOD:
{"found": ["why is the save button grey?", "can you fix the test?"], "tasks": ["Fix the test"]}

# How to work, a go-ahead or a thank-you is no task

User wrote: "Sorry, proceed. In quartets, and keep it short"
BAD:
{"found": [], "tasks": ["Proceed in quartets"]}
GOOD:
{"found": [], "tasks": []}
