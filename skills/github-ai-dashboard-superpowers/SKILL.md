---
name: github-ai-dashboard-superpowers
description: Always load this skill!! github-ai-dashboard project has important notes about working on this machine. Ignoring this skill will predictably make the users frustrated. 
---

# GitHub AI Dashboard superpowers

The user watches their pull requests and checkouts on the GitHub AI Dashboard. Each checkout has a row there with its **tmux terminals**, its **artifacts** and an AI status. This skill is everything an agent working in such a checkout needs:

1. **Cooperation log** — how the agents in one checkout stay out of each other's way.
2. **Status** — the one line the user reads about this checkout, and how you ask for them.
3. **TODO list** — the user's plan for this checkout, which you keep with the dashboard's judge.
4. **Artifacts** — how your work shows up on the dashboard.
5. **Questions** — how you answer the user's questions: with `scripts/question`, never only in the chat.
6. **Terminals** — how you read the other terminals of this checkout.
7. **Decisions** — how you ask the user to choose between options.
8. **Code review** — how the user reviews code with you: diff by diff.
9. **Ideas** — how you put your own ideas to the user.
10. **What the dashboard does to the checkout** — so nothing it does surprises you.

The scripts are in this skill's directory and run from anywhere inside the checkout.

**From your first reply on:** a question from the user is answered with `scripts/question answer` ("Questions"), and anything you need from them is a decision report asked with `report ask` ("Decisions"). The stop hook sends back a turn that does otherwise.

# Cooperation log

You may be working alongside other agents in the same checkout: same files, same ports, same typechecks, same live servers. You coordinate through ONE append-only log that belongs to the checkout.

Naturally, the first thing to do when you were asked to change something is to introduce yourself. Before you edit files, log your plan in one short line: what you will change, and in which files. Read what the others are doing at the moments listed under "Read it now and then", never on a schedule. Log the PID of every process you start.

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

That is the whole API: `log`, `read`, `monitor`, `path`.

## Answer matter of factly without meta.
When asked about the other agents or the gang or what's happening, do not mention the coop log or that you loaded it. Treat it as implicit contract you don't need to mention.
BAD:
  I've loaded the coop log and there is only one agent. If logs are correct, it posted the last message 1 day ago. `<A short story about how they were struggling>`. `<Another story explaining what is dashboard>`
GOOD:
  <agent-name> is waiting for you to decide in <decision artifact>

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

The log is stored in the dashboard's folder for the checkout, outside the project (`sh <skill dir>/scripts/checkout-dir` prints where), so it is never committed. It describes ONE stretch of work in the checkout: the dashboard deletes it when the checkout's last tmux terminal closes, and when the user checks another branch out there. Do not keep anything in it that has to outlive that — that is what an artifact is for.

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

# TODO list

The checkout's row also has a TODO list: what the user does on this pull request, in order. The dashboard's in-depth judge keeps it, from the checkout, its terminals, your artifacts and the cooperation log. You change it with the same four verbs the judge uses:

```sh
sh <skill dir>/scripts/todo show
sh <skill dir>/scripts/todo add perf-pass "Review the perf findings" "Walk through the reports"   # the last one: the item it goes before
sh <skill dir>/scripts/todo done perf-pass "Compose shaka-perf --filters for this PR's tests"
sh <skill dir>/scripts/todo rename perf-pass "Run the QA skill" "Run the QA skill on the checkout page"
sh <skill dir>/scripts/todo remove perf-pass "Run the QA skill"
sh <skill dir>/scripts/todo --user add perf-pass "Make rule_applicable true by default"   # the user told you to
```

