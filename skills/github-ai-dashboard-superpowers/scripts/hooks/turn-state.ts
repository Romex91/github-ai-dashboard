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
// And which Claude Code session a terminal runs, for "resume" on one that ended: `claude/<terminal id>`, one line:
// `<session id>\t<its transcript>\t<the terminal's name>\t<@ghs_autoname>\t<@ghs_said>` (server/data/artifacts.ts reads it).
// It stays when the session or the terminal ends. Known from the session itself, never guessed from times or names.
//
//   node turn-state.ts < hook input
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { terminalOf, type HookInput } from './context.ts';
import { publishTranscriptAnswers } from './questions.ts';

export type TurnState = 'working' | 'ended';

/** The terminal runs this session now. A session is one terminal's, the last that ran it: opened again in another one, it is not the first one's to resume. */
function rememberSession({ dir, terminalId, name, auto, said }: NonNullable<ReturnType<typeof terminalOf>>, session: string, transcript: string): void {
  const folder = join(dir, 'claude'), file = join(folder, terminalId);
  const line = `${[session, transcript, name, auto, said].join('\t')}\n`;
  if (existsSync(file) && readFileSync(file, 'utf8') === line) return;
  mkdirSync(folder, { recursive: true });
  for (const other of readdirSync(folder)) if (other !== terminalId && readFileSync(join(folder, other), 'utf8').startsWith(`${session}\t`)) rmSync(join(folder, other), { force: true });
  writeFileSync(file, line);
}

/** Write the terminal's turn state, or take it away (null). Nothing outside a dashboard terminal. `talked`: the session has a conversation to resume. */
export function writeTurnState(input: Pick<HookInput, 'session_id' | 'cwd'> & Partial<Pick<HookInput, 'transcript_path'>>, state: TurnState | null, collectAnswers = false, talked = false): void {
  const where = terminalOf(input);
  if (!where) return;
  if (talked && input.session_id && input.transcript_path) rememberSession(where, input.session_id, input.transcript_path);
  if (collectAnswers && input.transcript_path) publishTranscriptAnswers(where, input.cwd, input.transcript_path);
  const file = join(where.dir, 'sessions', where.terminalId);
  if (!state) { rmSync(file, { force: true }); return; }
  if (existsSync(file) && readFileSync(file, 'utf8').startsWith(`${state}\t`)) return;
  mkdirSync(join(where.dir, 'sessions'), { recursive: true });
  writeFileSync(file, `${state}\t${Math.floor(Date.now() / 1000)}\n`);
}

// A hook's own judge (claude.ts) runs claude in the same terminal, with the same settings: its turns are not the agent's.
if (import.meta.filename === realpathSync(process.argv[1]!) && !process.env.GHD_STOP_HOOK) {
  const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput & { hook_event_name?: string; notification_type?: string; source?: string };
  // Interrupt's input may carry only its own fields: the terminal is then found from where the hook runs.
  Object.assign(input, { cwd: input.cwd ?? process.cwd(), session_id: input.session_id ?? '' });
  const event = input.hook_event_name;
  if (event === 'UserPromptSubmit' || event === 'PreToolUse') writeTurnState(input, 'working', event === 'PreToolUse', true);
  // A session just started waits for its first prompt: idle, and alive, so a reply to an answer may be typed into it.
  else if (event === 'SessionStart' || event === 'Interrupt' || (event === 'Notification' && input.notification_type === 'idle_prompt')) writeTurnState(input, 'ended', event === 'Interrupt', input.source === 'resume');
  else if (event === 'SessionEnd') writeTurnState(input, null);
}
