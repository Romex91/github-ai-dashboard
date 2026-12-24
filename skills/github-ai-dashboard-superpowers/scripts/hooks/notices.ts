// notices.ts — the hook on UserPromptSubmit and PostToolUse: what reached this terminal's agent from outside since it
// last heard, each in a few lines with what to do. The end of the cooperation log on a session's first prompt, then other
// agents' new lines in it (`coop notice`, which points to `coop new`), and the user's replies in the threads of its answers on the dashboard (questions.ts). Each script remembers what it told. On a prompt alone: each decision it asked that still waits for a pick
// (the user, 2026-12-16), so an outdated one is withdrawn and stops blocking the user. It runs after every tool, so it asks nothing else: both are quiet
// outside a tmux terminal in a git checkout, and when nothing came.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { terminalOf, waitingDecisions, type HookInput } from './context.ts';

import { publishTranscriptAnswers, takeUpdates } from './questions.ts';

if (!process.env.GHD_STOP_HOOK) {
  const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput & { hook_event_name: string; agent_id?: string };
  const scripts = join(dirname(new URL(import.meta.url).pathname), '..');
  const notice = (script: string, ...args: string[]): string => execFileSync('sh', [join(scripts, script), 'notice', ...args], { cwd: input.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const hanging = input.hook_event_name === 'UserPromptSubmit' ? waitingDecisions(input)
    .map(({ title, report }) => `User still hasn't decided on "${title}". In case it's outdated, run \`report withdraw --report ${report}\`.`) : [];
  const where = terminalOf(input);
  if (where && input.transcript_path) publishTranscriptAnswers(where, input.cwd, input.transcript_path);
  // The user's answers are for the agent that asked: read to its subagent, they would count as told and never reach it.
  const said = [where && !input.agent_id && takeUpdates(where), notice('coop', ...(input.hook_event_name === 'UserPromptSubmit' ? [input.session_id] : [])), ...hanging].filter(Boolean).join('\n\n');
  // Added to what the agent reads next, as the hook's own output (Claude Code's additionalContext).
  if (said) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: said } }));
}
