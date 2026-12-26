# GitHub AI Dashboard Dashboard

## Server Restart

Use `bash restart.sh` to restart the server after code changes.

A change to the skills only (`skills/`: a hook, its rules, a script) needs no
restart: `node bin/install-skills.mjs` installs them on this machine and every
connected ssh host, as a start would, and the page stays as it is.

The dashboard on this machine is the one the user works in: every restart
reloads their page. Restart it only to put in a change that is done and
meant to stay, never to try or to show an idea.

## Screenshots of suggestions: twin servers, never the live dashboard

The options of a decision report (a suggestion, an idea, "how would it look")
are built and screenshotted on the twin servers (`shaka-perf servers`, see
`.claude/skills/ab-servers/SKILL.md`), never on the dashboard the user runs. Building
an option into the live one means a restart per option, each one reloading the
page the user is working in, and an unpicked idea on their screen meanwhile.

## Tests: twin servers first, the live dashboard last

Run a test, a check or a probe on the twin servers whenever it can run there:
a headless browser walk, a loop over pages or rows, a button pressed to see
what it does. The live dashboard is the user's. Every request it serves acts on
their real checkouts, on every connected machine, and shows on their screen.

- On 2026-12-09 an agent looped over every terminals page of the live dashboard
  with `start=1` to read a header. It opened an empty shell in 87 checkouts on
  five machines, and its cleanup missed the 8 on roman-cc. On the twins those
  shells would have stayed inside a container.
- The twins watch no ssh host (`WATCH_HOSTS`) and keep their own `data/`, and a
  rebuild wipes both sides.
- Use the live dashboard only for what the twins cannot show: their streams are
  off (`live: !TWIN_SERVERS`), and their checkouts are not the user's. On the
  live one, only read: press nothing that writes, and treat any GET that takes
  `start` or `new` as a write.

See [Prompt optimization](PROMPT_OPTIMIZATION.md) for the dashboard prompt
snapshot and when to run its smoke test or refresh the live capture.

## Experiments: twin servers, never a live restart

The user works in the live dashboard while you work. An experiment runs on
the twin servers: probe log lines, a debug build, a restart or reconnect to
watch what a page does. The live dashboard is restarted only to put in the
finished fix, once.

- On 2026-12-15 an agent put probe lines into the live server and restarted
  it four times to watch terminals pages reconnect. Each restart reloaded the
  page the user was working in.
- On the twins, a rebuild is the restart (`shaka-perf servers build`, never
  `start-servers`). Their terminals pages open real tmux streams; only the
  row's stream is off.