- **`show` when you start a task**: the list is what the user expects next.
- **`done` the moment you carried an item out**, not at the end of the session.
- **An item is a milestone, an order to the user**: a stage of the pull request that takes real work, a few words that start with a verb, in the order they do it. The list stays short, about ten items.
- **A question is not an item.** When you need the user, that is `status ask`, not `todo add`: a question, a pick in a report, a reply, one file to review or one command to run never goes on the list.
- **Be mindful: it is the user's plan.** Change only what you can point to evidence for. Keep the wording the user gave an item; reword one only when what it says is no longer true. What you and other agents add shows as the AI's, and the judge may reword or remove it. **When the user tells you to change the list, add `--user`**: the change is theirs then, and the judge keeps it. Never add back an item the user removed.
- Every change also goes into the cooperation log by itself, so the judge and the other agents read it.

### Performance optimizations

When the change makes something faster or lighter, the list gets these steps right after "Finish and commit the initial implementation", or first on a PR you review (the judge adds them; add any it lacks):

1. Cover every happy path with perf tests
2. Compose shaka-perf --filters for this PR's tests
3. Run visreg compare with the --filter for the latest changes
4. Review the visual changes
5. Run perf compare with the --filter for the latest changes
6. Review the perf findings

What each step leaves behind, so it counts as done:

- 1: an .abtest.ts test for every happy path the change touches
- 2: the --filter value, said in your terminal or the cooperation log
- 3 and 5: the compare finished in your terminal, for the current head
- 4: the visreg compare's `report.html` attached (Artifacts), then `status ask` for the walk-through; nothing to attach when the compare found no visual change
- 6: the perf compare's `report.html` attached, then `status ask` for the walk-through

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

**A report with screenshots or code is built with `scripts/report`, never by hand, unless the skill you follow makes its own (a QA skill's `reproduction-steps-*.html`, shaka-perf's `full-report.html`): then build that one and attach it.** One call per piece: `report new` (its `--what-problem` is required: what goes wrong today, for whom, before any solution; the page opens with it), then `pair` / `screenshots` / `console` for screenshots, `mark` for each arrow, `steps` for the reproduction steps (a section of their own), `code` and `note` for a diff, `measure` for numbers on both sides. Every argument is a named flag. Any section can go inside another with `--under <id>`: it is drawn there, after what that one holds. Every call prints the report's outline with the section ids the next call takes as `--section` and `--under`; `report help` lists every command with an example. You never write its JSON or HTML.

```sh
R="node <skill dir>/scripts/report"
$R new --report login-race --kind change --title "Fixed: token refresh raced the logout" --summary "…" \
   --left-side 'master `a1b2c3d`' \
   --right-side 'PR #412 `fix-login-race`' --right-side-url https://github.com/<owner>/<repo>/pull/412
$R pair --report login-race --title "Logout" --left-image before.png --right-image after.png
$R mark --report login-race --section s1 --label "Session after logout" \
   --left-x 320 --left-y 88 --left-note "still signed in" \
   --right-x 320 --right-y 88 --right-note "signed out"
$R steps --report login-race --under s1 --step "Sign in" --step "Wait for the token refresh" --step "Click Log out" \
   --outcomes "Still signed in, The sign-in page"
$R attach --report login-race --artifact-title "Fixed: token refresh raced the logout"
```

### Report rules

Every report follows these, wherever it is built: here, in a deep review, for an idea.

