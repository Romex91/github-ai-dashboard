# Spec draft: status line, one prompt API, reports with callbacks

Status: parts 1–4 and 6 decided by the user on 2026-12-14, one 4-option decision report per question. Part 5 goes on step by step: one report of real edits per step.

## The goal (from the user's ELI5)

Agents show drawings, the user picks. The user never reads walls of text and never talks to the agents in prose. The dashboard is the only channel: reports go out, picks come back.

## What exists today (verified in the code)

| Piece | Today |
|---|---|
| Status line | `status.md` lines written by `scripts/status`, plus the in-depth judge (`deep-judge.ts`), a claude run inside the checkout |
| When the judge runs | each time a checkout's terminal screens go from still to changing or back (`terminal-activity.ts`: sampled every 20 s, still after 60 s), and every 5 min while they keep changing |
| Hooks installed | PreToolUse on AskUserQuestion (`ask-hook.ts`), Stop (`stop-hook.ts`), written into `~/.claude/settings.json` by the installer |
| Reports | `scripts/report` builds HTML; `report.md` beside it; served on the artifacts port, opened as a page of its own |
| Questions | AskUserQuestion in the terminal; the ask hook demands an attached report |

## Parts

### 1. Status line, worked out by code (start here)

**Decided (user, 2026-12-14):** the facts are the terminals updating or freezing (`terminal-activity.ts`, as today) and whether the checkout has a pending decision. No hooks, no process tree, no transcript reading for the status.

| Checkout | Facts | Status line | AI |
|---|---|---|---|
| has terminals, a decision is pending | — | the pending decision | none |
| has terminals, screens update | no pending decision | `Working...` | only after the timeouts below |
| has terminals, quiet too long | no pending decision | the stall check's status | **stall check**: a JSON answer `{stalled: boolean, status: string}` |
| no terminals | — | the deep judge's next action | **deep judge**: reads pending TODOs and the checkout's state, proposes the next action |

- The name "deep judge" stays only for checkouts without terminals. With terminals, the AI is a stall check and nothing more.
- The global TODOs panel takes the deep judge's next actions into account.
- **Decided — when the stall check runs** (user: "15 minutes for promptless terminal activity, 30 minutes for frozen terminals. No hanging."):
  - the screens keep changing, and the agent has asked nothing for 15 minutes: check;
  - the screens stood still for 30 minutes, and no decision is pending ("no hanging"): check;
  - a pending decision stops both clocks; an answer restarts them.
  - *My reading, not said:* each clock restarts after a check, so a busy agent that never asks is checked every 15 minutes, and a frozen one every 30.
- **Decided — the line while screens stand still, before the 30-minute check** (user picked A on `quiet-line`): `Quiet for N min`, counted from the screens' last change. After the check, its status.
- **Decided — what the stall check answers** (user: "it should suggest a concrete next step according with deep analysis and TODO"): `{stalled: boolean, status: string, nextStep: string}`, from a deep run in the checkout that reads its TODO list, like today's judge.
- **Decided — where a stalled answer goes** (user: "A special report saying work has stalled here and rendering the terminals"): the dashboard makes a **stall report** for the checkout. It says work has stalled, shows the check's status and next step, and renders the checkout's terminals (part 4). It is a pending decision like any other report, so the Decisions queue (part 6) lists it.
- **Decided — what the stall report offers** (user on `stall-pick`: "One suggested read-only proposal below the terminals view."): no options, no Pick. The report is the checkout's terminals (part 4) with the stall check's status and one next step written under them, read-only; the user acts in the terminals. Built after part 4.
- **Decided — when the row is red** (user: "The status turns red when User is needed (decisions or next step)"): red exactly when the user is needed: a pending decision, or a stall report's next step. Never red for anything else.

### 2. One API for reports and questions (your items 0 and 4)

A report and its question become one call. The dashboard's prompts and question APIs are the only way an agent talks to the user.

