// stop-hook.ts — the Stop hook: before a turn ends, each `stop` check of
// checks.ts (CHECKS) judges it by its own rules/stop/<check>.md, with only
// the data it reads from what the checkout holds (context.ts), all at once. The
// turn does not end while a check finds something; each refusal says what to run.
//
// "Unanswered questions" is checked at EVERY stop: it cannot loop, since an
// answer lands among the artifacts and the next check passes. "Needs the user"
// judges wording, so a second refusal of it could go on forever: once the hook
// sent the agent back, it is judged again only after the user spoke.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { askJson } from './claude.ts';
import { loadContext, readTranscript, type HookInput } from './context.ts';
import { CHECKS, judgePrompt, turnText, type CheckName } from './checks.ts';
import { newWords, open, readQuestions, writeQuestions } from './questions.ts';
import { readCheck, refusal } from './rules.ts';
import { lastSpoke, modelFor } from './tier.ts';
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

const SCRIPTS = join(dirname(new URL(import.meta.url).pathname), '..');
/** What a refusal's {placeholders} take, from what its check found. */
const fill: Partial<Record<CheckName, (found: string[]) => Record<string, string>>> = {
  unanswered: (found) => ({
    commands: found.map((question) => `sh ${SCRIPTS}/question answer ${JSON.stringify(question)} - <<'EOF'\n<your whole answer: what, why, and how you know>\nEOF`).join('\n\n'),
  }),
  needs: (found) => ({ needs: found.join('; ') }),
};

const turn = context;
/** What one check finds in this turn, asked of `model`. */
async function judge(name: CheckName, model: 'haiku' | 'opus'): Promise<string[]> {
  // Opus always: it reads only the new words, so it is as fast as Haiku here (5.4-5.9 s against 4.9 s), and Haiku listed a
  // plain sentence of the user's as a question in 1 of 2 runs (2026-12-15).
  if (name === 'unanswered') return unanswered('opus');
  const parsed = await askJson(model, judgePrompt(name, readCheck(name).says, turnText(turn, CHECKS[name].reads)), 'You check one AI agent turn.');
  return ((parsed.found as string[] | undefined) ?? []).map((one) => String(one).trim()).filter(Boolean);
}

/**
 * The questions still open (questions.ts). The judge reads only the user's words since it last ran, and
 * puts their questions on the list, each with the answer that answers it; no new words, no call.
 */
async function unanswered(model: 'opus'): Promise<string[]> {
  const list = readQuestions(turn);
  const words = newWords(turn, list.seen);
  if (words.length) {
    const parsed = await askJson(model, judgePrompt('unanswered', readCheck('unanswered').says, turnText(turn, CHECKS.unanswered.reads)), 'You check one AI agent turn.');
    for (const one of (parsed.found as { question?: unknown; answeredBy?: unknown }[] | undefined) ?? []) {
      const text = String(one.question ?? '').trim();
      if (text) list.questions.push({ text, at: Date.now(), answeredBy: typeof one.answeredBy === 'string' && one.answeredBy.trim() ? one.answeredBy.trim() : null });
    }
    list.seen = words.at(-1)!.at;
    writeQuestions(turn, list);
  }
  return open(turn, list).map((q) => q.text);
}

const model = modelFor(Date.now() - lastSpoke(turn));
// 'Gave up' judges a refused report: with none since the last `report ask`, there is nothing to judge, and no call.
const refused = / NOT asked: /.test(context.reportAttempt?.answer ?? '');
const names = (Object.keys(CHECKS) as CheckName[]).filter((name) => CHECKS[name].level === 'stop' && (name !== 'needs' || judgeNeeds) && (name !== 'gave-up' || refused));
const found = await Promise.all(names.map(async (name) => ({ name, found: await judge(name, model) })));
const reasons = found.filter(({ found: what }) => what.length)
  .map(({ name, found: what }) => refusal(readCheck(name), fill[name]?.(what) ?? { found: what.join('; ') }));
// Checked in code, no judge: a `report ask` sent off with `&` waits for a pick nobody will tell the agent of
// (2026-12-15: the user answered, and the agent never heard it).
const untracked = readTranscript(input.transcript_path).untracked;
if (untracked.length) reasons.push(`You started \`report ask\` for ${untracked.join(', ')} with \`&\` inside a command: when the user picks, nothing tells you. Kill that ask (\`pkill -f "report ask --report <name>"\`), read the artifact's \`answer\` file in case the pick is already in, and if it is not, run the ask again as its own Bash call with run_in_background: true.`);
// The status line hears it: a turn sent back goes on, one let through is over (turn-state.ts).
writeTurnState(input, reasons.length ? 'working' : 'ended');
if (reasons.length) process.stdout.write(JSON.stringify({ decision: 'block', reason: reasons.join('\n\n') }));
