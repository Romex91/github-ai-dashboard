# The future of vibe coding is coming 

Just wait one week


## Features

### It tracks your questions and tasks.
![gif shows tweeter-like threads embedded in claude code](docs/questions-and-tasks.gif)

## Install

You need:

- [Node.js](https://nodejs.org) 22.18 or later
- [`gh` CLI](https://cli.github.com/) 2.83 or later, signed in
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) 2.1.169 or later, signed in

```bash
git clone https://github.com/Romex91/github-ai-dashboard.git
cd github-ai-dashboard
./enable.sh
```

It says what it changes on your computer and asks first. Then open http://localhost:7777. For another port: `PORT=9999 ./enable.sh`

The first page says what the dashboard does, and nothing starts until you press **Start the dashboard**. Three ticks there are optional, and stay in the tray's Settings:

- skills and hooks for Claude Code
- dashboard terminals in VS Code
- the same on the SSH hosts you connect to the dashboard

Untick one later and what it installed is taken out again. A host you disconnect loses it too.

## Stop and logs

```bash
./disable.sh
pm2 logs github-ai-dashboard
```

`disable.sh` leaves what was installed for Claude Code and VS Code. To take that out, untick it in Settings first.
