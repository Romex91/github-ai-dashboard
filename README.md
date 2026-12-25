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

Open http://localhost:7777. For another port: `PORT=9999 ./enable.sh`

## Stop and logs

```bash
./disable.sh
pm2 logs github-ai-dashboard
```