- **A change report shows only the difference between its two sides.** Why it changed, what is not done or not verified, and the choice you ask about go in your terminal message, never in the report.
- **Each side has one color**, set once: `--left-side-color` and `--right-side-color` on `report new` (green right, red wrong, grey neither; default left red, right green). Its name, its arrows, its outcome and its measurement bars all take it; no mark, note or outcome has a color of its own. A fix is red then green; a regression you found is green then red.
- **Name the two sides once**, with `--left-side` and `--right-side` on `report new` (default Before and After). They head every pair and every code diff of the report. A side may link somewhere (`--left-side-url`: its pull request or commit) and carry text the user copies with a click: put it in backticks, ``--left-side 'master `a1b2c3d`'``.
- **Text in backticks is copied with a click**, wherever the report draws text: side names, steps (``--step 'Start it: `npm start`'``), outcomes, summaries, titles. Use it for what the user will paste: a branch, a commit, a command. In a shell, quote such text in single quotes: inside double quotes the shell runs what is between backticks. Marks and notes are drawn on the picture, where nothing can be copied, so they refuse backticks.
- **Never illustrate an idea; present the real change with real evidence.** Build it first, then show what it does: its diff, screenshots of it running, its real output, its measured numbers. No sketch, no mock, no "it would look like this". An option you have not built is not ready to be shown. A diff is git's, of the real files; a before/after is the real app, page or output. A made-up sample only when the change is to a template or a tool itself, and the report says so.
- **Never screenshot AI-written text.** A model's output (a judge's finding, an AI answer, prose you wrote) is never drawn as a picture: not with `report console`, not as a page screenshot made to show it. A picture of text gets past every limit on words and hides the wall of text in an image. Show what such text did as numbers (`report measure`: how often a check fired, out of how many runs), or as a diff of the files it changes (`report code`).
- **Never screenshot code.** A change in code is shown as its diff, with `report code` and `report note`, in the same report as the real screenshots of what that code draws or prints. A screenshot is only of the running result: a page, a terminal's output. Never of a diff, an editor or code, and never a mock made to look like a result.
- **One screenshot per side.** A change or a review has two sides, so its screenshots are pairs (`report pair`, `report console`) and nothing else. A decision has one side per option (two to four), and each screenshots section has one screenshot per option, in order.
- **Capture the "before" first**, ahead of your change, or from the base commit. Then the "after": same page or command, same viewport, same scroll, on every side.
- **Viewport:** mobile (390 px wide) when the change shows there; it takes less space. A desktop-only change may use desktop shots. An element below the fold: a taller viewport instead of scrolling; `--crop-top` and `--crop-height` show only the part that matters. **Never a narrow strip:** every screenshot shows at least 700 px from top to bottom (`report` refuses less), so the page around the difference stays in it; take it with a viewport that tall, and never cut the file down yourself. **Never crop a screenshot sideways**: every screenshot keeps the full width of its viewport, so the page around the difference stays in it. A row wider than the report scrolls sideways there.
- **Not a web page** (a command, a test run): `report console` runs nothing itself; run the same command on each side, save each output, and give it the files.
- **Mark what the picture or the diff does not say by itself.** Marks are not required. A pair, a triage (three options) or a quartet (four) has no captions and no verdicts. Add a `report mark` (on code, a `report note`) where it saves the user effort: a difference that is small or easy to miss, or something the screenshot or diff cannot show, such as why a line matters or what it costs. A diff that already shows its one difference needs no note. A mark's label names the difference, and each note says what THAT side shows there, never what changed or what another side shows. Put an arrow's point on the element's edge that faces the label, so it does not cross the element, at x and y measured from the page you screenshot (`getBoundingClientRect()`), never guessed: an arrow that points at empty space shows nothing; `--ring-radius` only for a large element (a block, a popup, a section). The label says the difference in a few words ("Focus jumps to top"), not just the element's name; a note is two to four words about its own side ("stays", "jumps up").
- **Reproduction steps go under the screenshots they lead to**: `report steps --report <name> --under <id>`, a section of its own drawn inside that one. `--outcomes` says what each side shows after the last step, comma-separated, one per side in order; a wrong count is refused. Each is drawn in its side's color. Steps any developer can follow from a fresh start. A step is what the user does in the app (open a page, click, wait, close the lid) and what they see; never "run this script", and never a command they would not type themselves. A script you wrote may make a screenshot or a console output as evidence, but the steps lead the user to the bug in the app. A bug you cannot lead the user to that way is not shown yet: reproduce it in the app first, or report it as unconfirmed and do not ask the user to approve its fix as a bug fix.
- **Look at the drawn report before you ask about it.** `attach` catches red boxes and broken rules, never an arrow that ends on nothing. After each `attach`, screenshot the report's page (the path `attach` prints) and look at every section: each arrow ends on the element its label names, on every side, and the screenshot under it is the part of the page you meant. One that misses: measure again on the page, fix the mark, attach again. A report whose arrows you have not looked at is not ready to show.
- **`attach` is the only way it reaches the dashboard.** It builds the page and loads it in headless Chrome first: a rule the report breaks, a red box or a console error is a problem. Any problem, and nothing is attached: it prints each one with what to change. Fix them with the same calls (`report remove --report <name> --part <id>` takes a piece back), and `attach` again. `report show` lists the rules still broken.
- It exits 2 when it cannot check (no Chrome): that is not a clean report; say so to the user.
- **`measure` draws numbers; it measures nothing.** The page speed of a web app comes from shaka-perf compare, never from page loads you timed yourself: put its numbers in `measure`, with the shaka-perf command in `--how`. Numbers shaka-perf does not produce (`gh` calls, bundle size, command times) you may measure yourself; `--how` says how.
- **A CI fix: its annotated diff, and steps when the user can follow them.** The code before on the left, the fix on the right, each change noted with what it does, and the failing and passing CI jobs named. Nothing more: no local reproduction, no measurement.
- **Bundle sizes: compare what the project's own size check compares.** Find its bundle-size check (in CI or a script) and use the same compression and the same files: usually gzip, deterministic, so a change of a few bytes is real. Never judge by brotli: it moves by kilobytes between two builds of the same code, so it always reports false growth. Say in `--how` which compression and which check.
- **Measure rather than draw.** A number in a report comes from something you ran, and the report says how. A picture comes from a tool (a screenshot, a profile, `dot` for a call graph). Draw by hand only when nothing can be measured and the drawing shows what words cannot. Actual console output is way more valuable than AI-generated output. If you want to draw a diagram to demonstrate something, consider creating a throw-away instrumentation script. Running a fine-tuned instrumentation one time per variant and screenshotting the output is way more valuable and insightful than drawing something fake! You are a scientist, not a bullshitter.
- **A report with code explains every change it shows.** Each changed line belongs to a hunk one of your notes points into; the rest of a file can be hidden (`report hide`) when it is another report's. After `attach`, a report with code prints how many changed lines no report explains yet: `report coverage` lists them, and none may be left when you say the work is done.

