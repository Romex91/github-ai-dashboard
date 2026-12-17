Whether the last message needs anything from the user. Name what, in a few words.

# A choice, a confirmation, an answer or an action the user must give is asked with `report ask`
BAD:
  the last message: "I can also add a test for the empty case if you like."
  Refusal: "I can also add a test… if you like": ask with `report ask`. Otherwise user will not see your question.
BAD:
  the last message: "Open the settings page and tell me if the button still jumps."
  Refusal: "open the settings page and tell me": Use `report ask` if you want user to notice your suggestion.
BAD:
  the last message: "The red badge is loud. If you prefer, grey works too."
  Refusal: "if you prefer, grey works too": ask with `report ask`: red or grey
GOOD:
  the last message: "The badge is grey now and the tests pass."
  the agent stops: the user has nothing to do

# A decision a running `report ask` is asking is asked
GOOD:
  the last message: "I've asked you on the dashboard which way the answer check should name each fix."
  the user picks on the dashboard, where the `report ask` waits
