// notices.ts — the hook on UserPromptSubmit and PostToolUse: what reached this terminal's agent from outside since it
// last heard, each in a few lines with what to do. Other agents' new lines in the cooperation log (`coop notice`,
// which points to `coop new`), and the user's replies in the threads of its answers on the dashboard (`question
// notice`). Each script remembers what it told. It runs after every tool, so it asks nothing else: both are quiet
// outside a tmux terminal in a git checkout, and when nothing came.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HookInput } from './context.ts';

if (!process.env.GHD_STOP_HOOK) {
  const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput & { hook_event_name: string };
  const scripts = join(dirname(new URL(import.meta.url).pathname), '..');
  const notice = (script: string): string => execFileSync('sh', [join(scripts, script), 'notice'], { cwd: input.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const said = [notice('question'), notice('coop')].filter(Boolean).join('\n\n');
  // Added to what the agent reads next, as the hook's own output (Claude Code's additionalContext).
  if (said) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: said } }));
}
