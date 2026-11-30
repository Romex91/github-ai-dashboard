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

Puts an icon in the menu bar (macOS) or system tray (Windows, Ubuntu). Clicking it opens a small window with a feed of what happened, newest first, and an **Open dashboard** button that opens the full page in your browser. Each of these lands in the feed and raises a desktop notification:

- someone else comments on or reviews something on your dashboard
- CI starts failing on one of your PRs
- CI passes on one of your PRs, after failing or running
- a review is requested from you, you are mentioned, or an issue is assigned to you
- a PR or issue changes and its status changes colour

**Settings** in that window switches each kind on or off. The feed keeps the last 200 events and survives a server restart. The server checks GitHub every 15 minutes, so an event can be that late.

Clicking a notification opens the PR or issue in your browser. The first run downloads Electron (about 100 MB). The dashboard server must be running; with a custom port use `PORT=9999 npm run tray`.

On Ubuntu the icon has a menu instead of a click, and needs the AppIndicator extension, which Ubuntu enables by default.

## In-depth judgement and the TODO panel

A PR whose branch is checked out in a clone — on this machine or on a connected ssh host — gets a second opinion. Claude Opus runs inside that checkout, reads the code, and writes the row's status plus three concrete options for what to do next. The tray window lists them under **TODO**.

- It is read-only: the agent can read and search files, and has no tool that edits a file or runs a command.
- It takes a few minutes per PR, two at a time. The quick status shows first and is replaced when Opus answers.
- It runs again only when something changed: a new commit on the PR or in the checkout, a new comment, a CI result, or an edited prompt.
- On an ssh host, `claude` must be installed and signed in there.

## tmux terminals

Every row with a checkout has a **tmux terminal** button. It opens a dialog with all the tmux terminals of that checkout side by side, live: you type in them from the page. Close the dialog before opening another checkout's.

- **+ new terminal** starts your login shell in the checkout, as a tmux session. It keeps running when you close the dialog or the dashboard, and you can attach to it from any terminal with `tmux attach`.
- A session you started yourself shows up too, if its shell is inside the checkout.
- Names are written by AI from what is on the terminal, once there is something to go by. **rename** asks again; **kill** ends the session.
- The in-depth judgement reads the last lines of these terminals, so a failing test or a waiting agent counts toward the status.
- Terminals are served only to the machine the dashboard runs on. From another computer the button reports an error.
- Needs [tmux](https://github.com/tmux/tmux). There is no tmux on Windows.

## Editing the prompts

The **Settings** tab lists every prompt the dashboard uses: the four behind the row statuses, the two for the in-depth judgement and its next steps, and the one that names a tmux terminal. Edit one and press **Save as new version**.

- Every save is kept. The history next to each editor lists all versions; click one to load it, and save to restore it. **Built-in** is always there.
- A prompt holds instructions only. What data the agent sees and the format of its answer are fixed, so an edit cannot break the dashboard.
- Saving re-judges the rows that prompt is behind.

## Clones on other machines (ssh)

The Checkouts tab has an **ssh hosts…** button. It lists the hosts from
`~/.ssh/config` (or type `user@host`); **Connect** walks that machine's home
directory for git clones, the same way the local ones are found. From then on
its clones are listed next to the local ones — on the Checkouts tab, on a PR's
row, and in the checkout dialog — shown as `host:~/path`, and everything works
on them: AI status, checkout, pull, a new clone, tmux terminals, open in IDE.

- The host must log in **without a prompt** (a key in your agent, or an entry
  in `~/.ssh/config`). The server has no terminal to answer a password on.
- **tmux terminal** runs `tmux` on that machine, so it must be installed there.
- **Open in IDE** is offered for VS Code, Cursor and Windsurf (they need the
  Remote-SSH extension) and Zed. Other IDEs cannot open a folder over ssh and
  get no button on a remote clone.
- **New clone** on a host reuses the address of a clone of the same repo that
  is already there; with none, it runs `gh repo clone` on that machine.
- Looking is read-only: connecting and refreshing never write to the machine.
  Only the buttons you click do.
- A host that cannot be reached shows a red `unreachable` chip, and its clones
  leave the page until it answers again.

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
Dashboard will auto-notify if there are fresh commits in this repo

```bash
cd ~/github-ai-dashboard && ./update.sh
```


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
