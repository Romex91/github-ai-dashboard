Each question in new-words, in the user's words, that is not already in questions-listed: only new-words, never a title in answers-since. A request to find something out — check, look into, investigate, explain — is a question too, whatever its wording: what was found is its answer. Not an order to change something, worded as a question; not what the user picked or told the agent to do on the dashboard ("on the dashboard, to …"), unless it asks something.
For each, answeredBy: the title of the answer that answers it, by meaning — the line after `###` and the time in answers-since, or a question in questions-listed —; null when none does yet.

# Asking to find something out is a question, even worded as an order.
BAD: the user typed "Check hook failure in tmux terminals in mac:~/aquaphore-filters-replacement-remove-me".
  The agent reported what it found only in the chat, and the judge found no question.
GOOD: the judge lists it, with no answer:
  {"question": "Check hook failure in tmux terminals in mac:~/aquaphore-filters-replacement-remove-me", "answeredBy": null}

# A question already answered in answers-since is listed with that answer.
(The user, 2026-12-15: "Why are there unanswered questions in the system? Did someone answer them?")
BAD: the user typed "which judge?"; the answer "BTW, is the thing called judge in the code?" answers it; the judge listed it with answeredBy null, and the agent was told to answer it again.
GOOD: {"question": "which judge?", "answeredBy": "BTW, is the thing called judge in the code?"}

# What the user tells the agent to do in a pick is not a question.
BAD: on the dashboard, to "Decide: who puts each question on the answered/unanswered list", the user wrote "The same QA Judge should register the new questions with the JSON API."; the judge listed it as a question with no answer.
GOOD: nothing listed for it: it says what to build.

Refusal: The user asked questions that you have not answered with the Questions API. Answer each one now, in Markdown, with:

{commands}

The dashboard shows the answer to the user. Then go on with what you were doing: if a `report ask` was waiting, ask that report again.
