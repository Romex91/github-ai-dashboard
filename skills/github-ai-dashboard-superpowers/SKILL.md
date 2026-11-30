---
name: github-ai-dashboard-superpowers
description: How to work in a git checkout that the user watches on their GitHub AI Dashboard. Use it whenever you work in a git checkout — it covers (1) attaching artifacts — a report, an annotated before/after diff, a screenshot, a test log — when you finish a piece of work, stop because you are blocked, or the user says "attach", "artifact" or "put it on the dashboard"; (2) the cooperation log you share with the other agents in the same checkout — "another agent", "the other agent", "parallel agents", "cooperation notes", "sync up with the other agent"; (3) what the dashboard does to the checkout's tmux terminals, artifacts and log when the branch changes.
---

# GitHub AI Dashboard superpowers

The user watches their pull requests and checkouts on the GitHub AI Dashboard.
Each checkout has a row there with its **tmux terminals**, its **artifacts** and
an AI status. This skill is everything an agent working in such a checkout needs:

1. **Cooperation log** — how the agents in one checkout stay out of each other's way.
2. **Artifacts** — how your work shows up on the dashboard.
3. **What the dashboard does to the checkout** — so nothing it does surprises you.

Both scripts are in this skill's directory and run from anywhere inside the checkout.

# Cooperation log

You may be working alongside other agents in the same checkout: same files, same
ports, same typechecks, same live servers. You coordinate through ONE
append-only log that belongs to the checkout.

```sh
# say what you are about to do, or what you just did
sh <skill dir>/scripts/coop log bug-hunt "Rebuilding the twin servers, ~10 min. Ports 3025/3035 go down."

# read what the others wrote (the last 40 lines; give a number for more)
sh <skill dir>/scripts/coop read
sh <skill dir>/scripts/coop read 200

# where the file is
sh <skill dir>/scripts/coop path
```

`log` stamps the entry itself: `YYYY-MM-DD HH:MM [name] text`. That is the whole
API: `log`, `read`, `path`.

**Your newest entry is also your terminal's status line.** When you run inside a
tmux terminal, `log` puts `[name] text` in the status bar at the bottom of it,
where the user sees it at a glance — on the dashboard's live terminals too. So
log whenever what you are doing changes, and write the entry as you would want
it read there: what you are on right now, in a few words, first.

Pick a unique name that says what your task is (`general-code-reviewer`,
`login-flake-fix`). If your name no longer fits your task, introduce yourself
again under a new one and say that your previous role is finished.

### Read it now and then, never watch it

Read the log at the moments it can change what you do:

- when you start;
- before you start, restart or rebuild a server, take a port, or run something heavy — another agent may already be running exactly that, and the log says so with its PID and port;
- before you answer a question about the state of the checkout, the servers or what the other agents are doing;
- when something is weird: a file changed under you, a process died, a port is taken.

Do NOT monitor it: no file watcher, no polling loop, no scheduled re-read. A
watcher fills the user's console with "nothing new" messages and tells you
nothing a `coop read` at the right moment would not. Watch the log, or the other
agents, only when the user asks you to monitor or watch them.

### Move fast, break things

It is better to say sorry than to ask for permission.

- Do not worry about overwriting another agent's work. As long as you log what you do, they can adjust and recover.
- Do not expect your files to be intact. Work as usual; when something is weird, read the log first.
- Log the PID of every CPU-hungry or port-holding command you start, so another agent can kill it.
- Need to rebuild or restart a server another agent started? Do it and log it; do not ask whether they are finished. They redo their last step.
- When your server was killed: read the log, wait for it to come back, redo your last chunk of work.

### Staging

The user may ask you to stage your files for review. Then unstage the files of
other agents. If your files were unstaged, do not add them back: staging happens
only when a human asks. If you are the last agent the human asked to stage
things, stage your follow-up changes too.

### Goals

Inside a goal, other agents keep changing files, and your job is to keep your
goal fulfilled. When all its conditions are met, do not announce victory: watch
the checkout's files for changes that could break it, and check again when they
change. Read the log then, to learn who changed what — the log itself is still
not something to watch. The goal stays active until a human ends it.

### Status / recap

End every message to the user with one line per task you have had in this
session, newest first, five at most, very stale ones left out:

```
[your-name] <the task in under ten words> : <one word: done, verifying, blocked…>
```

For a task you did under an earlier name, use the name you had then.

### How long the log lives

The log is stored inside the git directory (`.git/ai-dashboard/cooperation.md`),
so it is never committed. It describes ONE stretch of work in the checkout: the
dashboard deletes it when the checkout's last tmux terminal closes, and when the
user checks another branch out there. Do not keep anything in it that has to
outlive that — that is what an artifact is for.

# Artifacts

The user watches their pull requests and checkouts on the GitHub AI Dashboard. An
**artifact** is how your work shows up there: a file you attach to the checkout,
which the dashboard lists under that checkout's `artifacts` button. Its in-depth
AI judge reads your artifacts too, when it decides what the pull request needs next.

