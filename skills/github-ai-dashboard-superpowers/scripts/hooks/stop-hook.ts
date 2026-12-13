// stop-hook.ts — the Stop hook: before a turn ends, Opus judges it by
// rules/stop.md, from what the checkout holds (context.ts). The turn does not
// end while a rule is broken; each refusal says what to run.
//
// "Unanswered questions" is checked at EVERY stop: it cannot loop, since an
// answer lands among the artifacts and the next check passes. "Needs the user"
// judges wording, so a second refusal of it could go on forever: once the hook
// sent the agent back, it is judged again only after the user spoke.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { askJson } from './claude.ts';
import { loadContext, readTranscript, type HookInput } from './context.ts';
import { judgePrompt, turnText, type Verdict } from './stop-prompt.ts';
import { readRules, refusal, rule } from './rules.ts';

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
const judgeNeeds = !input.stop_hook_active || readTranscript(input.transcript_path).heard;

const rules = readRules('stop');
const UNANSWERED = rule(rules, 'Unanswered questions');
const NEEDS = rule(rules, 'Needs the user');

const verdict = judge(judgePrompt(rules.text, turnText(context)));
const unanswered = verdict.unanswered.filter(Boolean);
const needs = judgeNeeds ? verdict.needs.trim() : '';
const SCRIPTS = join(dirname(new URL(import.meta.url).pathname), '..');
const reasons = [
  ...(unanswered.length ? [refusal(UNANSWERED, {
    commands: unanswered.map((question) => `sh ${SCRIPTS}/question answer ${JSON.stringify(question)} - <<'EOF'\n<your whole answer: what, why, and how you know>\nEOF`).join('\n\n'),
  })] : []),
  ...(needs ? [refusal(NEEDS, { needs })] : []),
];
if (reasons.length) process.stdout.write(JSON.stringify({ decision: 'block', reason: reasons.join('\n\n') }));

/** Opus's verdict on the turn. */
function judge(prompt: string): Verdict {
  const parsed = askJson(prompt, 'You check one AI agent turn.');
  return { unanswered: (parsed.unanswered as string[] | undefined) ?? [], needs: String(parsed.needs ?? '') };
}
