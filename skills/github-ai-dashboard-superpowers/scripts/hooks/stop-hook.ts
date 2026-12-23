// stop-hook.ts — the Stop hook: before a turn ends, the `stop` checks of
// checks.ts judge it by their rules/stop/<check>.md, with only the data they
// read from what the checkout holds (context.ts): the TURN_CHECKS in one call,
// the cooperation log in another, at the same time. The
// turn does not end while a check finds something; each refusal says what to run.
//
// Exact answers are published at every stop. Only questions still pending block the turn. "Needs the user"
// judges wording, so a second refusal of it could go on forever: once the hook
// sent the agent back, it is judged again only after the user spoke.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { askJson } from './claude.ts';
import { lastSpoke, linkOf, loadContext, readTranscript, type HookInput } from './context.ts';
import { CHECKS, judgePrompt, TURN_CHECKS, TURN_SCHEMA, turnPrompt, turnText, type CheckName } from './checks.ts';
import { pendingQuestions, publishAnswers, responseFormat } from './questions.ts';
import { readCheck, refusal } from './rules.ts';
import { writeTurnState } from './turn-state.ts';

// The claude this hook runs reads the same settings: it must not judge itself.
if (process.env.GHD_STOP_HOOK) process.exit(0);
const input: HookInput = JSON.parse(readFileSync(0, 'utf8'));
let context = loadContext(input);
if (!context) process.exit(0);

// The hook can start before Claude Code wrote the turn's last text: read again until it is there, at most 2 s.
for (let waited = 0; input.last_assistant_message === undefined && !readTranscript(input.transcript_path).ended && waited < 2000; waited += 100) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
}
context = loadContext(input)!;
const transcript = readTranscript(input.transcript_path);
const pending = pendingQuestions(context);
const response = input.last_assistant_message ?? transcript.lastMessage;
const responseAt = response.trim() === transcript.lastMessage ? transcript.lastMessageAt : 0;
const done = publishAnswers({ ...context, name: context.terminal }, input.cwd, response,
  pending.filter(q => !responseAt || q.at <= responseAt));
const unanswered = pending.filter(q => !done.has(q.id));
if (unanswered.length) {
  writeTurnState(input, 'working');
  process.stdout.write(JSON.stringify({ decision: 'block', reason: responseFormat(unanswered) }));
  process.exit(0);
}
// A `report ask` still waiting is the need, asked: the turn may end on it.
const judgeNeeds = (!input.stop_hook_active || readTranscript(input.transcript_path).heard) && !context.artifacts.some((a) => a.waiting);

const SCRIPTS = join(dirname(new URL(import.meta.url).pathname), '..');
/** What a refusal's {placeholders} take, from what its check found. */
const fill: Partial<Record<CheckName, (found: string[]) => Record<string, string>>> = {
  // Each finding is its own refusal (the Refusal: lines of its rule's BAD examples): one a line.
  needs: (found) => ({ found: found.join('\n') }),
  stalling: (found) => ({ found: found.join('\n') }),
  // Each finding is its own fix (the found: lines of its rule's BAD examples): one a line.
  'reports-attached': (found) => ({ found: found.join('\n') }),
  // One line per action, in the user's words (2026-12-15).
  'coop-write': (found) => ({ found: found.map((action) => `${action.replace(/\.?$/, '.')} I think it should be logged with \`coop log <your name> "…"\`.`).join('\n') }),
};

const turn = context;
const SYSTEM = 'You check one AI agent turn.';
/** What the checks of the one call find in this turn, each under its key: its words and its fix are one line, as the Refusal: lines show it. */
async function judgeTurn(): Promise<{ name: CheckName; found: string[] }[]> {
  const reads = [...new Set(TURN_CHECKS.flatMap((name) => CHECKS[name].reads))];
  const parsed = await askJson(turnPrompt((name) => readCheck(name).says, turnText(turn, reads)), SYSTEM, 'stop turn', { schema: TURN_SCHEMA }) as Record<string, { words: string; fix: string }[]>;
  return TURN_CHECKS.filter((name) => name !== 'needs' || judgeNeeds).map((name) => ({ name,
    found: parsed[CHECKS[name].key]!.map(({ words, fix }) => `${words.includes('`') ? words : `"${words}"`}: ${fix}`) }));
}

/** Coop-write answers files and commands; the words are code's, a long command cut short. */
async function judgeLog(): Promise<{ name: CheckName; found: string[] }[]> {
  const parsed = await askJson(judgePrompt('coop-write', readCheck('coop-write').says, turnText(turn, CHECKS['coop-write'].reads)), SYSTEM, 'stop coop-write');
  const short = (command: string) => (command.length > 120 ? `${command.slice(0, 120)}…` : command);
  return [{ name: 'coop-write', found: [...((parsed.edited as unknown[] | undefined) ?? []).map((file) => `You edited ${String(file)}`), ...((parsed.ran as unknown[] | undefined) ?? []).map((command) => `You ran \`${short(String(command))}\``)] }];
}

// 'Cooperation log written' judges what the agent did since it last logged: with nothing done, no call.
const found = (await Promise.all([judgeTurn(), ...(context.unlogged.length > 0 ? [judgeLog()] : [])])).flat();
const reasons = found.filter(({ found: what }) => what.length)
  .map(({ name, found: what }) => refusal(readCheck(name), fill[name]?.(what) ?? { found: what.join('; ') }));
// Checked in code, no judge: the message ends with a link to everything attached since the user last spoke and to every
// decision still waiting, each the dashboard's own (scripts/artifact url), so a VS Code terminal opens it with a click too.
// Not an answer to the user's question: the Questions column shows it, and its link is the agent's to give or not.
const links = context.artifacts.filter((a) => a.kind !== 'answer' && (Date.parse(a.created) >= lastSpoke(turn) || a.waiting))
  .map((a) => ({ title: a.title, url: linkOf(a.id, input.cwd) }));
if (links.some((link) => !context.lastMessage.includes(link.url))) {
  reasons.push(`Add links to the end of the message when attaching artifacts:\n\nLinks:\n${links.map((link) => `- ${link.title}: ${link.url}`).join('\n')}`);
}
// Checked in code, no judge: an idle agent hears of the user's replies only when its
// own `updates wait`, running in the background, ends (Claude Code starts a turn then; no hook fires in an idle
// session). Its pid is in `updates/<terminal>` while it runs.
const waiting = join(context.dir, 'updates', context.terminalId.replace(/[^A-Za-z0-9@_-]/g, '_'));
const pid = existsSync(waiting) ? readFileSync(waiting, 'utf8').trim() : '';
if (context.waitSentOff) {
  // Alive, so the pid check passes, but a process sent off with `&` ends without waking the agent (the user, 2026-12-15).
  reasons.push(`\`updates wait\` was started with \`&\`: its end never wakes you. Stop it (\`pkill -f "scripts/updates wait"\`), then start \`sh ${join(SCRIPTS, 'updates')} wait\` with run_in_background: true.`);
} else if (!pid || spawnSync('kill', ['-0', pid]).status !== 0) {
  reasons.push(`Before stopping, make sure you run \`sh ${join(SCRIPTS, 'updates')} wait\` with run_in_background: true`);
}
// The status line hears it: a turn sent back goes on, one let through is over (turn-state.ts).
writeTurnState(input, reasons.length ? 'working' : 'ended');
if (reasons.length) process.stdout.write(JSON.stringify({ decision: 'block', reason: reasons.join('\n\n') }));
