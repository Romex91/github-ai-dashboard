# What an agent gets when the user answers its decision

Written by `bin/decision-answers.test.mjs` from the real commands. No model is asked. Paths and ids are shortened.

## The user picks, and two decisions are queued

**Typed into the agent's terminal**

```text
My answer on "Decide: Colors": B: Colors B
```

**Its hook adds**

```text
If you don't answer immediately without thinking, the user will have to wait! To think, read or work first, release them with `let-user-know-it-needs-time`. Run one of these with `node <skill>/scripts/report`:
- `answer-question "<your answer>"`: "Decide: Colors" opens again, with your answer in its chat. Preferred: `from my current understanding <immediate answer>, want me to double-check?`
- `show-next-decision`: "Decide: Layout" opens.
- `discard-queue`: the queued decisions are outdated. Rebuild them and ask them again.
- `let-user-know-it-needs-time "<what you do>"`: "Decide: Colors" closes, and its chat says "On it: <what you do>". Do the work, then run `ask --report colors` for a new version, `show-next-decision "<what you did>"` or `answer-question "<what you did>"`: its chat says "Done: <what you did>".
```

**The agent runs `report show-next-decision`**

```text
"Decide: Layout" is shown to the user.
```

## The user picks with a note

**Typed into the agent's terminal**

```text
My answer on "Decide: Colors": B: Colors B — Does it work in dark mode?
```

**Its hook adds**

```text
If you don't answer immediately without thinking, the user will have to wait! To think, read or work first, release them with `let-user-know-it-needs-time`. Run one of these with `node <skill>/scripts/report`:
- `answer-question "<your answer>"`: "Decide: Colors" opens again, with your answer in its chat. Preferred: `from my current understanding <immediate answer>, want me to double-check?`
- `show-next-decision "<your answer>"`: the user reads your answer there, and opens "Decide: Layout" from it.
- `discard-queue "<your answer>"`: the queued decisions are outdated. Rebuild them and ask them again.
- `let-user-know-it-needs-time "<what you do>"`: "Decide: Colors" takes no pick, and its chat says "On it: <what you do>". Do the work, then run `ask --report colors --answer "<your answer>"` for a new version, `show-next-decision "<what you did>"` or `answer-question "<what you did>"`: its chat says "Done: <what you did>".
```

**The agent runs `report answer-question "from my current understanding both colors have a dark variant, want me to double-check?"`**

```text
asked <id>: Decide: Colors, with your answer
The user reads and types there now: do not ask it again. More to say, or your answer was wrong? Run answer-question again: each text is one more message in its chat.
The answer reaches you by itself: go on with other work, or end your turn.
```

## The user types instead of picking, and the agent needs time

**Typed into the agent's terminal**

```text
My answer on "Decide: Colors": Show me a third option
```

**Its hook adds**

```text
If you don't answer immediately without thinking, the user will have to wait! To think, read or work first, release them with `let-user-know-it-needs-time`. Run one of these with `node <skill>/scripts/report`:
- `answer-question "<your answer>"`: "Decide: Colors" opens again, with your answer in its chat. Preferred: `from my current understanding <immediate answer>, want me to double-check?`
- `show-next-decision "<your answer>"`: the user reads your answer there, and opens "Decide: Layout" from it.
- `discard-queue "<your answer>"`: the queued decisions are outdated. Rebuild them and ask them again.
- `let-user-know-it-needs-time "<what you do>"`: "Decide: Colors" takes no pick, and its chat says "On it: <what you do>". Do the work, then run `ask --report colors --answer "<your answer>"` for a new version, `show-next-decision "<what you did>"` or `answer-question "<what you did>"`: its chat says "Done: <what you did>".
```

**The agent runs `report let-user-know-it-needs-time "Taking screenshots of a third option, two minutes"`**

```text
"Decide: Colors" takes no pick now, and the user reads that you are on it. Do the work, then run one of these: the user reads "Done: <what you did>" there.
- `ask --report colors --answer "<your answer>"`: its new version opens.
- `show-next-decision "<what you did>"`: nothing is left to decide there.
- `answer-question "<what you did>"`: the same decision opens again.
```

**The agent runs `report ask --report colors`**

```text
report: refused, nothing changed: the user wrote on "Decide: Colors": "Show me a third option". Answer that with the new version: report ask --report colors --answer "<your answer>"
```

**The agent runs `report ask --report colors --answer "Option C is the third one."`**

```text
asked <id>: Decide: Colors
The answer reaches you by itself: go on with other work, or end your turn.
```

## The user adds a message before the agent answered the first

**Typed into the agent's terminal**

```text
My answer on "Decide: Colors": Show me a third option
```

**Its hook adds**

```text
If you don't answer immediately without thinking, the user will have to wait! To think, read or work first, release them with `let-user-know-it-needs-time`. Run one of these with `node <skill>/scripts/report`:
- `answer-question "<your answer>"`: "Decide: Colors" opens again, with your answer in its chat. Preferred: `from my current understanding <immediate answer>, want me to double-check?`
- `show-next-decision "<your answer>"`: the user reads your answer there: you have nothing more to ask.
- `let-user-know-it-needs-time "<what you do>"`: "Decide: Colors" takes no pick, and its chat says "On it: <what you do>". Do the work, then run `ask --report colors --answer "<your answer>"` for a new version, `show-next-decision "<what you did>"` or `answer-question "<what you did>"`: its chat says "Done: <what you did>".
```

