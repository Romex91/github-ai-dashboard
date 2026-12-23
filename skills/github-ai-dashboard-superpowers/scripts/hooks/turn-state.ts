// turn-state.ts — where an agent's Claude Code session stands, for the
// dashboard's status line: a turn under way, or over. One file per terminal,
// `sessions/<terminal id>` in the checkout's folder, one line:
// `<working|ended>\t<unix seconds>` (server/data/checkout-status.ts reads it).
//
// The screens told it before, and could not tell one agent from another in a
// checkout: two agents had ended their turns, one long since, and the row read
// "Working..." because a third was printing (2026-12-15).
//
// Written on Claude Code's own events (hooks reference: code.claude.com/docs/en/hooks):
//   SessionStart                      ended    (a session waits for its first prompt: idle, and alive)
//   UserPromptSubmit                  working  (a prompt, a scheduled task, a subagent or session reporting back)
//   PreToolUse, any tool              working  (a turn a background task's end started: no prompt event for it;
//                                              ~0.2 s a tool call, and nothing written when it already says working)
//   Stop                              written by stop-hook.ts: ended when it lets the turn end, working when it sends it back
//   Interrupt (Esc, Ctrl+C)           ended    (Stop does not run on an interrupt)
//   Notification idle_prompt          ended    (60 s after a turn ends with nothing typed: also a turn Claude Code
//                                              ended over the stop hook's blocks, and one ended by an interrupt no event reports)
//   SessionEnd                        the file goes: no session, no state
//
//   node turn-state.ts < hook input
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { terminalOf, type HookInput } from './context.ts';
import { publishTranscriptAnswers } from './questions.ts';

export type TurnState = 'working' | 'ended';

/** Write the terminal's turn state, or take it away (null). Nothing outside a dashboard terminal. */
export function writeTurnState(input: Pick<HookInput, 'session_id' | 'cwd'> & Partial<Pick<HookInput, 'transcript_path'>>, state: TurnState | null, collectAnswers = false): void {
  const where = terminalOf(input);
  if (!where) return;
  if (collectAnswers && input.transcript_path) publishTranscriptAnswers(where, input.cwd, input.transcript_path);
  const file = join(where.dir, 'sessions', where.terminalId);
  if (!state) { rmSync(file, { force: true }); return; }
  if (existsSync(file) && readFileSync(file, 'utf8').startsWith(`${state}\t`)) return;
  mkdirSync(join(where.dir, 'sessions'), { recursive: true });
  writeFileSync(file, `${state}\t${Math.floor(Date.now() / 1000)}\n`);
}

// A hook's own judge (claude.ts) runs claude in the same terminal, with the same settings: its turns are not the agent's.
if (import.meta.url === `file://${process.argv[1]}` && !process.env.GHD_STOP_HOOK) {
  const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput & { hook_event_name?: string; notification_type?: string };
  // Interrupt's input may carry only its own fields: the terminal is then found from where the hook runs.
  Object.assign(input, { cwd: input.cwd ?? process.cwd(), session_id: input.session_id ?? '' });
  const event = input.hook_event_name;
  if (event === 'UserPromptSubmit' || event === 'PreToolUse') writeTurnState(input, 'working', event === 'PreToolUse');
  // A session just started waits for its first prompt: idle, and alive, so a reply to an answer may be typed into it.
  else if (event === 'SessionStart' || event === 'Interrupt' || (event === 'Notification' && input.notification_type === 'idle_prompt')) writeTurnState(input, 'ended', event === 'Interrupt');
  else if (event === 'SessionEnd') writeTurnState(input, null);
}