- What the twins cannot show (ssh hosts, the user's own checkouts): read the
  live server's logs (`~/.pm2/logs/github-ai-dashboard-*.log`), or build a
  scratch stand-in that serves the real file under test, such as
  `public/terminal.ts`, behind a fake server you can kill and start. Never
  restart the live dashboard to measure.

## Side effects: only what the user agreed to

A fresh dashboard does nothing before the user says so: `enable.sh` asks before it
changes the computer, and the server shows only the setup page (`setupPage`)
until Start is pressed: no `gh`, no Claude, no gist, nothing installed. A new side
effect of installing or running is named there, or is a tick of its own
(`SetupChoice`), on the page and in the tray's Settings. Turned off, or on a host
that is disconnected, it is taken out again (`setupScript` in `skill-install.ts`).

## Error Handling

**Principle: KISS.** Handlers only contain happy-path code. Every error ends at
`console.error`, which `public/error-banner.ts` has patched to also pop up the
message itself. No inline error rendering, no retry buttons, no per-handler
error logic.

EXTREMELY IMPORTANT: no try-catch-swallow blocks!!!

**Backend:** All external commands (git, gh, claude) go through `runCmd()` in
`server/lib/helpers.ts`. POST endpoints use `handlePost()`, which catches errors and
sends the message to the page as a `_streamError` signal, which the page logs with `console.error`. A row whose judgement fails gets a fixed
cell text plus a `_streamError` signal carrying the detail (`patchFailure` in
`stream-patch.ts`).

**Frontend:** there is no frontend error code. `public/error-banner.ts` is the
whole of it, and everything routes through `console.error`:

1. `console.error` is patched to also show a popup with the message itself,
   above every dialog, until the user closes it (the next failure opens it
   again). So anything that reaches the console reaches the user, in words.
   There is no page-wide "errors" banner: it covered parts of the page.
2. `window.onerror` and `unhandledrejection` feed into it, which covers every
   uncaught throw and every rejected `@post`.
3. A CAPTURE-phase `error` listener catches a `<script>` that fails to LOAD —
   those fire on the element, do not bubble, and never reach `window.onerror`.
   Without it, a 404 on the datastar bundle renders a page where nothing works
   and the popup never shows.

Every click that sends a request shows that it is running: `error-banner.ts`
hears Datastar's `datastar-fetch` events and puts a spinner after the element
that sent it (`data-ghd-busy`) until the answer is in. So a button needs no
busy text or indicator of its own to be honest; add one only to say more. A
request answered with an error status, or given up after Datastar's retries,
reaches the popup too.

The server puts things IN the console the same way: it patches a signal and a
one-line `data-effect` in `dashboard-html.ts` logs it. That is why the
`streamError` signal exists — a patch can change the DOM, but it cannot write to
the console, and the failed cell tells the user to look there.

## Model / view boundary

Three layers, and `bin/check-invariants.mjs` holds the line between them:

- **Model:** `server/data/` (plus the helpers in `server/lib/` it uses). Every
  command — gh, git, claude, the terminal, VS Code — and every file under
  `data/` is here. `GithubService` holds THE rows and judges them; `Triage`
  is one data directory's archive / unimportant / important / period files.
  What comes out is plain data: `DashItem`, `AiVerdict`, `Scan`, `SyncResult`,
  `TriageState`.
- **View:** `server/render/`. Pure functions from that data to HTML strings and
  Datastar patches. It never imports from `server/data/`; shapes it needs live
  in `shared/types.ts`.
- **Controller:** `server/server.ts`. Parses the request, calls the service,
  hands the result to a renderer. No command, no file, no decision.

## Refactoring: replace, don't archive

When you replace an implementation, delete the old one in the same change. Git
is the archive.

- No fallback to the previous implementation "in case the new one fails", no
  feature switch between old and new, no old code path kept "for now".
- No commented-out code, no `legacyX` / `oldX` / `X2` copies, no unused export
  left behind for a caller that no longer exists.
- If the new code cannot fully replace the old yet, say so and stop; do not ship
  both.

Every change must also leave the model / view boundary above CLEANER than it
found it — never merely as clean. If the code you touch has one layer reaching
into another, fix that leak in the same change:

- A renderer in `server/render/` takes plain data and returns a string. It does
  not run commands, read files, or change the row it was given.
- The service in `server/data/` returns plain data. It builds no HTML and knows
  nothing about ids, signals or patches.
- `server/server.ts` only connects the two. If a route needs a decision, the
  decision belongs in the service; if it needs markup, in a renderer.
- When a fix seems to need one layer reaching into another, move the missing
  piece to the layer that owns it and add a check to `bin/check-invariants.mjs`.

## Datastar

The UI layer is Datastar 1.0.3, vendored at `public/vendor/`. The rule is simple
and worth keeping: **the browser runs no code of its own**, with the two
exceptions named below. The server renders
every fragment (`server/render/`), streams changes as `datastar-patch-elements`
frames, and every interaction is a `data-*` expression — `@post` / `@get` for
anything the server owns, a signal write for anything the page owns.

`public/` holds exactly two files, each there only because what it does cannot
be expressed in an attribute:

- `error-banner.ts` patches `console.error` and listens in the capture phase.
- `terminal.ts` defines `<tmux-term>`, a live tmux terminal: a keyboard, a byte
  stream and an xterm.js canvas held open for as long as the element is on the
  page. It is only the pipe. Which terminals exist, their names and every button
  around them are still server-rendered (`server/render/terminal-view.ts`), and
  xterm.js itself (vendored) is fetched the first time a terminal is shown, not
  with the page.

Adding a third file needs the same standard of proof.

An artifact opens as a page of its own, in place of the dashboard (the
browser's Back returns): no frame, no dialog around it, no script added to it.
A frame took the keyboard away from the dashboard (Esc stopped closing
anything) and needed a script in every artifact to report activity.

A terminal is a shell, so every `/api/terminals` route calls `requireLocal()` in
`server/server.ts`: this machine only, this page only. Keep that on any route
you add there.

An artifact is served from the dashboard's own port, under its checkout
(`/<checkout>/<artifact id>/…`, `sendArtifact` in `server/server.ts`), and
`movedTo` sends it to the same host name as its checkout's terminals. One origin:
Chrome blocks copying in a frame of another one, and a report shows its
checkout's terminals in a frame. The price, which the user took on 2026-12-24: an
artifact's scripts can press any button here. The port one up, where artifacts
were served before, only sends old links on. `requireOwnPage()` stays on every
POST: it turns away every other site open in the browser.

Artifacts are WRITTEN by agents, not by this server — by
`skills/github-ai-dashboard-superpowers/scripts/artifact`, a skill the dashboard installs on
this machine and on every connected ssh host (`server/data/skill-install.ts`) —
into `artifacts/` of the checkout's folder (below). `server/data/artifacts.ts`
only reads that directory (`dir` in it is a link to the folder the file was
attached from; the link in the Checkouts table opens the file through it). SKILL.md has one slot, `<!-- ARTIFACTS-PROMPT -->`: the installer fills it with
the `artifacts` prompt (`prompts.ts`), which the user edits from the gear on the
Artifacts column, and a save installs the skill again. If you change the layout, change the script and the
reader together; the installed copy updates itself, because its version is a
hash of the skill's files.

That skill, `github-ai-dashboard-superpowers`, is the ONE place for everything an
agent in a checkout needs: artifacts, the cooperation log (`scripts/coop`, into
`cooperation.md` of the checkout's folder) and the VS Code terminal picker
(`scripts/tmux-picker.sh`, which the installer puts in a folder of its own,
`~/.local/state/github-ai-dashboard/vscode`: the user may take it without the skills). Do not
add a skill for a new need; add a section. The two exceptions, each asked
for by the user as a skill of its own: `github-ai-dashboard-explain-diff`, the
user's way of reviewing code with an agent (superpowers' "Code review" section
sends agents to it), and `github-ai-dashboard-suggest-improvements`, the way an
agent puts its own ideas to the user (superpowers' "Ideas" section). The
installer puts all three on every machine under one version. These things share a contract across the
skill and the server, so change both sides together:

- the checkout's folder: everything the skill and the dashboard write about a
  checkout lives in `~/.local/state/github-ai-dashboard/checkouts/<its top
  folder, every / as %>/` on its machine, never in the project
  (`scripts/checkout-dir` prints it, `server/data/checkout-dir.ts` builds it);
- a session's checkout is its `@ghs_checkout` tag (`tmux.ts` and the picker both set it). A session without it is not the dashboard's: not listed, its hooks print nothing (`terminalOf`), and every script of the skill starts with `dashboard-only`, which refuses there. SKILL.md reaches an agent from the hook `instructions.ts`, in a tagged session only, with the other two skills' paths and descriptions: Claude Code lists none of the three (`disable-model-invocation`);
- the cooperation log's path (`scripts/coop` writes it, `server/data/cooperation.ts` deletes it
  and writes `[agent-name] left the room.` when a terminal of the checkout ends);
- an agent IS its terminal and has its name: its log lines hold `{agent:<session id>@<created>}`, and `agents.tsv` of the checkout's folder maps that id to the terminal's name now (`scripts/agents/`: `who.sh` writes it from `coop`, `name.sh` keeps the map and logs a rename, `names.awk` shows the names; `cooperation.ts` names them on every rename the dashboard sees, and reads the log through `names.awk`, as `checkout-status.ts` and the hooks' `context.ts` do). No agent is told: SKILL.md says nothing of it;
- what an agent writes right now (`writing/<terminal id>.jsonl` of the checkout's folder: the `MessageDisplay` hook `message.ts` appends the text so far of the answer it is at, `followWriting` in `server/data/artifacts.ts` follows it for an open chat; the answer itself is stored once, whole);
- which Claude Code session a terminal runs (`claude/<terminal id>` of the checkout's folder: the hook `turn-state.ts` writes it, never guessed; an ended terminal's "resume" reads it, `resumeTerminal` in `github-service.ts`, and hands everything keyed by the old terminal's id to the new one, `moveTerminal` in `artifacts.ts`: a new file named by that id is added there);
- the TODO files (`todo-changes.md` of the checkout's folder: `scripts/todo` appends the changes an agent asks for, `checkout-status.ts` takes them in; `todo.md`: `checkout-status.ts` writes the list, `scripts/todo show` prints it). The four verbs are `TODO_VERBS` in `shared/types.ts`, and the judge answers in the same ones (`deep-judge.ts`);
- an artifact's link (`scripts/artifact url`, printed on every attach) is the
  dashboard's own (`artifactUrl` and `viewPath` in `artifact-view.ts`), built
  from `dashboard.json`, which the installer writes on every machine: its name
  (`MACHINE_NAME_SH`) and its port (`server/lib/ports.ts`); the stop
  hook asks for these links at the end of a message (`stop-hook.ts`);
- what the user picks or writes on the dashboard is typed into its agent's terminal, as their own words (`typeToAgent` in `tmux.ts`, which reads Claude Code's input box with `claude-box.ts`), after its file is written. It starts with `My answer on "` or `My reply on "`, which `prompt-questions.ts` knows; `notices.ts` adds what to do, once the message was sent. That is the ONLY way the user's words reach an agent: a hook never hands them over (the permission check takes a hook's words for nobody's, and asks the user again), so where there is no room to type, the answer waits in `outbox.ts`. Nothing the user did not say is typed;
- a checkout to another branch ends the stretch of work (`switchBranch` in
  `github-service.ts`), asked in one dialog with a tick per part: the terminals
  with the agents' log and TODO list, and the artifacts with their
  reports (`clearWork` and `clearArtifacts` in `checkout-dir.ts`).

### The server tells the page; the page never polls

Anything that changes after a page was rendered reaches it over SSE (server-sent
events: one HTTP response the server keeps open and writes Datastar patches to).
The dashboard holds `/api/live` (`liveStream()` in `row-render.ts`), the tray
holds `/api/tray-live`.

- No polling: no `data-on-interval`, no `setInterval` + fetch, no "ask again in
  N seconds". If the page must learn about something, the server writes it to
  a stream when it happens.
- This is a local service: an open connection costs nothing. Add a kind of
  update to the page's stream, or open another stream, whichever is simpler.
- The same on the server side where it can be had: learn about a change from a
  watch (`home-watch.ts`, `host-watch.ts`) rather than by looking again on a
  timer. A timer is only the net under a watch that cannot exist.
- A stream is off under TWIN_SERVERS (`live: !TWIN_SERVERS`): an A/B capture
  waits for the page to go quiet, and a stream never does.
- A patch sent twice must be harmless: a stream that reconnects starts again
  from the `since` its page was rendered with.

Consequences worth knowing before you change something:

- **Markup is a template string.** `server/render` is plain `.ts`: every
  renderer returns a string built from template literals, and Node runs it as
  it is — no JSX, no compile step, no runtime package.
  - Nothing is escaped for you. Every piece of data goes through `escapeHtml()`
    on its way into text, and through `attr()` (`row-render.ts`) on its way into
    a `"…"` attribute. An attribute that is only sometimes there is `attrs({…})`.
  - Whitespace between two tags IS a text node. A long element is broken into
    lines with `+`, never with a line break inside the string.
- **`el`, not `$el`,** inside a `data-on:` expression. `$el` parses as a signal
  named "el", evaluates to undefined, and fails silently.
- **Every callback URL goes through `href()`** in `row-render.ts`, which appends
  the page query — under TWIN_SERVERS the run's `test_run_id`, which the write
  endpoints resolve their data directory from. A hand-spelled URL loses it and
  writes an A/B run's archive into the container's real `data/`.
- **A row is addressed by `rowKey(item)`** (section + url, or the clone path),
  never by a position. The service keeps ONE object per row for the life of the
  process (`GithubService.rows`), so every route reads the same object the sweep
  wrote its verdict on, and a background refresh cannot shift what a page's
  buttons point at.
- `bin/check-invariants.mjs` asserts these and a dozen other silent traps. Run it.

## The hooks' rules: BAD and GOOD, on the user's word

The two Decisions hooks (`skills/github-ai-dashboard-superpowers/scripts/hooks/`)
hold every agent to the rules in `rules/ask.md` and `rules/stop/` of the same
skill. Each file of `rules/stop/` and `rules/report/` is one AI check (`CHECKS` in
`checks.ts`), judged with only the data it reads. The stop hook asks `stalling`,
`needs` and `attachment-required` in ONE call (`TURN_CHECKS`, `turnPrompt`), which
answers under the keys `stalled`, `needs` and `attachment-required`; the other
checks are a call each.
`rules/stop/` judges a turn in the stop hook. `rules/report/` judges a decision
report in `report ask` (`report-check.ts`), BEFORE the user is asked: at the
stop it came after the question had already reached them. The first review per report per session includes any earlier versions and discussion. A pass or refusal marks the report reviewed. Later asks still check structure and rendering. Use `--new-decision` for a fresh chat. Each file is the built-in text of a prompt (`askHook`, `stopUnanswered`
and the other `CHECK_PROMPT_IDS`), opened from the gear under a checkout's
terminals, and the installer puts the text in use on every machine. A new stop
check is a file, a line in `CHECKS` and its id in `CHECK_PROMPT_IDS`. The "unanswered questions" check keeps a list per terminal (`questions/<terminal id>.json` in the checkout's folder, `questions.ts`): it reads only the user's words since it last ran and puts their questions on the list, each with the answer that answers it; what is open is read in code. The same call names the TASKS in the user's words, a dashboard reply's too (in a process of its own: the agent answers at once). The open ones go to the agent with every message of the user's and to the `stalling` check; its line `Done: <task>` (or `Cancelled: <task>`) closes one, and `Done:` lists one nobody registered. One stop check is code, no judge: a `report ask` the agent sent off with a bare `&` since the user last spoke (`untracked` in `context.ts`), whose pick nothing would tell it of. `context.ts` is all a hook knows: what the user
said, the terminal's artifacts (a report as its `report.md`), answers, the
TODO list and the cooperation log.

When the user says something an agent did is bad, and a hook let it through
or told the agent the wrong thing, propose a rule for that hook in the `bad`
button's shape:

```
# <the rule in one sentence>

<the situation, once: what happened, in plain words: the real bad output, or one in its spirit>
BAD:
<the judge's wrong answer to it, the full JSON>
GOOD:
<the judge's right answer to the same situation, the full JSON>
```

Every prompt with examples has them in this shape. When a prompt's format changes,
its rules keep their words.

BAD is an example of the problematic output itself, never a restatement of
the rule, and short: the user's own words, 2026-12-16:

```
# All nouns used in the report should be specific.
BAD: Run the AI check every ask?
GOOD: Run the `insight` AI check for every call of `report ask`?
```

Show it as a decision report (`report code` of the rules file as it is, and
with the rule added) and ask; on approval add it to the rule it sharpens,
after what that rule says and before its `Refusal:` line (everything after
that line is what the agent is told, not what the judge reads).
The ask hook's checks are code: a rule there changes what the agent is told,
and a new kind of check is a code change too.

## Plugins

Code that is not this project's lives outside it, as a plugin: a folder in
`~/.config/github-ai-dashboard/plugins/<name>/` (a symlink works) whose
`index.ts` default-exports a `Plugin` (`shared/plugin.ts`, the whole contract).
`server/data/plugins.ts` loads them at start; none under TWIN_SERVERS.

- A plugin gets plain data: an `active` event (the user typed in a checkout's
  terminal — with that terminal's screen —, opened its terminals dialog, or
  opened one of its artifacts — the opening only), a `happened` event for
  what changed without the user (an artifact attached, a
  terminal ended), a checkout's context (its cooperation log),
  `askJson`, `run`. It gives plain data back: `setChip` for a checkout's row.
  It never sees a page, a signal or a patch, and none of its code runs while a
  page is drawn.
- Activity is moments, never a state: an open dialog or a page nobody touches
  is not work. No heartbeat, no timer that reports "still open".
- Nothing in this repository names a plugin or what one does. A feature that
  only one user wants, or that talks to their private tools, is a plugin.
- A plugin's throw goes to `console.error` (the popup); it never stops the
  dashboard or another plugin.

## GitHub calls

GitHub gives the user 5,000 REST calls an hour, plus 30 searches a minute, for
everything they run, not just this dashboard. On 2026-12-03 the dashboard used
them up in one morning. Know which `gh` calls your change makes, and how
often. `runCmd > gh` lines in the pm2 out log show every one.

1. **Never load the same data twice outside the refresh policy.** Not per
   request or per restart. If the data is already held (a list, a
   verdict, the comments a verdict lists), use it. If you need something new,
   fetch it within the policy below and keep it.
2. **Data left stale for too long is a bug in the refresh, too.** The fix is
   the refresh policy, never an extra fetch on the side.
3. **A restart triggers no refresh.** The lists (`data/github-lists.json`) and
   the verdicts (`data/verdicts.json`) are saved and taken back, and the next
   pass is due when the saved one is due. The policy:
   - the search lists: one set for every period; the period picked only filters
     it (`inPeriod`), in place, and asks GitHub nothing. What I commented on or
     was mentioned in is a history: a pass reads its newest page, keeps the
     older rows it has, and reads at most 6 older pages until it has them all
     (`fetchHistory`);
   - they are read every 15 minutes (`REFRESH_MS`), and when the user opens
     or reloads the dashboard page (the user's word, 2026-12-25), unless they
     are under 30 seconds old (`searchAgain` in `github-service.ts`); what is
     new reaches the open page over its stream;
   - a row whose `updated_at` moved: at the pass that sees it move;
   - a row updated in the last 3 days: re-checked every 15 minutes, even if
     unchanged; older rows: once a day (`verdictTtl` in `github-service.ts`);
   - my PR with checks still running: every pass;
   - a row whose PR got a commit pushed from one of the watched checkouts
     (its `origin/<branch>` moved): once, when the watch sees it, so the
     failed checks of the old commit go (`pushDue` in `github-service.ts`);
   - the user's global refresh button: everything, most recent first, sent to
     the open page as patches, without rebuilding the page.

## Performance

`node bin/profile.mjs` loads the running dashboard in headless Chrome (the one
on the machine, nothing to install) and reports which requests waited and why,
a probe of what a click would wait, and the server's commands by kind, from the
`runCmd <` lines runCmd writes with each command's time. Run it before and
after a change that adds requests or commands to a page load.

A browser opens at most SIX connections to one host, and every open stream
(`/api/live`, a terminals dialog) holds one for good. A page that fires one slow
request per row takes all six, and every click waits behind them — this made
the terminals take 37 seconds to open (2026-12-03). Requests a page fires on its
own go one at a time (`scanTrigger`), and a command per item over ssh is one
command per host (`readHostHeads`).

## AI calls per event

`node bin/ai-bench.mjs <checkout> [<checkout> ...]` counts the `claude` calls,
their model and their prompt size (characters; tokens ≈ characters / 4) for each
thing that asks a model: a cold start, a page open with everything cached, the
refresh button, prompt saves, a restart, the same with every call failing, and
the hooks at a typed prompt and at a turn end. `claude` is a stand-in that
records each call and answers with a canned reply (or an error), so nothing
reaches Anthropic. `gh` is the real one, read-only and cached on disk
(`--gh-cache <dir>`), so two checkouts on two branches see the same GitHub data.
Each checkout's `data/` is deleted: give it copies made for the run
(`git worktree add ../bench-a <branch>`), never the dashboard you use. A
checkout whose broken `.git` takes the page down goes in `--ignore <piece,...>`.
Run it before and after a change that could add model calls; a cached page,
a refresh and a restart should each stay at 0.

## Prompts as defaults (development mode)

With `{"promptsAsDefaults": true}` in this checkout's `data/dev.json`, a prompt
saved in its dialog also becomes its built-in text in `server/data/prompts.ts`
(`server/data/prompt-defaults.ts`).

## Commit messages
Commit messages will be shown to users in the auto-update feature.
So make them small and relevant to changes in behavior and not in code base.
People should quiclky understand what changed without all the internal kitchen.

## AB tests (shaka-perf)

**Wait for the sweep BEFORE warming, after any rebuild or restart.**
The service judges every row in a background sweep, so a page rendered once the
sweep has settled carries every verdict in its HTML. A row rendered DURING the
sweep shows `loading` and asks for its own verdict when it scrolls into view — one
page-load's timing decides whether a test needs zero AI calls or twenty. Poll
until it stops falling:

    curl -s localhost:3033/ | grep -c 'loading\.\.\.'

Settled is **0**. A row that cannot be judged (one PR's `gh pr diff` exceeds
GitHub's 300-file cap) reads `failed — see dev console` once the sweep has tried
it, not `loading...`. Skipping this wasted a full 10-minute warm pass, and the
failure reads as `settleAi: 18 rows still loading ... no ai-done is arriving`,
which looks exactly like a broken app rather than a page captured too early.

**Then warm the cache before running any suite:** `WARM_CACHE=true shaka-perf compare --categories=visreg`,
then run what you actually wanted. Every other test's time budget assumes a warm
gh/claude proxy cache. Which subcommand to run for build/start/stop:
`.claude/skills/ab-servers/SKILL.md`. Failure triage:
`.claude/skills/setup-docker-servers-for-ab-tests/references/troubleshooting.md`.
How to write a test that isn't a false PASS: `../shakaperf/writing-good-ab-tests.md`.

### Start the host cmd-proxy yourself, once

```
TWIN_CMD_PROXY_HIT_DELAY_MS=1000 node twin-servers/host-cmd-proxy.mjs
```

`TWIN_CMD_PROXY_HIT_DELAY_MS=1000` holds every cache hit back one second
before it answers. Ask for it for A/B runs. Without it a hit answers at once.
That suits twins rebuilt only to look at a change (screenshots of a variant): a
twin's first sweep after a rebuild makes hundreds of cached calls, which settle
in about a minute instead of four. The cache lives in the proxy's memory, so
restarting the proxy to change the delay also empties it: every call runs once
more for real.

### NEVER restart the twin-servers app — rebuild instead

**Prohibited:** `shaka-perf servers start-servers`, `start-containers`, or anything
that bounces the app process while leaving the volumes in place.
**Use instead:** `shaka-perf servers build`, which recreates the containers.

`restart.sh` is for the plain local dev server only. It has nothing to do with
twin-servers, and must not be used to "fix" a twin-servers side.

Two reasons, both cost real time when ignored:

1. **A restart under an open page ruins that page's run on the control side.**
   Control (pinned to an older commit) binds a page to the server state it
   rendered against: its `pendingPRData` is only ever set by `/api/status` and
   never cleared, so it is null *only* on a freshly started server. The
   reconnecting stream gets `ai-error {"error":"No PR data available. Reload the
   page."}`, and the page never reloads, never fails, and sits at `queued…` until
   `settleAi` expires — a guaranteed ten-minute wait rather than an interruption.
   (The servicified side addresses rows by key and re-derives them after a
   restart, so it survives one; the run still does not, because control does not.)

2. **A restart preserves each side's `data/`, and those two volumes drift.**
   `control_volume` and `experiment_volume` are separate
   (`twin-servers/docker-compose.yml:9,26`), so `data/ai-cache` and the
   correspondence maps are per-container. Any run that ends asymmetrically — a
   timeout, a kill, a bounce — leaves one side holding entries the other lacks,
   and a restart carries that forward forever. A rebuild wipes both, so both
   sides start byte-identical.

