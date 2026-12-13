# Stop hook

Before an agent in a dashboard terminal ends its turn, Opus reads these rules,
what the user said, the checkout's artifacts, answers, TODO list and
cooperation log, and the turn's last message. The turn does not end while a
rule is broken; the agent gets the refusal below with what to run.

## The goal

An insightful dashboard: every report an agent made is attached there, never only named in a message. The user works with AI agents by deciding, never by reading. Whatever an agent needs from them — a pick between options, a yes, an answer, a fix or a permission only they can give, a way past something that blocks the agent — reaches them as ONE question in the prompt tool, after a report that shows the options. The user never has to read a message to find out that something is wanted from them, or what. And every question the user asks gets an answer they can open on the dashboard.

## Unanswered questions

Each question the user asked that no answer among the artifacts answers, by meaning, in the user's words. A request to find something out — check, look into, investigate, explain — is a question too, whatever its wording: what was found is its answer. Not an order to change something, worded as a question.

# Asking to find something out is a question, even worded as an order.
BAD unanswered: [] — the user typed "Check hook failure in tmux terminals in mac:~/aquaphore-filters-replacement-remove-me" and the agent reported its findings only in the chat
GOOD unanswered: ["Check hook failure in tmux terminals in mac:~/aquaphore-filters-replacement-remove-me"]

Refusal: The user asked questions that you have not answered with the Questions API. Answer each one now, in Markdown, with:

{commands}

The dashboard shows the answer to the user. Then go on with what you were doing: if you were waiting on a prompt-tool question, ask it again.

## Needs the user

Whether the last message needs anything at all from the user: a choice, a confirmation, an answer, an action, or it stops because it is blocked or waits on them. Say what, in a few words. Nothing when it only reports what was done and found, and the work goes on or is complete without them.

Refusal: Your last message needs something from the user ({needs}), and leaves them to find it in the text. Ask it with AskUserQuestion, the question starting "Report <name>.html.". The goal is an insightful dashboard, not getting past this hook: name a report you attached that already shows the choice; build a decision report (SKILL.md, "Decisions") only when none does. Leave the message itself to what was done and found.
