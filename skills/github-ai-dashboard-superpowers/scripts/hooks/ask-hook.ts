// ask-hook.ts — the PreToolUse hook on AskUserQuestion: rules/ask.md, held
// by the harness instead of by memory. In a dashboard checkout a built-in
// prompt is refused: the user answers on the dashboard, through `report ask`.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadContext, type HookInput } from './context.ts';
import { readRules, refusal, rule } from './rules.ts';

const input: HookInput = JSON.parse(readFileSync(0, 'utf8'));
const context = loadContext(input);
if (!context) process.exit(0);

const SCRIPTS = join(dirname(new URL(import.meta.url).pathname), '..');
process.stdout.write(JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: refusal(rule(readRules('ask'), 'Prompt tools are prohibited'), { skill: SCRIPTS }),
  },
}));