**Typed into the agent's terminal**

```text
My reply on "Decide: Colors": And make it green
```

**Its hook adds**

```text
The user added this to "Decide: Colors". Answer it together with what they wrote before, in the one answer your command carries.

If you don't answer immediately without thinking, the user will have to wait! To think, read or work first, release them with `let-user-know-it-needs-time`. Run one of these with `node <skill>/scripts/report`:
- `answer-question "<your answer>"`: "Decide: Colors" opens again, with your answer in its chat. Preferred: `from my current understanding <immediate answer>, want me to double-check?`
- `show-next-decision "<your answer>"`: the user reads your answer there: you have nothing more to ask.
- `let-user-know-it-needs-time "<what you do>"`: "Decide: Colors" takes no pick, and its chat says "On it: <what you do>". Do the work, then run `ask --report colors --answer "<your answer>"` for a new version, `show-next-decision "<what you did>"` or `answer-question "<what you did>"`: its chat says "Done: <what you did>".
```

**The agent runs `report answer-question "Option C is green. Want me to add it?"`**

```text
asked <id>: Decide: Colors, with your answer
The user reads and types there now: do not ask it again. More to say, or your answer was wrong? Run answer-question again: each text is one more message in its chat.
The answer reaches you by itself: go on with other work, or end your turn.
```

## The user types what to do, and there is nothing more to decide

**Typed into the agent's terminal**

```text
My answer on "Decide: Colors": Repeat every question
```

**Its hook adds**

```text
If you don't answer immediately without thinking, the user will have to wait! To think, read or work first, release them with `let-user-know-it-needs-time`. Run one of these with `node <skill>/scripts/report`:
- `answer-question "<your answer>"`: "Decide: Colors" opens again, with your answer in its chat. Preferred: `from my current understanding <immediate answer>, want me to double-check?`
- `show-next-decision "<your answer>"`: the user reads your answer there: you have nothing more to ask.
- `let-user-know-it-needs-time "<what you do>"`: "Decide: Colors" takes no pick, and its chat says "On it: <what you do>". Do the work, then run `ask --report colors --answer "<your answer>"` for a new version, `show-next-decision "<what you did>"` or `answer-question "<what you did>"`: its chat says "Done: <what you did>".
```

**The agent runs `report show-next-decision`**

```text
report: refused, nothing changed: report show-next-decision takes one text in quotes: your answer to what the user typed
```

**The agent runs `report show-next-decision "Agreed, I do that now."`**

```text
"Decide: Colors" is closed.
```

## The answer makes the queued decisions outdated

**Typed into the agent's terminal**

```text
My answer on "Decide: Colors": A: Colors A
```

**Its hook adds**

```text
If you don't answer immediately without thinking, the user will have to wait! To think, read or work first, release them with `let-user-know-it-needs-time`. Run one of these with `node <skill>/scripts/report`:
- `answer-question "<your answer>"`: "Decide: Colors" opens again, with your answer in its chat. Preferred: `from my current understanding <immediate answer>, want me to double-check?`
- `show-next-decision`: "Decide: Layout" opens.
- `discard-queue`: the queued decisions are outdated. Rebuild them and ask them again.
- `let-user-know-it-needs-time "<what you do>"`: "Decide: Colors" closes, and its chat says "On it: <what you do>". Do the work, then run `ask --report colors` for a new version, `show-next-decision "<what you did>"` or `answer-question "<what you did>"`: its chat says "Done: <what you did>".
```

**The agent runs `report discard-queue`**

```text
"Decide: Layout", "Decide: Fonts" were discarded, queue them again using `report ask --report layout`, `report ask --report fonts` if you want them to reach the user.
```

## Nothing is queued

**Typed into the agent's terminal**

```text
My answer on "Decide: Colors": A: Colors A
```

**Its hook adds**

```text
If you don't answer immediately without thinking, the user will have to wait! To think, read or work first, release them with `let-user-know-it-needs-time`. Run one of these with `node <skill>/scripts/report`:
- `answer-question "<your answer>"`: "Decide: Colors" opens again, with your answer in its chat. Preferred: `from my current understanding <immediate answer>, want me to double-check?`
- `show-next-decision`: "Decide: Colors" closes: you have nothing more to ask there.
- `let-user-know-it-needs-time "<what you do>"`: "Decide: Colors" closes, and its chat says "On it: <what you do>". Do the work, then run `ask --report colors` for a new version, `show-next-decision "<what you did>"` or `answer-question "<what you did>"`: its chat says "Done: <what you did>".
```

**The agent runs `report show-next-decision`**

```text
"Decide: Colors" is closed.
```

## The agent says nothing for 10 seconds after a pick without words

**Typed into the agent's terminal**

```text
My answer on "Decide: Colors": A: Colors A
```

**Its hook adds**

```text
"Decide: Colors" is closed: do what the user picked, and never ask it again or add to it. A new change is a new decision, without what they turned down.

"Decide: Layout", "Decide: Fonts" were discarded, queue them again using `report ask --report layout`, `report ask --report fonts` if you want them to reach the user.

You made the user wait for 10 seconds. Please, respond faster the next time.
```

**The agent runs `report show-next-decision`**

```text
No answered decision waits for you.
```
