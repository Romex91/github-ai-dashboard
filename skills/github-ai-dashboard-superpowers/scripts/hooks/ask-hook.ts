// ask-hook.ts — the PreToolUse hook on AskUserQuestion: rules/ask.md, held
// by the harness instead of by memory. The first rule a question breaks
// refuses it, with that rule's refusal.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { askJson } from './claude.ts';
import { loadContext, type HookInput } from './context.ts';
import { readRules, refusal, rule } from './rules.ts';

const input: HookInput = JSON.parse(readFileSync(0, 'utf8'));
const context = loadContext(input);
if (!context) process.exit(0);

const rules = readRules('ask');
const SCRIPTS = join(dirname(new URL(import.meta.url).pathname), '..');
const deny = (heading: string, values: Record<string, string> = {}): never => {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusal(rule(rules, heading), { skill: SCRIPTS, ...values }) },
  }));
  process.exit(0);
};

const [question, ...more] = input.tool_input?.questions ?? [];
if (!question || more.length) deny('One question per call');
const [, name = ''] = /^Report ([A-Za-z0-9._-]+)\.html\./.exec(question!.question) ?? deny('The question names its report');
const file = `${name}.html`;

const at = (iso: string): number => Date.parse(iso);
const attached = Math.max(0, ...context.artifacts.filter((a) => a.file === file).map((a) => at(a.created)));
const answered = Math.max(0, ...context.artifacts.filter((a) => a.kind === 'answer').map((a) => at(a.created)));
if (!attached) deny('The report is attached', { file, name });

// This session's previous question, kept in the checkout's dashboard folder.
interface Asked { at: number; question: string }
const askedPath = join(context.dir, 'asked', input.session_id.replace(/[^A-Za-z0-9_-]/g, '_'));
const previous: Asked | null = existsSync(askedPath) ? JSON.parse(readFileSync(askedPath, 'utf8')) : null;
if (previous && attached <= previous.at && answered <= previous.at) {
  // Nothing new on the dashboard: what the user said since decides.
  const since = context.said.filter((one) => one.at > previous.at);
  const words = since.map((one) => (one.how === 'typed' ? `typed: ${one.text}` : `answered "${one.asked}": ${one.text}`)).join('\n');
  const ONE = rule(rules, 'One question at a time');
  const again = since.length > 0 && askJson(
    `${ONE.says}\n\n---\n\nThe agent's previous question:\n${previous.question}\n\nWhat the user said since:\n${words}\n\nThe agent now asks:\n${question!.question}\n\n`
      + 'Answer {"again": true} when the user\'s words ask for this question again as it is, {"again": false} otherwise.',
    'You check one question an AI agent is about to ask its user.',
  ).again === true;
  if (!again) deny('One question at a time', { file, name, said: words || 'nothing' });
}
mkdirSync(dirname(askedPath), { recursive: true });
writeFileSync(askedPath, JSON.stringify({ at: Date.now(), question: question!.question } satisfies Asked));