Attach at least one artifact before you end a task in a git checkout. Attach more
when there is more than one thing to look at.

### The API

One script, in this skill's directory: `scripts/artifact`. Run it from anywhere
inside the checkout.

```sh
# a file you made
sh <skill dir>/scripts/artifact add report.md "Why the login spec is flaky"

# something you pipe in; the third argument names it, and its extension decides how it is shown
git log --oneline main..HEAD | sh <skill dir>/scripts/artifact add - "Commits on this branch" commits.txt

# what is attached, and taking one back
sh <skill dir>/scripts/artifact list
sh <skill dir>/scripts/artifact rm 20261130-101502-4242
```

`add` prints the new artifact's id. That is the whole API: `add`, `list`, `rm`.

### Prefer an annotated diff

**When something changed, show the change.** The best artifact is an annotated
diff: before on the left, after on the right, arrows from the middle pointing at
what is different, a few words on each arrow. The user sees in seconds what a
page of prose would take minutes to say.

What goes on the two sides is not restricted. Whatever shows the change:

- UI screenshots, before and after
- console output of the same command — a failing test and the same test passing
- a code snippet, old and new
- a chart, a diagram, any SVG you draw
- numbers: timings, bundle sizes, code coverage per file

One report can have several sections, each its own before/after pair: the
screenshots, then the test run, then the code that made the difference.

How:

1. Copy `assets/annotated-diff.html` from this skill's directory. Its opening comment is the full manual: the pane types, the annotation JSON, the coordinates.
2. Fill every `{{PLACEHOLDER}}`. Copy the `<section class="diff">` block once per change; delete the sample sections you do not use. Keep the styles and the script.
3. `artifact add <your file>.html "<headline>"`.

Rules that make it worth looking at:

- **Always paired.** Same command, same page, same viewport, same scroll on both sides. An "after" without its "before" proves nothing — capture the "before" first, ahead of your change, or get it from the base commit.
- **One annotation per difference**, as many as there are. The label says what differs ("Total is off by one"), not what the thing is ("Total").
- **Colour is the verdict.** Red is wrong, green is right: red → green for a fix, green → red for a regression you found, green on both for something that rightly stayed the same.
- **Nothing loads from the network.** The dashboard shows the page in a locked frame: inline every image as base64, write styles and script in the file.
- Check it before attaching: open the file in a browser, see that every arrow lands on its target, and that no `{{PLACEHOLDER}}` is left.

Use plain markdown instead only when nothing changed — a plan, an investigation with no fix yet, a question for the user.

### Versions: update by adding again

The file name is the artifact's identity. `add` under a name this checkout
already has an artifact for makes the next **version** of it — `add` tells you
which (`version 3 of report.md`).

The dashboard opens on fresh work only: the newest version of each artifact from
the current stretch of work. Superseded versions and artifacts from earlier
stretches are kept, folded under "View older artifacts". So:

- When your report changes, `add` it again under the **same file name**. Do not invent `report-2.md`, and do not `rm` the old one — it becomes history by itself.
- Use a **different file name** for a different thing. Two unrelated notes both called `note.md` would hide each other.
- Piped input defaults to `note.md`; give it a real name (third argument) so it versions correctly.

### What gets recorded with it

You do not write any metadata. `add` records, at that moment:

- the commit the checkout is on, and its branch
- `git status --short`
- the full uncommitted diff (`git diff HEAD`)

So an artifact always says exactly which state of the code it describes — attach
it when the code is in the state you are describing, not after you move on.

Artifacts are stored inside the git directory (`.git/ai-dashboard/artifacts/`).
They are never committed and never show up in `git status`.

### What makes a good artifact

- **The title is the headline.** The user reads titles first: "Fixed: token refresh raced the logout" beats "Summary".
- **Markdown or plain text for anything written** (`.md`, `.txt`, `.log`, `.json`, `.diff`): shown inline, and readable by the AI judge.
- **Images** (`.png`, `.jpg`, `.gif`, `.webp`, `.svg`) are shown as pictures: a screenshot of the UI you changed is worth attaching.
- **HTML** (`.html`) is shown as a page in a locked frame: its own inline script and styles run, nothing is fetched. This is what an annotated diff is.
- One artifact per thing. A final report and a screenshot are two artifacts.
- Say what is NOT done and what you could not verify. The judge plans the next step from it.
- `rm` is for a mistake — an artifact that should never have been attached. Something merely out of date is updated by adding its next version.

# What the dashboard does to the checkout

- **Your terminal is a tmux session that belongs to the checkout.** The dashboard lists the checkout's sessions, shows them live to the user, and its in-depth AI judge reads the last lines on each. What you print is read.
- **A terminal opened in VS Code attaches to one of those sessions by itself**, or starts a new one, so work survives a closed window.
- **When the user checks out another branch from the dashboard**, it asks them first, then ends every tmux session of the checkout, deletes its artifacts and deletes the cooperation log. A new branch is a new stretch of work. If you need something to survive it, commit it or tell the user.
- A `git checkout` you type yourself changes none of this.