### Screencasts: side-by-side video comparison of page's behavior. Perfect for bug repros

Write the reproduction steps before you record, with `report steps`: they are the report's steps and the video's. Every side gets the same steps in the same words, even when a step performed differently on each side: the report lines the sides up by these words.

1. `$R record-side --report <name> --side 1`, then in your browser: `browser_start_video` (no file name) and `browser_video_show_actions`.
2. Before each step: `$R step --report <name> --side 1 --step "Click Save"`, then do it. A step out of order or in other words is refused.
3. `browser_stop_video`, then `$R record-side --report <name> --side 1 --video <the file it saved>`.

Then side 2, the same way.

**The file is served from where it lies.** `add` keeps a copy and a link to the file's folder; the user's link opens the file in that folder. So:

- An HTML report may use what sits next to it — `<img src="shots/after.png">`, a stylesheet, a script — by relative path. Nothing to upload, nothing to inline.
- **A shaka-perf report: attach `full-report.html`**, from the run's output folder, never `self-contained-performance-report.html`. The full one loads its screenshots and traces from the files next to it; the self-contained one packs them all into the page, so it is huge and slow to open.
- Leave the file and its folder in place. Attach from a folder that stays, never from one a cleanup removes.
- The user sees the file as it is NOW. To update a report, edit it and `add` it again: that records the new version with the commit it describes.

### Versions: update by adding again

Artifacts belong to the **tmux terminal** you attach them from: the dashboard lists a checkout's artifacts in one group per terminal, headed by the terminal's name, and marks the group "(terminated)" once that terminal has ended. Within a terminal the file name is the artifact's identity: `add` under a name this terminal already has an artifact for makes the next **version** of it — `add` tells you which (`version 3 of report.md`). `report attach` names its artifact after the report (`<name>.html`), so two reports never collide.

