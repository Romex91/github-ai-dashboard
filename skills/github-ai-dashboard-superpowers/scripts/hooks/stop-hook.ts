// stop-hook.ts — the Stop hook: before a turn ends, each `stop` check of
// checks.ts (CHECKS) judges it by its own rules/stop/<check>.md, with only
// the data it reads from what the checkout holds (context.ts), all at once. The
// turn does not end while a check finds something; each refusal says what to run.
//
// Unanswered questions are checked in code at EVERY stop: it cannot loop, since an
// answer lands among the artifacts and the next check passes. "Needs the user"
// judges wording, so a second refusal of it could go on forever: once the hook
// sent the agent back, it is judged again only after the user spoke.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { askJson } from './claude.ts';
import { lastSpoke, linkOf, loadContext, readTranscript, type HookInput } from './context.ts';
import { CHECKS, judgePrompt, turnText, type CheckName } from './checks.ts';
import { awaitListing, chatQuestions, listingErrors, listQuestions, open, pickedWords, readQuestions, writeQuestions } from './questions.ts';
import { readCheck, refusal } from './rules.ts';
import { writeTurnState } from './turn-state.ts';

// The claude this hook runs reads the same settings: it must not judge itself.
if (process.env.GHD_STOP_HOOK) process.exit(0);
const input: HookInput = JSON.parse(readFileSync(0, 'utf8'));
let context = loadContext(input);
if (!context) process.exit(0);

// The hook can start before Claude Code wrote the turn's last text: read again until it is there, at most 2 s.
for (let waited = 0; !readTranscript(input.transcript_path).ended && waited < 2000; waited += 100) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
}
context = loadContext(input)!;
// A `report ask` still waiting is the need, asked: the turn may end on it.
const judgeNeeds = (!input.stop_hook_active || readTranscript(input.transcript_path).heard) && !context.artifacts.some((a) => a.waiting);

// A question as one shell word, its line breaks kept: JSON's "\n" stays two characters inside shell quotes, so the answer
// was titled with them, never matched the question, and the hook asked for it again at every stop (2026-12-15).
const shellQuote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;
const SCRIPTS = join(dirname(new URL(import.meta.url).pathname), '..');
/** What a refusal's {placeholders} take, from what its check found. */
const fill: Partial<Record<CheckName, (found: string[]) => Record<string, string>>> = {
  // Each finding is its own refusal (the Refusal: lines of its rule's BAD examples): one a line.
  needs: (found) => ({ found: found.join('\n') }),
  stalling: (found) => ({ found: found.join('\n') }),
  // Each finding is its own fix (the found: lines of its rule's BAD examples): one a line.
  'reports-attached': (found) => ({ found: found.join('\n') }),
  // One line per action, in the user's words (2026-12-15).
  'gave-up': ([report]) => ({ report: report! }),
  'coop-write': (found) => ({ found: found.map((action) => `${action.replace(/\.?$/, '.')} I think it should be logged with \`coop log <your name> "…"\`.`).join('\n') }),
};

const turn = context;
/** What one check finds in this turn. */
async function judge(name: CheckName): Promise<string[]> {
  const parsed = await askJson(judgePrompt(name, readCheck(name).says, turnText(turn, CHECKS[name].reads)), 'You check one AI agent turn.', `stop ${name}`);
  // Gave-up answers yes or no; the report is the one `report ask` refused last.
  if (name === 'gave-up') return parsed.gave_up === true ? [/^(\S+): NOT asked: /m.exec(turn.reportAttempt?.answer ?? '')?.[1] ?? 'your report'] : [];
  // Coop-write answers files and commands; the words are code's, a long command cut short.
  if (name === 'coop-write') {
    const short = (command: string) => (command.length > 120 ? `${command.slice(0, 120)}…` : command);
    return [...((parsed.edited as unknown[] | undefined) ?? []).map((file) => `You edited ${String(file)}`), ...((parsed.ran as unknown[] | undefined) ?? []).map((command) => `You ran \`${short(String(command))}\``)];
  }
  // A finding with its words and its fix as fields (stalling's answers) is one line, as the Refusal: lines show it.
  return ((parsed.found as unknown[] | undefined) ?? []).map((one) => (typeof one === 'object' && one ? `"${(one as { words: string }).words}": ${(one as { fix: string }).fix}` : String(one)).trim()).filter(Boolean);
}

/**
 * The questions still open (questions.ts), by code. Typed words were listed on their prompt (prompt-questions.ts):
 * wait for that list. Words picked on a report or in the prompt tool never come as a prompt: they are listed here.
 */