- **Decided — what "the task tool" means** (user: "a custom api maybe?", after hearing that mirroring Claude's task list would mean two lists with two owners): no mirroring of Claude Code's task list. Item 0 is the dashboard's own API for asking the user, which replaces the prompt tool: one call makes the report and asks its question.
- **Decided — the API's shape** (user picked A on `ask-api`):
  - `report ask --report <name>` builds, attaches and asks, then waits for the pick. The agent runs it with `run_in_background`.
  - The pick is written to the report's answer file. The background run exits with it as its output (`A: One long page`, or the typed text), which wakes the agent.
  - The agent keeps working meanwhile and may ask more questions; each waits in the queue.
  - Not run in the foreground: a foreground Bash command dies after 10 minutes at most.
  - Edge: if the claude session ended before the pick, the dashboard types the pick into the terminal instead.
  - AskUserQuestion is no longer used for decisions. The ask hook moves to `report ask`, or goes away (part 5).
- **Decided — chat text** (user on `chat-prose`: "A few words like \"waiting for <Decision>\""): a turn's chat text is a few words saying what the agent waits for, e.g. `waiting for Decide: shape of the ask API`. No paragraphs, no recap: findings go through `scripts/question` or a report, needs through `report ask`. The stop hook sends back anything longer.

### 3. Reports with callbacks (item 1)

A report opened from the dashboard has a floating "Pick A/B/C/D" button and a text box. Enter or a click sends the pick; typed text goes to the agent.

- **Decided — the pick UI** (user on `pick-route`, 2026-12-14; replaces the per-card boxes below): every section of the report lets you select a whole column (an option); a floating **Pick A** button (the selected column's letter) with one note box beside it; a separate floating column **Chat about it** that shows the conversation of this report's earlier versions — answers, questions, change requests — and takes a new message (text instead of a pick).
- **Decided — how a pick reaches the dashboard** (user picked A on `pick-route`): a **unique key per report**: one random key, the same for all its options and versions, written into the report page when it is asked. Pick A sends the letter, the note and the key to the dashboard; a pick without the report's key is thrown away. (The report is served from the artifacts port, where agent-written pages run scripts; without the key any of them could answer.)

- **Decided — typed text** (user on `typed-text`: "B + D"):
  - each option card has its own text box; text typed there goes back with that option: `A: One long page — but keep the old button too`;
  - one more box, outside the cards, takes text *instead of* a pick, like Other today: `why not tabs?` goes back as the whole answer;
  - a pick without text sends just the option.
- **Decided — a report nobody waits on** (user picked A on `closed-question`): when no agent waits for its answer (already answered, replaced by a newer version, or its terminal ended), the page is read only. It has no Pick button and no text boxes. One line says why: `Answered: A: One long page, 10:42`, `Replaced by version 3` with a link to it, or `Its terminal ended`. It is not in the Decisions queue.

**Decided — the page after a pick** (user, 2026-12-14):
- After picking, the user either clicks **Next** or stays on the same page and waits.
- Staying: when an agent of this checkout asks its next question, that report loads on the same page by itself, over SSE (no reload, no polling).
- Two agents of the same checkout waiting at once: their reports come one right after the other, on that page.
- **Next** opens a pending decision report from *another* checkout. It shows only once every pending decision of this checkout is made (user, 2026-12-14); until then this checkout's next question loads here by itself. **Built:** `PickState.pendingHere` on the `/api/pick-state` stream.

### 4. Terminals inside the report (item 2)

The report's first section is the checkout's terminals, folded or expanded; the fold is remembered for the next report.

- **Decided — where the fold is kept** (user picked A on `terminals-fold`): one state for every report the user opens. Folding the terminals in one report folds them in the next. A stall report always opens with its terminals open, whatever the state.
- **Decided — which terminals** (user picked C on `pick-terminals`): every terminal of the checkout, all live, in the terminals dialog's order. The section scrolls when there are many.
- **Decided — the section is the terminals page itself** (user: "the entire Terminals view should be rendered as it is rendered on the terminal page. Foldable", "it should be the topmost element"): the report's topmost section frames the checkout's terminals page (no shell opened by looking), its fold button left of the title (▾ open, ▸ folded). The report's own Terminals button is gone.
- **Decided — closing a report** (user's answer on `back-terminals`: "add a cross button that would close the report view (open pure terminals view)"): a × at the page's top right opens the checkout's terminals page in the tab. Every link inside the Terminals section takes the whole tab too: a report never opens inside another.
- **Decided — Open Dashboard inside a report** (user picked C on `back-link`): it takes the whole tab; Back returns to the report.
- **Decided — the asker stands out** (user: "in terminals render green border of the terminal that is asking the question"): the terminal of the agent waiting on this report has a green border.

### 5. Skill compression (item 5)

**Dropped (user, 2026-12-14): "Forget about the skill compression."** The skill keeps its full text. What was built on the way stays: the stop checks in `rules/stop/`, the `reports` check among them.

The rules that wag fingers move into the stop hook (`rules/stop.md`); the skill keeps only what an agent cannot work out alone. Reviewed as code diffs of SKILL.md, four compression levels per section.

- **Decided — the goal and the method** (user on `skill-target`: "The goal is to have a simple interface. As simple as possible. Use quartets with edits to iterate on the compression idea."):
  - the skill is as simple an interface as it can be;
  - each step is a decision report of real edits to SKILL.md and `rules/stop.md`, four versions side by side, asked one at a time;
  - first step, named by the user: the micromanagement / long task text leaves the skill and is judged by the stop hook (`pace-to-hook`).
- **Decided — the pace text leaves the skill; the stop hook handles pace in code** (user on `pace-to-hook`):
  - The hook watches how often the user answers prompts (the answer times it already reads, `Said.at` in `context.ts`).
  - **User answered recently → quick check.** A fast prompt and model; it responds quickly and does not dig.
  - **After a long task → deep check.** It reads the reports the turn attached. Where something is tricky, it sends the agent back to add sections or to spend time making the report more insightful. It may also tell the agent to prepare follow-up decisions.
  - **Firm.** The hook holds its ground: an agent's pushback ("as you wish") never makes it give in. User: "The hook should never be a pussy".
  - Which prompt and model run is decided in code by time, not by the judge. The rules files hold what each check says.
- **Decided — four tiers, coded into the hook** (user on `hook-timing`). The clock is the time since the user's last interaction (my reading: their last typed line or prompt answer, `Said.at`):

  | Since the user last interacted | Model and check | Back-and-forth budget |
  |---|---|---|
  | under 1 min | Haiku, basic policing only | — |
  | 1 to 5 min | Opus, quick check | 1 min |
  | 5 to 30 min | Opus, deep check | 5 min |
  | over 30 min | Opus, deep check | unlimited |

  - **Editing the split prompts** (user picked B on `stop-gear`, with: "A settings gear icon below the terminal. Separate settings window for each prompt and each dashboard skill."): a settings gear under the terminal opens a list; each prompt (every stop-hook check, the ask hook, the other prompts) and each dashboard skill opens its own settings window.
  - **The user can turn the deepest tier on** (user: "make the hooks activatable by human prompt. When asked to think critically or work for a long time, the deepest review hook is activated no matter the time spent"). When the user's words ask to think critically or to work for a long time, the hook runs the deep check with an unlimited budget, whatever the clock says. The hook detects this from the user's words (a quick model call, or a word list: open question 17).
  - **"I don't understand" turns it on too** (user, 2026-12-14: "The \"I don't understand\" feedback must activate the deepest check."). When the user says they do not understand the agent (a report, an answer, a question), it is the same switch as asking to think critically: the deepest tier, until the task is done.
  - **Decided — how long it lasts** (user picked A on `deep-override`): until the task is done, meaning the first turn that ends it without needing the user. The user's quick answers in between do not switch it off.
  - How it is detected (my default, not asked): the basic-policing model already reads the user's words every turn, and it also answers whether they asked to think critically or to work long. No word list.
  - **Basic policing** (user: "The fastest prompt should just check basic policing"; the list from `basic-policing`, option D with one change):
    1. no stalling;
    2. no question to the user in prose;
    3. no question of the user's left unanswered through the API (`scripts/question`);
    4. a need ends in `report ask`;
    5. chat text is a few words ("waiting for <decision>");
    6. all reports are attached to the dashboard, never only named in a message;
    7. what the agent changed is in the cooperation log.
  - "Basic policing is non-negotiable even when it takes longer than the set time ranges": every tier runs it, and it blocks however long the budget has run.
  - The budget is how long the hook keeps sending one turn back for the deeper checks (report quality, follow-up decisions). Once it is spent, only basic policing can still block. Over 30 minutes it never runs out. This answers how a firm hook ends.
  - Tier, model and budget are chosen in code, not by a judge.
  - **Built (2026-12-14):** `scripts/hooks/tier.ts`. The checks have levels (basic: unanswered, needs; quick: one-decision, screenshots; deep: insight). The `deep-asked` check (Haiku, run only when the user said something new) switches the deepest tier on; it reads the user's typed lines and their dashboard answers. The budget counts from the turn's first stop. State per session in `stop-hook/<session>.json` of the checkout's folder.
  - **No single `rules/stop.md`** (user: "I don't want a single rules/stop.md prompt, I want multiple simple prompts running in parallel. Each one for each aspect of analysis."). It becomes a folder, `rules/stop/`, with one short prompt file per aspect: `stalling.md`, `prose-questions.md`, `unanswered.md`, `report-ask.md`, `chat-length.md`, `reports-attached.md`, `coop-read.md`, `coop-write.md` (basic), and `reports.md`, `decisions.md`, `pace.md`, `follow-ups.md`, `one-decision.md`, `skill-activation.md`, `ports.md` (deep). `one-decision.md` exists today as the stop.md rule "One decision per report" (user: "If you want user to make 2 decisions, prepare 2 reports and show them one by one"). Each holds its rule, its BAD/GOOD examples and its `Refusal:` line; the prompts gear edits each one.
  - **One judge per aspect, in parallel** (user: "make the hook multithreaded: each aspect of policing gets a separate AI with all the info necessary"). Each check (stalling, prose questions, unanswered questions, `report ask`, chat length, reports attached, cooperation log read and written, and each deep check) is its own model call, run at the same time. Each aspect is isolated in a prompt of its own (user: "each aspect of the hook should be isolated to a separate prompt with the data it needs"): one rules file per aspect, and only the data that aspect needs. For example, the transcript tail for stalling and chat length; the user's words and the answers for unanswered questions; the artifacts with their `report.md` for reports; the cooperation log and the turn's commands for the log checks. The hook blocks with every refusal that came back.
- **The rule for the whole skill** (user on `artifacts-section`: "Usage examples with few clarifications. I want all rules to migrate to BAD/GOOD pairs in the corresponding prompts of the hook. This is general skill feedback, not only for this particular aspect."):
  - a section of SKILL.md is usage examples of its CLI, each usage once, with a few clarifications;
  - **every rule** leaves the skill and becomes BAD/GOOD pairs in the hook prompt of its aspect (`rules/stop/<aspect>.md`), e.g. the 22 report rules become pairs in `reports.md`, the cooperation rules in `coop-read.md` / `coop-write.md`;
  - prohibitions are rules too: they move as BAD/GOOD pairs, except "standard prompt tools are prohibited", which the user asked to keep in the Decisions section.
- **Moved (user, 2026-12-14): "we are requesting user attention before the end hook can give feedback".** The report checks (one decision, real screenshots, report rules, insight) run in `report ask` before the question reaches the user (`report-check.ts`); the stop hook keeps the turn checks. The levels, the budget and the `deep-asked` switch are gone: Haiku right after the user spoke, Opus after.
- **Built (2026-12-14): the split.** `rules/stop/` holds unanswered, needs, one-decision, screenshots, insight and deep-asked; each is its own prompt (`STOP_PROMPT_IDS`), opened from a gear bottom right under a checkout's terminals, which lists the ask hook and every stop check. The checks see the user's dashboard answers, the time of each question and answer, and which reports are already answered. The installer takes hook and check files from their folders at install time.
- **Hook aspect `rules/stop/insight.md`: reports you can pick from** (user, 2026-12-14, after code-verdict: "I want the reports to be insightful"; "the main thing is the hook should be creative about what sections to add. Extra screenshots, reproduction steps, something that would resolve user's confusion without making them read a book"). The judge finds a report the user could not pick from (told by its code, not by what each option changes for them), and names the section that would resolve it: a screenshot of what each option shows, steps to see the problem, a measurement. It never asks for more prose.
- **Done: "Real screenshots" stop rule** (user picked B on `mockup-rule`): a choice about a screen shows each option as a screenshot; its BAD/GOOD pair is the text view of a report (`report text`, the same `report.md` the hooks read). In `rules/stop/reports.md` after the split.
- **BAD/GOOD pairs are human readable** (user: "make GOOD/BAD rules human readable. No [], convenient \n's"): plain sentences, no JSON, a line break where a sentence or a quoted output ends; extra lines indented. Done in `rules/stop.md`, `rules/ask.md` and the CLAUDE.md template.
- **Exception: deep-review keeps its rules** (see its row below); the whole-skill rule applies to superpowers. The TODO and Cooperation log steps above keep a line of when and bans: by this rule, those also become BAD/GOOD pairs.
- **Compression steps decided** (each a report of real edits; applied when the part it depends on is built):

  | Step | Report | Decision | Depends on |
  |---|---|---|---|
  | Pace text | `pace-to-hook` | out of SKILL.md (212 words); the stop hook's tiers handle it | stop hook tiers |
  | Status section | `status-section` | gone (317 words), with every `status ask` / `status set` in the skill; `report ask` turns the row red | parts 1 and 2 |
  | Decisions section | `decisions-section` | user: "Just examples of all usage options of the CLI and a mention that standard prompt tools are prohibited." The section is the `report ask` examples, each flag shown once, plus one line: AskUserQuestion and other standard prompt tools are prohibited. The judgement rules (new rounds, confusion, rush, wording) go to the stop hook's deep check | **applied 2026-12-14** (uncommitted): SKILL.md, the ask hook (refuses every AskUserQuestion), stop.md refusals, deep-review and suggest-improvements now say `report ask`. Ships with the restart that brings `report ask` live |
  | Cooperation log section | `coop-section` | user: "API usage examples + short imperative when to read and write". The `coop` examples (`log`, `read`, `read 200`, `monitor`, `path`), then two short imperatives: when to read (start; before a server, a restart or a port; before answering about the others; when something is weird) and when to write (your plan before editing, every PID, every change of task). Reading the log is also basic policing on every turn (user: "reading coop logs should be policed as well"). The recap lines at the end of every message go | stop hook tiers |
  | TODO list section | `todo-section` | picked B: the six `todo` examples, one line of when (`show` at start, `done` at once, `--user` when the user said so), one line of bans (a question or a pick as an item; adding back what the user removed). 523 → 142 words. The perf-optimization steps stay only in the judge's prompt (`prompts.ts`, line 185) | none |
  | Artifacts section | `artifacts-section` | usage examples of `artifact` and `report` with a few clarifications (≈260 words from 2,355); the 22 report rules become BAD/GOOD pairs in `rules/stop/reports.md` | the stop folder split |
  | Questions section | `questions-section` | picked B: the `question answer` / `list` example and one line (the user's own words, one question per call, Markdown), 249 → 76 words; five BAD/GOOD pairs in `rules/stop/unanswered.md` (find-out request is a question; question-worded order is not; two questions two answers; a question in place of a prompt answer; an answer says how it knows) | the stop folder split |
  | Terminals section | `terminals-section` | kept as it is (83 words), user picked A | — |
  | Ports section | `ports-section` | C plus an imperative: when to use it, the three `ports` commands, give the URL `ports list` prints, and *forward every port a server you start serves*. More in part 7 | part 7 |
  | Code review section | `code-review-section` | gone (126 words). User: "Activation of the skill should be judged entirely by the hook." A hook aspect `rules/stop/skill-activation.md` judges whether the turn should have loaded deep-review (and sends it back to load it) | the stop folder split |
  | Ideas section | `ideas-section` | C: one line pointing to suggest-improvements; the hook judges when. Also (user): "leave a pointer for deep review, 'when user asks to explain a change'", so the skill keeps one line: deep-review, when the user asks to explain a change. This replaces "gone" for Code review | the stop folder split |
  | What the dashboard does | `dashboard-section` | C: only "Throwaway checkouts": the `ignored-by-dashboard` line and its two examples (234 → 29 words) | none |
  | deep-review skill | `deep-review-rules` | its rules stay in the skill (user: "Rules live in the skill."). The hook thinks critically about two things: (1) when the skill should be applied (`skill-activation.md`); (2) whether the attached sections really explain the change well (`reports.md`) | the stop folder split |
  | suggest-improvements skill | `suggest-skill` | like deep-review (user picked A): its rules stay in the skill; the hook judges when it applies and whether each idea's report proves it | the stop folder split |

- Size today, measured with `wc -w`: SKILL.md 7,254 words; deep-review 2,659; suggest-improvements 1,114; rules/stop.md 453; rules/ask.md 427.
- A new rule in `rules/stop.md` also needs its answer field in `stop-prompt.ts` and its check in `stop-hook.ts`.

### 6. Decisions button (item 6)

The red "requires action" button becomes **Decisions**. It opens a table: one short sentence per pending decision, and its report with the Pick button built in.

- **Decided — where a report opens** (user picked A on `decisions-table`): a row opens the report as a page of its own on the artifacts port, as artifacts open today, with Pick and Next on it. Back returns to the table.

- **Decided — the order** (user on `next-order`: "With most recent user interactions first."): Next and the Decisions table list the checkouts the user last touched first. A touch is a moment the dashboard already records as `active`: typing in a checkout's terminal, opening its terminals dialog or one of its artifacts, or a pick. Within one checkout, the questions come in the order they were asked.
- **Decided — the page right after a pick** (user on `after-pick`: "A. Loading spinner, next is a click."): it stays on the same report with a loading spinner until this checkout's next question arrives over SSE and replaces it. Moving to another checkout is always a click on **Next**, never automatic. This replaces "opens the next report automatically" in item 6.
- Any pick counts as an answer, recommended or not; text instead of a pick too (part 3).

### 7. Ports overhaul (from the Ports step)

**Not built. Paused (user, 2026-12-14): "we are stabilizing what we have".** A half-built ports stop check was reverted.

User on `ports-section`: "C + imperative to open ports + a special hook policing … (Yeah a total overhaul of the system)".

- **Hook aspect `rules/stop/ports.md`.** A message that names an internal URL (`localhost:<port>`, a host's own port) fails unless that port is forwarded. When a forwarded port's server is down, the hook tells the agent to close it. Ports the user opened are never touched.
- **Report CLI: machine-aware URLs.** A report names a URL by its port through the report CLI, not as fixed text. The page shows each machine's own URL for it: the port the dashboard forwarded there.
- **Busy ports.** When the local port is taken, forwarding picks another one by itself. Reports adjust to the new port without being rebuilt.
- Open: how a report learns the current port of each machine (read at page load from the dashboard, or a patch over SSE), and how "opened by the user" is recorded.

## Where the work lands (from reading the code; to be checked when building)

| Part | Files |
|---|---|
| 1. Status | `terminal-activity.ts` (clocks: 15 min promptless, 30 min frozen), `deep-judge.ts` (split: stall check for checkouts with terminals, deep judge for those without), `github-service.ts` (`deepen` triggers), `checkout-status.ts`, row renderers (red only when the user is needed) |
| 2. Ask API | `scripts/report` (`ask`: attach, wait, print the pick), the report's answer file in the checkout's folder, `server/data/artifacts.ts` (pending or closed), `ask-hook.ts` (moves to `report ask` or goes), `rules/ask.md` |
| 3. Report page | the report's HTML: Pick button, a text box per option card, one free text box, spinner, Next; a POST route on the dashboard port for the pick (`requireOwnPage()`); SSE for the next question |
| 4. Terminals in reports | the report page's first section: all terminals live, the asker's with a green border, one fold state, stall reports always open; `<tmux-term>` on the artifacts origin is new and needs the same proof as any third `public/` file |
| 5. Skill and hooks | `SKILL.md`, `rules/stop.md`, `stop-prompt.ts`, `stop-hook.ts` (four tiers, budget, basic policing), `claude.ts` (`askJson` takes a model) |
| 6. Decisions | the require-action button becomes Decisions: a table ordered by the user's latest touch, rows open reports as pages |
| 7. Ports | `port-forwards.ts` (pick a free port when busy, record who opened it), `scripts/ports`, `scripts/report` (a URL section by port), the report page (per-machine URL), `rules/stop/ports.md` |

## TODO

- [ ] **Fix the text quartets.** The user, on `closed-question` ("Three reports nobody waits on, opened from the artifacts list"): "something is seriously fucked up in quartets". Suggest improvements through the suggest-improvements skill: each one built, shown on a real quartet, asked one at a time. Causes to test (guesses, none verified yet):
  - four columns of prose side by side are a wall of text, the opposite of "show drawings";
  - every line starts with the same label ("Answered (A at 10:42): …"), so the columns look alike and the difference hides mid-sentence;
  - arrows from one label cross all four columns and the other label's arrows;
  - the section title ("Three reports nobody waits on…") describes a scenario the columns only half follow;
  - a decision about a screen (a page, a button) is drawn as typed text instead of a built screen, against the skill's own "words that show on a screen are a screen" rule.