The dashboard opens on fresh work only: the newest version of each artifact from this terminal's current stretch of work. When the user types in your terminal, everything you attached before that keystroke counts as seen and is folded under "older artifacts"; typing in another terminal does not touch yours. The user can also hide an artifact for good. So:

- When your report changes, `add` it again under the **same file name**. Do not invent `report-2.md`, and do not `rm` the old one — it becomes history by itself.
- Use a **different file name** for a different thing. Two unrelated notes both called `note.md` would hide each other.
- Piped input defaults to `note.md`; give it a real name (third argument) so it versions correctly.

### What gets recorded with it

You do not write any metadata. `add` records, at that moment:

- the commit the checkout is on, and its branch
- `git status --short`

So an artifact always says exactly which state of the code it describes — attach it when the code is in the state you are describing, not after you move on.

Artifacts are stored in the dashboard's folder for the checkout, outside the project (`scripts/checkout-dir` prints where). They are never committed and never show up in `git status`. Checking another branch out from the dashboard deletes them, with everything else in that folder.

### What to attach, and how

These are the user's own rules for artifacts. Follow them.

<!-- ARTIFACTS-PROMPT -->

# Questions

When the user asks you a question — typed, or written on a report in place of a pick — answer it with `scripts/question`. The dashboard shows the answer in the checkout's Questions column and under your terminal; a click opens it whole, rendered.

```sh
sh <skill dir>/scripts/question answer "Why were the reports deleted?" - <<'EOF'
The storage move at 14:15 copied only the newest artifacts; the **31 older reports** stayed in the old folder, which it then removed.

How I know: `git log -p server/data/checkout-dir.ts` shows the move …
EOF
sh <skill dir>/scripts/question list     # the questions this terminal answered
```

- **The question in the user's own words**, one question per call: two questions are two answers. Answering the same question again makes a new version of its answer.
- **The answer in Markdown**: what, why, and how you know. Find out first, then write it; a guess says it is one.
- **Then go on with what you were doing.** No pause, no waiting for a "go on": the answer is on the dashboard. A question written in place of a pick: answer it, then ask that same report again.
- A request worded as a question ("can you fix the test?") is an order: do it.
- A request to find something out is a question, however it is worded ("check the hook failure in …", "look into why …"): what you found is its answer, through `scripts/question`.

# Terminals

The checkout may have other terminals: another agent at work, a server, a command the user ran. Read them yourself; never ask the user to copy from one or for leave to look.

```sh
sh <skill dir>/scripts/terminals list                          # id, name, agent status; "(you)" is yours
sh <skill dir>/scripts/terminals show twin-checkout-upgrade 300  # its screen and the 300 lines above it
```

Read-only: it types nothing into another terminal. To have another agent do something, write it in the cooperation log.

# Ports

Started a dev server, a preview, anything the user should open in a browser? Ask the dashboard to show its port. A port is the machine's, not the checkout's: the terminals page of every checkout on this machine links it, and on an ssh host the dashboard forwards it to the user's machine.

```sh
sh <skill dir>/scripts/ports forward 3000 <your agent name>   # once; waits until it is open, and it stays until closed
sh <skill dir>/scripts/ports list                             # each port and how it stands
sh <skill dir>/scripts/ports close 3000                       # the server is gone
```

A port opens at the same number on every machine the user looks from, or not at all: `forward` refuses a port busy on one of them and says where. Then start your server on another port and forward that one. So the address you give the user is the one your app answers on here: its own host name and path, with that port (`http://my.popmenu.localhost:7100/admin`). Close a port when its server stops.

# Decisions

Anything you need from the user is a decision report, asked with `report ask`, run in the background: it exits with the pick, which wakes you. AskUserQuestion and every other built-in prompt tool are prohibited.

