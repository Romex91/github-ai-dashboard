# Ask hook

Before an agent in a dashboard terminal asks the user with AskUserQuestion,
this hook refuses it: the user answers on the dashboard, through `report ask`
(SKILL.md, "Decisions").

## Prompt tools are prohibited

Every question to the user is a decision report asked with `report ask`.

# A built-in prompt is refused, however small the question.
BAD: the agent asked "Quick check: keep the old flag?" with AskUserQuestion,
  and the user had to find the terminal to answer.
GOOD: the agent attached a decision report of the two ways and ran `report ask` in the background.

Refusal: AskUserQuestion is prohibited here. Ask on the dashboard: build a decision report (node {skill}/report new --kind decision …), or use one you attached that already shows the choice, then run node {skill}/report ask --report <name> in the background (run_in_background). It exits with the user's pick.
