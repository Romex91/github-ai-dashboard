# Ask hook

Before an agent in a dashboard terminal asks the user with AskUserQuestion,
the question is checked against these rules (SKILL.md, "Decisions"). The
first one it breaks refuses it, and the agent gets that rule's refusal.

## One question per call

The user answers one thing at a time.

Refusal: One question per call. Ask the first question now, alone; ask the next one in its own AskUserQuestion call, after the user answered and after its own report is attached.

## The question names its report

Every question names the attached report that shows its choice: it starts with "Report <name>.html.".

Refusal: Every question to the user names the attached report that shows its choice: start it with "Report <name>.html.". The goal is an insightful dashboard, not getting past this hook: name a report you attached that already shows the choice; build a decision report only when none does.

## The report is attached

The report the question names is attached in this checkout.

Refusal: {file} is not attached in this checkout. Run node {skill}/report attach --report {name} --artifact-title "Decide: <the question in a few words>", look at the page it prints, then ask again.

## One question at a time

After the user answered a question, the next one comes with a report attached since: an answer that changes anything is a new round (rule 5), and the agent never keeps two decisions open at once. An answer of the user's own question since also lets the same question be asked again. So do the user's own words since the previous question, when they ask for that question again as it is: they turned it down by mistake, or said "redo", "ask again".

# The user's words since the previous question count.
BAD: the user rejected the question and typed "sorry, redo"; the hook refused it, and the agent attached the same report unchanged to get past
GOOD: the same question goes through, asked again as it was

Refusal: {file} was last attached before your previous question, and no question of the user's was answered since. What the user said since: {said}. An answer that changes anything is a new round (SKILL.md, "Decisions", rule 5). Do this now: put their change into the options (node {skill}/report option / set / remove …), run node {skill}/report attach --report {name} --artifact-title "…" again, then ask again with the changed option first. If their answer was a question instead, answer it first: sh {skill}/question answer "<their question>" - <<'EOF' … EOF, then ask this same question again.
