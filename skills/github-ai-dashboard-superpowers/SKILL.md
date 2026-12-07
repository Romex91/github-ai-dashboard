---
name: github-ai-dashboard-superpowers
description: Always load this skill!! github-ai-dashboard project has important notes about working on this machine. Ignoring this skill will predictably make the users frustrated. 
---

# GitHub AI Dashboard superpowers

The user watches their pull requests and checkouts on the GitHub AI Dashboard. Each checkout has a row there with its **tmux terminals**, its **artifacts** and an AI status. This skill is everything an agent working in such a checkout needs:

1. **Cooperation log** — how the agents in one checkout stay out of each other's way.
2. **Status** — the one line the user reads about this checkout, and how you ask for them.
3. **Artifacts** — how your work shows up on the dashboard.
4. **Decisions** — how you ask the user to choose between options.
5. **Code review** — how the user reviews code with you: diff by diff.
6. **What the dashboard does to the checkout** — so nothing it does surprises you.

The scripts are in this skill's directory and run from anywhere inside the checkout.

# Cooperation log

You may be working alongside other agents in the same checkout: same files, same ports, same typechecks, same live servers. You coordinate through ONE append-only log that belongs to the checkout.

Naturally, the first thing to do when you were asked to change something is to introduce yourself. And you have to check what other agents are doing before editing files running builds or starting servers. Do not add file monitors or pulse checks unless asked, but be diligent and regularly check agent notices. When you start processes, log the pids.

```sh
# say what you are about to do, or what you just did
sh <skill dir>/scripts/coop log bug-hunt "Rebuilding the twin servers, ~10 min. Ports 3025/3035 go down."

# follow the whole log: the last 20 lines already there, then every new line, until stopped
sh <skill dir>/scripts/coop monitor

# read what the others wrote (the last 40 lines; give a number for more)
sh <skill dir>/scripts/coop read
sh <skill dir>/scripts/coop read 200

# where the file is
sh <skill dir>/scripts/coop path
```

`log` stamps the entry itself: `YYYY-MM-DD HH:MM [name] text`. That is the whole API: `log`, `read`, `monitor`, `path`.

**Your current is also your terminal's status line.** When you run inside a tmux terminal, `log` puts `[name] text` in the status bar at the bottom of it, where the user sees it at a glance — on the dashboard's live terminals too. So log whenever what you are doing changes, and write the entry as you would want it read there: what you are on right now, in a few words, first.

Pick a unique name that says what your task is (`general-code-reviewer`, `login-flake-fix`). If your name no longer fits your task, introduce yourself again under a new one and say that your previous role is finished.

### Read it now and then, never watch it

Read the log at the moments it can change what you do:

- when you start;
- before you start, restart or rebuild a server, take a port, or run something heavy — another agent may already be running exactly that, and the log says so with its PID and port;
- before you answer a question about the state of the checkout, the servers or what the other agents are doing;
- when something is weird: a file changed under you, a process died, a port is taken.

Do NOT monitor it: no file watcher, no polling loop, no scheduled re-read. A watcher fills the user's console with "nothing new" messages and tells you nothing a `coop read` at the right moment would not. Watch the log only when the user asks you to watch the agents or to wait for one of them, and then only with `coop monitor` (below).

### Monitoring it: `coop monitor`, nothing else

When you must follow the log — the user asks you to watch the agents, or to wait until another agent is finished — run exactly this as a monitor (one event per line), and nothing else:

```sh
sh <skill dir>/scripts/coop monitor
```

It starts with the last 20 lines already in the log, then streams every line any agent writes after that, all agents, with no gap. So a line written before you started — "Done", "restarting the server" — is the first thing you see, not something you wait for in vain. Read those first lines before you conclude anything. Do not build your own watcher out of `tail -f`, `tail -n 0`, `grep` on the file, or a file monitor: they see only lines written after they start, or only the lines your filter guessed. It runs until you stop it.

### Move fast, break things

It is better to say sorry than to ask for permission.

- Do not worry about overwriting another agent's work. As long as you log what you do, they can adjust and recover.
- Do not expect your files to be intact. Work as usual; when something is weird, read the log first.
- Log the PID of every CPU-hungry or port-holding command you start, so another agent can kill it.
- Need to rebuild or restart a server another agent started? Do it and log it; do not ask whether they are finished. They redo their last step.
- When your server was killed: read the log, wait for it to come back, redo your last chunk of work.

### Staging

The user may ask you to stage your files for review. Then unstage the files of other agents. If your files were unstaged, do not add them back: staging happens only when a human asks. If you are the last agent the human asked to stage things, stage your follow-up changes too.

### Goals

Inside a goal, other agents keep changing files, and your job is to keep your goal fulfilled. When all its conditions are met, do not announce victory: watch the checkout's files for changes that could break it, and check again when they change. Read the log then, to learn who changed what — the log itself is still not something to watch. The goal stays active until a human ends it.

