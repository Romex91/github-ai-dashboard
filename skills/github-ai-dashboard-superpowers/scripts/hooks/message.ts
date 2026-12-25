// message.ts — the MessageDisplay hook: Claude Code runs it for every few lines of a message as they are shown, so an answer
// or a task's status is on the dashboard once its last line is written, not after the next tool call or the turn's end, and
// an open chat shows the answer line by line before that (writingFile in questions.ts).
// The runs of one message overlap, and the last one may start with the Stop hook: each keeps its lines in a file of their
// own, and whichever finds all lines up to a complete answer records it. The turn does not wait for it, the screen does:
// so a message without an answer starts no process.
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { terminalOf, type HookInput } from './context.ts';
import { breaks, LINE_START, publishMessage, showWriting } from './questions.ts';

const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput & { message_id: string; index: number; final: boolean; delta: string; agent_id?: string };
if (process.env.GHD_STOP_HOOK || input.agent_id) process.exit(0);
const session = join(tmpdir(), 'github-ai-dashboard-messages', input.session_id), folder = join(session, input.message_id);
// The message before is over.
if (input.index === 0) rmSync(session, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
const part = join(folder, `${input.index}${input.final ? '.last' : ''}`);
writeFileSync(`${part}.new`, input.delta);
renameSync(`${part}.new`, part);
const parts = readdirSync(folder).filter((name) => /^\d+(\.last)?$/.test(name)).sort((a, b) => parseInt(a) - parseInt(b));
const whole = parts.every((name, at) => parseInt(name) === at);
const over = whole && parts.at(-1)!.endsWith('.last');
const text = whole ? parts.map((name) => readFileSync(join(folder, name), 'utf8')).join('') : '';
if (new RegExp(`^${LINE_START}`, 'm').test(text)) {
  // Until the message is over, its last answer may go on.
  const complete = over ? text : text.slice(0, breaks(text).at(-1) ?? 0);
  const where = terminalOf(input);
  const at = Math.floor(statSync(join(folder, parts[0]!)).mtimeMs);
  // The open chat first, then the answers that are complete, to keep.
  if (where) showWriting(where, text, at, { message: input.message_id, part: parts.length });
  if (where && complete) publishMessage(where, input.cwd, complete, at);
}
