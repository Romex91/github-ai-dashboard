# github-ai-dashboard

A local dashboard that shows your open GitHub PRs, PRs waiting for your review, and PRs where you were mentioned — across all repositories. It uses the `gh` CLI to fetch data and `claude` CLI to generate AI-powered review summaries. Runs as a persistent service via pm2.

<img width="1100" height="714" alt="image" src="https://github.com/user-attachments/assets/24275f60-f440-4006-86b3-90dd1e3a523b" />

## Prerequisites

- Node.js
- [`gh` CLI](https://cli.github.com/) (authenticated)
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude` CLI)

## Setup

```bash
git clone https://github.com/Romex91/github-ai-dashboard.git
cd github-ai-dashboard
./enable.sh
```

Open http://localhost:7777

Custom port: `PORT=9999 ./enable.sh`

## Tray app and notifications

```bash
npm run tray
```

Puts an icon in the menu bar (macOS) or system tray (Windows, Ubuntu). Clicking it opens a small window with the notifications, newest first, and an **Open dashboard** button that opens the full page in your browser. The notifications are what happened in the last 7 days on the PRs and issues of your dashboard, done by someone else:

- a comment or a review
- a review requested from you or your team, a mention, an assignment
- CI failing or passing on one of your PRs
- a merge, a close, a reopen, a PR turned to draft or ready, new commits

They are read from GitHub's own history, so the list is full right after an install. An AI reads each comment first and folds away the ones that do not need you. Mark one as read to move it to the read ones. **Settings** in that window switches each kind on or off. What happens while the tray app runs also raises a desktop notification. The server checks GitHub every 15 minutes, so one can be that late.

Clicking a notification opens the PR or issue in your browser. The first run downloads Electron (about 100 MB). The dashboard server must be running; with a custom port use `PORT=9999 npm run tray`.

The window is a page served by the dashboard and keeps itself current: its lists update while it is open, and after the server is restarted or updated it reloads itself. The tray app only needs a restart when `tray/main.mjs` itself changes.

On Ubuntu the icon has a menu instead of a click, and needs the AppIndicator extension, which Ubuntu enables by default.

## In-depth judgement and the TODO panel

A PR whose branch is checked out in a clone — on this machine or on a connected ssh host — gets a second opinion. Claude Opus runs inside that checkout, reads the code, and writes the row's status plus three concrete options for what to do next. The tray window lists them under **TODO**.

- **Tick a TODO's checkbox** when you have done its step. The step is crossed out, the next one takes its place at once, and Opus is asked again for what comes after.
- **refresh** at the top of the TODO list reads every checkout again. A step Opus finds already carried out is ticked for you ("found done").
- It is read-only: the agent can read and search files, and has no tool that edits a file or runs a command.
- It takes a few minutes per PR, two at a time. The quick status shows first and is replaced when Opus answers.
- It runs again only when something changed: a new commit on the PR or in the checkout, a new comment, a CI result, or an edited prompt.
- On an ssh host, `claude` must be installed and signed in there.

## Open in your editor

A row with a checkout has a button named after your editor, and a **▾** next to it that picks another one.

- The dashboard finds VS Code, Cursor, Windsurf, VSCodium, Zed, Sublime Text, the JetBrains IDEs and T3 Code: their command on PATH, where their installer puts it, or (macOS) the app in /Applications. The first one found is used until you pick.
- **Your own command** opens any other app: `{path}` is the checkout's folder and `{host}` its ssh host, for example `open -a "Nova" {path}`.
- The pick is kept per machine (`data/editor.json`), and not synced: each machine opens what it has.

## tmux terminals

Every row with a checkout has a **tmux terminals** button. It opens a dialog with the tmux terminals of that checkout side by side, live: you type in them from the page. A checkout with no terminal yet gets its first one when you open the dialog. Close the dialog before opening another checkout's.

- **+ new terminal** starts your login shell in the checkout, as a tmux session. It keeps running when you close the dialog or the dashboard, and you can attach to it from any terminal with `tmux attach`.
- Only this checkout's terminals are listed. A terminal the dashboard or VS Code started belongs to the checkout it was started in, wherever its shell goes later; one you started by hand belongs to the checkout its shell is in.
- **VS Code terminals join in by themselves.** A terminal opened in VS Code inside a checkout attaches to that checkout's first free tmux session, and starts a new one when all are taken. Close VS Code, reopen its terminals, and each gets its session back. The dashboard sets this up with one line at the top of `~/.bashrc` and `~/.zshrc`, on this machine and on every connected ssh host; `GHD_TMUX_PICKER_DISABLE=1` switches it off.
- **Checking out another branch ends the checkout's stretch of work.** When you check out a PR's branch in a clone that has terminals open, the dialog shows them and asks: *Are you sure you want to terminate these terminals and checkout …?* **terminate and checkout** ends them, deletes the checkout's artifacts and its cooperation log, then switches the branch.
- Names are written by AI from what is on the terminal, once there is something to go by. **rename** asks again; **kill** ends the session.
- The in-depth judgement reads the last lines of these terminals, so a failing test or a waiting agent counts toward the status.
- Terminals are served only to the machine the dashboard runs on. From another computer the button reports an error.
- Needs [tmux](https://github.com/tmux/tmux). On a machine without it, the dialog shows the one command that installs it there. There is no tmux on Windows.

## The cooperation log

Agents working in the same checkout keep one shared log, so they stay out of each other's way: who is rebuilding what, which ports and PIDs are theirs. It is part of the same skill as artifacts: `coop log <name> "<text>"`, `coop read`, `coop path`.

- The log is `.git/ai-dashboard/cooperation.md` in the checkout: never committed.
- It lasts one stretch of work. The dashboard deletes it when the checkout's last tmux terminal closes, and when another branch is checked out there.

## Artifacts

An **artifact** is something an AI agent working in a checkout leaves for you to look at: a report, a plan, a test log, a screenshot, an HTML page. The **Checkouts** tab has an **Artifacts** column: each checkout's fresh artifacts as links, and a **older artifacts** button for the rest.

- **Every artifact is a link** that opens in a new tab. The link reads as the file's path from the checkout's root. Hover it for the title, time, commit and branch; **copy path** copies where its file is.
- **The artifacts server.** Links do not point at the dashboard's port but one port up (7778 for a dashboard on 7777). An artifact is a page an agent wrote, so it gets an address of its own: it can run its scripts and load the images and styles next to it, and the dashboard refuses requests coming from it. A checkout on an ssh host is read over that connection; nothing listens on the host.
- Agents learn how from the `github-ai-dashboard-superpowers` skill (in `skills/`). The dashboard installs it by itself with [`npx skills add`](https://github.com/vercel-labs/skills) for Claude Code: on this machine at start, and on every ssh host when it is connected. A host where that fails says why in the **ssh hosts…** dialog; it needs node there.
- The agent's side is one script: `artifact add <path> "<title>"`, `artifact list`, `artifact rm <id>`. You can run it yourself: `sh ~/.claude/skills/github-ai-dashboard-superpowers/scripts/artifact add notes.md "My notes"`.
- **Your rules for artifacts.** The gear (⚙) in the head of the Artifacts column opens what agents are told to attach and how: an editor with version history, inside the fixed part of the skill around it. Saving installs the skill again on this machine and every connected ssh host; agents read it the next time they load the skill.
- **Served from where the file lies.** `add` keeps a copy of the file and a link to its folder. The link opens the file in that folder, so a report finds what sits next to it — and shows the file as it is now. Move or delete the folder and the link breaks.
- **Versions.** Attaching a file under a name the checkout already has an artifact for is the next version of it. Fresh means the newest version of each artifact, attached within 12 hours of the newest one. Everything else — superseded versions, earlier work — is under **older artifacts**; a superseded version opens its kept copy.
- Each artifact records the commit and branch it was attached at, and how many files were uncommitted.
- **Annotated diffs.** The skill tells agents to prefer, whenever something changed, a before/after page with arrows pointing at the differences. It is the report of the `shaka-perf-find-bugs` skill, ported: paired screenshots, annotations in the gap between them, a verdict under each side, and buttons that copy it into a PR as markdown plus one image. Console output becomes a screenshot through `console-screenshot.html`. Both templates are in `skills/github-ai-dashboard-superpowers/assets/`.
- The in-depth judgement reads the five newest fresh artifacts of the checkout, never a superseded version.
- They are files inside the checkout's `.git/ai-dashboard/artifacts/`: never committed, never in `git status`, and gone with the clone. `artifact rm` deletes one; checking out another branch from the dashboard deletes them all.
- Like terminals, artifacts are served only to the machine the dashboard runs on.

## Editing the prompts

Every output an agent wrote has a gear (⚙) next to it: a row's AI status, a terminal's name in the tmux dialog, and the status and next steps in the tray's TODO panel. Click it to open the prompt that agent was given. Edit it and press **Save as new version**.

- The dialog shows the whole prompt as it is sent. The grey parts are fixed and cannot be edited; `‹…›` marks where the row's data goes.

- Every save is kept. The history next to the editor lists all versions; click one to load it, and save to restore it. **Built-in** is always there.
- A prompt holds instructions only. What data the agent sees and the format of its answer are fixed, so an edit cannot break the dashboard.
- Saving re-judges the rows that prompt is behind.

## Clones on other machines (ssh)

The Checkouts tab has an **ssh hosts…** button. It lists the hosts from
`~/.ssh/config` (or type `user@host`); **Connect** walks that machine's home
directory for git clones, the same way the local ones are found. From then on
its clones are listed next to the local ones — on the Checkouts tab, on a PR's
row, and in the checkout dialog — shown as `host:~/path`, and everything works
on them: AI status, checkout, pull, a new clone, tmux terminals, open in your editor.

- The host must log in **without a prompt** (a key in your agent, or an entry
  in `~/.ssh/config`). The server has no terminal to answer a password on.
- **tmux terminal** runs `tmux` on that machine, so it must be installed there.
- **Open in your editor** works over ssh in VS Code, Cursor, Windsurf and
  VSCodium (with their Remote-SSH extension) and in Zed. The others open local
  checkouts only, unless your own command uses `{host}`.
- **New clone** on a host reuses the address of a clone of the same repo that
  is already there; with none, it runs `gh repo clone` on that machine.
- Looking is read-only: connecting and refreshing never write to the machine.
  Only the buttons you click do.
- A host that cannot be reached shows a red `unreachable` chip, and its clones
  leave the page until it answers again.

## Agents are told to read the dashboard's skill

A skill's description only invites an agent to load it. So when the dashboard installs its skill on a machine, it also appends one line to the global instructions of every agent it finds there, telling it to read the skill before working in a git checkout: `~/.claude/CLAUDE.md`, and — where that agent's folder exists — `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.config/opencode/AGENTS.md`, `~/.config/amp/AGENTS.md`, `~/.copilot/copilot-instructions.md`. The line is added once; nothing else in those files is touched. Delete it and it comes back at the next start.

## The same skills on every machine

The dashboard compares `~/.claude/skills` on this machine with every connected ssh host. It follows the files as they change: a watch on this machine's home folder, and a small read-only script kept running on each host over one ssh connection. The same two also notice a git checkout appearing, leaving or switching branch, which is why the checkout dialog opens without scanning every machine first. A host that is asleep is simply skipped until it is back. For each host where something differs, a button appears under the tabs: **Resolve 3 differing skills between this machine and dev1**. A skill that one side does not have at all counts too.

The dialog lists those skills. Click one to see the diff of every file that differs, the host's text on the left and this machine's on the right. Under each skill you pick what to do:

- **copy skill from this machine to `dev1`**, or the other way round. The receiving side ends up identical to the sending one.
- **delete skill on `dev1`**, or on this machine. Offered only for a skill the other side does not have.
- **ignore the difference in this skill** hides it until the skill changes again on either side.
- **decide later** skips the skill this time.

Every skill starts on the recommended choice, marked in green: copy from the side with the newest text, or copy to the side that does not have the skill. A delete is never preselected.

**Apply** carries out everything you decided, once. Nothing is changed without it. Before a machine's copy is replaced or deleted, it is saved to `~/.claude/skills-backup/<name>-<time>` on that machine.

## Settings on several machines

Your settings are kept in a **secret gist** of the account `gh` is logged in
as, so the dashboard looks the same on every machine you run it on. Nothing to
set up: the first start creates the gist (it holds one file,
`github-ai-dashboard-settings.json`), and every 30 seconds each machine sends
what changed there and fetches what changed elsewhere.

- **Synced:** the archive, "marked as important", the Correspondence period,
  which events the feed shows, and your edited prompts.
- **Not synced:** the AI cache and everything else that can be worked out
  again, and what belongs to one machine — its ssh hosts, its clones.
- The newer copy of a setting wins, whole. If you archive on two machines
  within the same half minute, one of the two is lost.
- A machine joining with settings of its own: for each setting the copy that
  was changed last wins; the two are not merged.
- Secret means unlisted, not encrypted: anyone with the gist's URL can read
  the titles and links of what you archived.

## Update
The dashboard tells you when the branch it is on, or a plugin's, has new
commits at origin. INSTALL AND RESTART in that popup pulls them and restarts;
from a shell:

```bash
cd ~/github-ai-dashboard && ./update.sh
```

## Developing on two machines
With `GHD_DEV_SYNC` set to ssh host names (space-separated), every
`bash restart.sh` also sends this checkout's files, and those of every plugin
that is a git checkout of its own, to those machines, and restarts them:

```bash
export GHD_DEV_SYNC=linux-fast   # in the shell profile of your own machines only
```

- Files only, the ignored ones left out; each machine keeps its own commits and staging.
- Each checkout must be at the same place under the home folder there.
- A machine whose files changed since it was last synced is left alone, and
  the restart says so: nothing of its work is overwritten.


## Disable

```bash
./disable.sh
```

## Logs

```bash
pm2 logs github-ai-dashboard
```

## Restart

```bash
pm2 restart github-ai-dashboard
```