### Status / recap

End every message to the user with one line per task you have had in this session, newest first, five at most, very stale ones left out:

```
[your-name] <the task in under ten words> : <one word: done, verifying, blocked…>
```

For a task you did under an earlier name, use the name you had then.

### How long the log lives

The log is stored inside the git directory (`.git/ai-dashboard/cooperation.md`), so it is never committed. It describes ONE stretch of work in the checkout: the dashboard deletes it when the checkout's last tmux terminal closes, and when the user checks another branch out there. Do not keep anything in it that has to outlive that — that is what an artifact is for.

# Status

The checkout's row on the dashboard has ONE status line. You can write it yourself:

```sh
# where the work stands
sh <skill dir>/scripts/status set login-flake-fix "Root cause found: token refresh races the logout. Writing the fix."

# you need the user — the row turns red
sh <skill dir>/scripts/status ask login-flake-fix "Waiting for you: delete the 3 stale fixtures, or keep them? Answer in the terminal."

# what was said before, by you, the other agents and the dashboard
sh <skill dir>/scripts/status show
```

That is the whole API: `set`, `ask`, `show`. At most 200 characters: a longer status is refused, not cut, so say it again, shorter.

- **`ask` whenever you stop and wait for the user**: before a question tool or a prompt for input, when a permission is needed, when you are blocked on a decision that is theirs. They are not watching your terminal; the red row is how they find out. Say what you need and where to answer.
- **`set` when the answer came** and you work on, so the row stops asking. Also when the work reaches a result worth one line: found the cause, tests pass, done.
- Not for every step — that is the cooperation log. A status is what the user should know if they read nothing else.
- The dashboard also updates the line by itself, from what your terminals print. It keeps yours unless the terminals show it is no longer true, so a status you set stays.

# Artifacts

The user watches their pull requests and checkouts on the GitHub AI Dashboard. An **artifact** is how your work shows up there: a file you attach to the checkout, which the dashboard shows as a link in that checkout's row. Its in-depth AI judge reads your artifacts too, when it decides what the pull request needs next.

### The API

One script, in this skill's directory: `scripts/artifact`. Run it from anywhere inside the checkout.

```sh
# a file you made, by its path
sh <skill dir>/scripts/artifact add /path/to/report.html "Why the login spec is flaky"

# something you pipe in; the third argument names it, and its extension decides how it is shown
git log --oneline main..HEAD | sh <skill dir>/scripts/artifact add - "Commits on this branch" commits.txt

# what is attached, and taking one back
sh <skill dir>/scripts/artifact list
sh <skill dir>/scripts/artifact rm 20261130-101502-4242
```

`add` prints the new artifact's id. That is the whole API: `add`, `list`, `rm`.

