// answer-first.ts — the PreToolUse hook on every tool: while the user waits on a decision they answered, the agent's next
// command is its answer or its word that it is working on it (CHOICES in chain.ts), and no other (the user, 2026-12-23: "AI has to
// respond immediately with either the answer or letting you know that it is working on it"). Only once the answer was typed to it.
import { readFileSync } from 'node:fs';
import { chainOf, demand, heard, isChoice, unread } from './chain.ts';
import { terminalOf, type HookInput } from './context.ts';

const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput & { tool_name: string; tool_input: { command?: string }; agent_id?: string };
// The one command, or the first of a line after a cd: nothing slow runs before it.
const [, choice = ''] = /^\s*(?:cd\s+[^\s;&]+\s*(?:;|&&)\s*)?node\s+\S+\/report["']?\s+([a-z-]+)/.exec(input.tool_input?.command ?? '') ?? [];
// A subagent did not ask the decision, and cannot answer for the one that did.
const where = process.env.GHD_STOP_HOOK || input.agent_id || isChoice(choice) ? null : terminalOf(input);
const chain = where && chainOf(where.dir, where.terminalId);
const wanted = chain && heard(chain) && !unread(chain, input.transcript_path) ? demand(chain) : '';
if (wanted) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'deny',
    permissionDecisionReason: `Not run: the user waits for you first. ${wanted}`,
  } }));
}