async function unanswered(): Promise<string[]> {
  awaitListing(turn, 120_000);
  const before = readQuestions(turn);
  const picked = pickedWords(turn, before.seen);
  // Typed in a report's chat: on the list as it is, no judge (chatQuestions).
  const chats = chatQuestions(turn, before.seen);
  await listQuestions(turn, picked, 'stop picked questions');
  const list = readQuestions(turn);
  for (const one of chats) list.questions.push({ text: one.text, at: Date.now(), typed: one.at });
  list.seen = Math.max(list.seen, ...picked.map((one) => one.at), ...chats.map((one) => one.at));
  writeQuestions(turn, list);
  return open(turn, list).map((q) => q.text);
}

// 'Gave up' judges a refused report: with none since the last `report ask`, there is nothing to judge, and no call.
const refused = / NOT asked: /.test(context.reportAttempt?.answer ?? '');
// 'Cooperation log written' judges what the agent did since it last logged: with nothing done, no call.
const names = (Object.keys(CHECKS) as CheckName[]).filter((name) => CHECKS[name].level === 'stop' && (name !== 'needs' || judgeNeeds) && (name !== 'gave-up' || refused) && (name !== 'coop-write' || context.unlogged.length > 0));
const [still, found] = await Promise.all([unanswered(), Promise.all(names.map(async (name) => ({ name, found: await judge(name) })))]);
const reasons = found.filter(({ found: what }) => what.length)
  .map(({ name, found: what }) => refusal(readCheck(name), fill[name]?.(what) ?? { found: what.join('; ') }));
// Checked in code, no judge: each question on the list with no answer under its words since it was asked (questions.ts).
if (still.length) {
  reasons.unshift(`These questions of the user are not answered yet:\n${still.map((question) => `- ${question}`).join('\n')}\n\nAnswer each with \`question answer\`. Otherwise the user will not see the answer.\n\n${still.map((question) => `sh ${SCRIPTS}/question answer ${shellQuote(question)} - <<'EOF'\n<your whole answer: what, why, and how you know>\nEOF`).join('\n\n')}`);
}
// A listing that failed on a prompt (prompt-questions.ts): its questions are not on the list. Shown once.
const failed = existsSync(listingErrors(turn)) ? readFileSync(listingErrors(turn), 'utf8').trim() : '';
rmSync(listingErrors(turn), { force: true });
if (failed) reasons.push(`Listing the user's questions from their prompt failed, so some may be missing from the list: tell the user, with this:\n${failed}`);
// Checked in code, no judge: the message ends with a link to everything attached since the user last spoke and to every
// decision still waiting, each the dashboard's own (scripts/artifact url), so a VS Code terminal opens it with a click too.
// Not an answer to the user's question: the Questions column shows it, and its link is the agent's to give or not.
const links = context.artifacts.filter((a) => a.kind !== 'answer' && (Date.parse(a.created) >= lastSpoke(turn) || a.waiting))
  .map((a) => ({ title: a.title, url: linkOf(a.id, input.cwd) }));
if (links.some((link) => !context.lastMessage.includes(link.url))) {
  reasons.push(`Add links to the end of the message when attaching artifacts:\n\nLinks:\n${links.map((link) => `- ${link.title}: ${link.url}`).join('\n')}`);
}
// Checked in code, no judge: a reply the user typed in an answer's thread on the dashboard, with no answer to that
// question since. Answering it again is the next version of the same answer, so the thread goes on.
const answers = context.artifacts.filter((a) => a.kind === 'answer');
for (const question of new Set(answers.map((a) => a.title))) {
  const versions = answers.filter((a) => a.title === question);
  const newest = Math.max(...versions.map((a) => Date.parse(a.created)));
  const unread = versions.flatMap((a) => a.replies ?? []).filter((reply) => reply.at > newest);
  if (unread.length) reasons.push(`The user replied on the dashboard to your answer to "${question}":\n\n${unread.map((reply) => reply.text).join('\n\n')}\n\nAnswer it in the same thread: \`sh ${join(SCRIPTS, 'question')} answer ${shellQuote(question)} -\` with the answer piped in.`);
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
  reasons.push(`Start \`sh ${join(SCRIPTS, 'updates')} wait\` with run_in_background: true.`);
}
// The status line hears it: a turn sent back goes on, one let through is over (turn-state.ts).
writeTurnState(input, reasons.length ? 'working' : 'ended');
if (reasons.length) process.stdout.write(JSON.stringify({ decision: 'block', reason: reasons.join('\n\n') }));