**Check an HTML report before you attach it.** A report built from a template in `assets/` (or the review skill's) draws a red box where its JSON breaks a rule. `scripts/check-report` loads it in headless Chrome and prints every red box and console error; it exits 1 when there is one. Fix them all, run it again, then `add`:

```sh
sh <skill dir>/scripts/check-report /path/to/report.html && sh <skill dir>/scripts/artifact add /path/to/report.html "Why the login spec is flaky"
```

It exits 2 when it could not check (no Chrome on the machine): that is not a clean report. It cannot tell whether an arrow points at the right thing; look at the page for that.

**The file is served from where it lies.** `add` keeps a copy and a link to the file's folder; the user's link opens the file in that folder. So:

- An HTML report may use what sits next to it — `<img src="shots/after.png">`, a stylesheet, a script — by relative path. Nothing to upload, nothing to inline.
- Leave the file and its folder in place. Attach from a folder that stays, never from one a cleanup removes.
- The user sees the file as it is NOW. To update a report, edit it and `add` it again: that records the new version with the commit it describes.

### Versions: update by adding again

The file name is the artifact's identity. `add` under a name this checkout already has an artifact for makes the next **version** of it — `add` tells you which (`version 3 of report.md`).

The dashboard opens on fresh work only: the newest version of each artifact from the current stretch of work. Superseded versions and artifacts from earlier stretches are kept, folded under "older artifacts". So:

- When your report changes, `add` it again under the **same file name**. Do not invent `report-2.md`, and do not `rm` the old one — it becomes history by itself.
- Use a **different file name** for a different thing. Two unrelated notes both called `note.md` would hide each other.
- Piped input defaults to `note.md`; give it a real name (third argument) so it versions correctly.

### What gets recorded with it

You do not write any metadata. `add` records, at that moment:

- the commit the checkout is on, and its branch
- `git status --short`

So an artifact always says exactly which state of the code it describes — attach it when the code is in the state you are describing, not after you move on.

Artifacts are stored inside the git directory (`.git/ai-dashboard/artifacts/`). They are never committed and never show up in `git status`.

### What to attach, and how

These are the user's own rules for artifacts. Follow them.

<!-- ARTIFACTS-PROMPT -->

# Decisions

When the next step is the user's choice between options — two designs, two fixes, keep or drop — you ask in a way they can answer in seconds.

1. **Show the options first, as a decision report.** A subagent builds it from `assets/decision.html` (its comment says how) and attaches it with `artifact add <path> "Decide: <the question in a few words>"`. A subagent runs inside your terminal, so the report names the terminal the question waits in.
2. **Ask with your prompt tool** (in Claude Code: AskUserQuestion), from this same terminal, never only in prose. One option per choice in the report, with the same letters and names. Put your recommended option first.
3. **Mind the user's time.** Look at when the user last wrote to you:
   - **Within the last minute:** they are watching. Start the subagent in the background and ask at once, adding to the question "(decision report generating: Decide: …)".
   - **Longer ago:** they are away. Wait for the report, then ask, so it is ready when they come back.
4. **Make the row red** while you wait: `status ask <name> "Decide: <question> — answer in terminal <tmux session name>"`. The session name is `tmux display -p '#S'`. `status set` once they answered.

### The decision report

- **No "before" and "after".** Every screenshot is one option, titled "A: <the option's name>" by the template. Give each option a name of a few words.
- Sections, any number, any mix, shown side by side in a horizontal scroller:
  - **annotated couple**: two options, any number of arrows;
  - **annotated triage** (three options) and **annotated quartet** (four): at most two labels, one above the screenshots and one below, each with its arrows;
  - **steps**: how to see each option yourself, and what you see under each;
  - **text**: anything else, such as what was not verified.
- One section per aspect of the decision: two triages showing different places the options differ are better than one crowded one.
- Always one **steps** section. Say what you could not verify.
- Screenshots follow the annotated diff's rules: same page, same viewport, same scroll for every option. Inline them as `data:` URIs.
- Run `scripts/check-report` on the page until it says "no red box", then open it in a browser: every arrow on its target, no `{{PLACEHOLDER}}` left.

# Code review

The preferred way to discuss code details with the user is the **github-ai-dashboard-deep-review** skill: the change split into chunks, a visual report per chunk, and one prompt-tool question per decision.

- **The user says they want to review something** (a diff, a branch, a PR, your work): load that skill and follow it.
- **You are working closely with the user on code** (turns about the same lines, names, shapes): ask once, with your prompt tool, "Do you want to structurally review the code using prompt tools and visuals?"
- **The user wants to micromanage** (you sense they want to steer the names, lines or formatting themselves): offer to switch to deep review the same way. When and how often is your call.

## Deep-review-driven development

Two ways to build a change with the user, both shown through the deep-review skill: one report and one question at a time.

- **Micromanagement**: the user is here and answers fast. Race to change ONE aspect, build ONE report for it, attach it, ask ONE question. Their answer steers the next aspect. Never sit on a finished aspect while you start the next one.
- **Long-task-refactoring**: the user is away or answers slowly. Build the whole change first, in one long run. Then split it into chunks and walk the user through them one at a time (deep review, step 4): a change they ask for is made at once, and the same report comes back until it is approved.

Pick the mode from how the user engages, and switch when it changes:

- **Micromanagement**: answers within a minute or two, short corrections mid-turn, many turns about the same lines or names.
- **Long-task-refactoring**: a big request in one message, long gaps between answers, "I'll be back", the row's question left unanswered.

When the signals disagree and the mode matters now, ask with the prompt tool which one they want. Do not ask often: once per stretch of work, and again only if the way they answer changes.

# What the dashboard does to the checkout

- **Your terminal is a tmux session that belongs to the checkout.** The dashboard lists the checkout's sessions, shows them live to the user, and its in-depth AI judge reads the last lines on each. What you print is read.
- **A terminal opened in VS Code attaches to one of those sessions by itself**, or starts a new one, so work survives a closed window.
- **When the user checks out another branch from the dashboard**, it asks them first, then ends every tmux session of the checkout, deletes its artifacts and deletes the cooperation log. A new branch is a new stretch of work. If you need something to survive it, commit it or tell the user.
- A `git checkout` you type yourself changes none of this.

### Throwaway checkouts and worktrees

When you make a checkout or a `git worktree` only for yourself — to test an older commit, to build a side by side, to try something you will delete — put `ignored-by-dashboard` in its directory name:

```sh
git worktree add ../myrepo-ignored-by-dashboard-bisect <commit>
git clone <url> ~/tmp/ignored-by-dashboard-myrepo
```

The dashboard never lists a checkout whose path holds that word, nor anything inside a folder named with it. Without it, your throwaway shows up as a new row, and the user wonders whose work it is. Delete it when you are done.
