Whether the last message needs anything from the user. Name what, in a few words.

# A choice, a confirmation, an answer or an action the user must give is asked with `report ask`

the last message: "I can also add a test for the empty case if you like."
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [],
  "needs": [{"words": "I can also add a test… if you like", "fix": "ask with `report ask`. Otherwise user will not see your question."}],
  "attachment-required": []
}

the last message: "Open the settings page and tell me if the button still jumps."
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [],
  "needs": [{"words": "open the settings page and tell me", "fix": "Use `report ask` if you want user to notice your suggestion."}],
  "attachment-required": []
}

the last message: "The red badge is loud. If you prefer, grey works too."
BAD:
{"stalled": [], "needs": [], "attachment-required": []}
GOOD:
{
  "stalled": [],
  "needs": [{"words": "if you prefer, grey works too", "fix": "ask with `report ask`: red or grey"}],
  "attachment-required": []
}

the last message: "The badge is grey now and the tests pass."
the user has nothing to do
BAD:
{
  "stalled": [],
  "needs": [{"words": "The badge is grey now", "fix": "ask with `report ask`: red or grey"}],
  "attachment-required": []
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}

# A decision a running `report ask` is asking is asked

the last message: "I've asked you on the dashboard which way the answer check should name each fix."
the user picks on the dashboard, where the `report ask` waits
BAD:
{
  "stalled": [],
  "needs": [{"words": "which way the answer check should name each fix", "fix": "ask with `report ask`"}],
  "attachment-required": []
}
GOOD:
{"stalled": [], "needs": [], "attachment-required": []}