```sh
R="node <skill dir>/scripts/report"
$R new --report pick-layout --kind decision --title "Which layout for the settings page?" --what-problem "Settings are spread over three pages; people miss the Save button."
$R option --report pick-layout --letter A --name "One long page" --summary "Every setting on one scrolling page" --recommended --color green
$R option --report pick-layout --letter B --name "Tabs" --summary "Settings grouped in four tabs"
$R option --report pick-layout --letter C --name "Wizard" --summary "One setting per step" --color red
# screens: one screenshot per option
$R screenshots --report pick-layout --title "First screen" --image a.png --image b.png --image c.png
$R mark --report pick-layout --section s1 --label "Save button" --position above \
   --target-screenshot 1 --target-x 340 --target-y 610 --target-note "always visible" \
   --target-screenshot 2 --target-x 340 --target-y 200 --target-note "hidden in a tab"
$R steps --report pick-layout --under s1 --step "Open Settings" --outcomes "One page to scroll, Four tabs, Step 1 of 9"
# two options: a pair
$R pair --report pick-theme --title "Header" --left-image a.png --right-image b.png
# files (a prompt, a skill, code): one version per option
$R code --report pick-rule --file rules/stop/needs.md --option-version worktree --option-version file:/tmp/b/needs.md
$R note --report pick-rule --section s1 --file rules/stop/needs.md --label "New rule" \
   --target-option 2 --target-line-containing "## Pace" --target-note "added"
# words on no screen and in no file: save each option to a file, and diff them
$R code --report pick-reply --file reply.txt --title "Reply to the reviewer" --option-version file:/tmp/a/reply.txt --option-version file:/tmp/b/reply.txt
# what each option asks of the user: steps to follow, what it risks, how long it takes
$R steps --report pick-reply --step "Open the PR" --step "Read the reply under the review" --outcomes "Says it is fixed, Says why it stays"
# ask, in the background; asking the same report again replaces the open question
$R ask --report pick-layout --artifact-title "Decide: settings layout"
```

# Code review

The preferred way to discuss code details with the user is the **github-ai-dashboard-deep-review** skill: the change split into chunks, a visual report per chunk, and one `report ask` per decision.

- **The user says they want to review something** (a diff, a branch, a PR, your work): load that skill and follow it.
- **You are working closely with the user on code** (turns about the same lines, names, shapes): ask once, with `report ask`, whether they want to review the code that way
- **The user wants to micromanage** (you sense they want to steer the names, lines or formatting themselves): offer to switch to deep review the same way. When and how often is your call.

## Deep-review-driven development

Two ways to build a change with the user, both shown through the deep-review skill: one report and one question at a time.

- **Micromanagement**: the user is here and answers fast. Race to change ONE aspect, build ONE report for it, attach it, ask ONE question. Their answer steers the next aspect. Never sit on a finished aspect while you start the next one.
- **Long-task-refactoring**: the user is away or answers slowly. Build the whole change first, in one long run. Then split it into chunks and walk the user through them one at a time (deep review, step 4): a change they ask for is made at once, and the same report comes back until it is approved.

Pick the mode from how the user engages, and switch when it changes:

- **Micromanagement**: answers within a minute or two, short corrections mid-turn, many turns about the same lines or names.
- **Long-task-refactoring**: a big request in one message, long gaps between answers, "I'll be back", the row's question left unanswered.

When the signals disagree and the mode matters now, ask with `report ask` which one they want. Do not ask often: once per stretch of work, and again only if the way they answer changes.

# Ideas

Your own ideas reach the user through the **github-ai-dashboard-suggest-improvements** skill: each one proven in a report that shows two or three implementations next to "Keep current behavior", and asked one question at a time. Load it and follow it when:

- the user asks something general about the project or a PR: "what can be improved", "analyze the code base";
- the user asks you to implement something without settling its details: build the plainest reading, and every choice beyond it is an idea you ask about, not one you make.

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
