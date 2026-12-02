// The status line of a checkout, as written INTO the checkout.
//
// `<git dir>/ai-dashboard/status.md` holds one status per line. Two kinds of
// writer: the agents working there (`scripts/status` of the
// github-ai-dashboard-superpowers skill — the line's format is a contract with
// it) and the dashboard itself, as "dashboard", when the terminals moved and
// there is something new to say (updateStatus below).
//
// The newest line is what the checkout's row shows, until a newer in-depth
// judgement lands. The older ones are the history the next writer is shown, so
// a status is corrected and not reinvented.
import { runIn, shOn, shq } from '../lib/helpers.ts';
import { askClaude } from './claude.ts';
import { parseCloneAddr } from '../../shared/types.ts';

/** No text an AI wrote for the page is longer than this. */
export const TEXT_LIMIT = 200;
/** How many statuses of a checkout are read: the one shown, and the history a writer sees. */
const HISTORY = 8;
/** New terminal lines an update is shown, at most: the newest. An agent that printed a thousand is summed up by its last ones. */
const NEW_LINES_SHOWN = 6000;

/** One line of status.md. */
export interface StatusLine {
  /** When it was written, in ms, by the clock of the machine the checkout is on. */
  at: number;
  /** The writer needs me: the row shows it as such. */
  ask: boolean;
  /** An agent's name, or `dashboard`. */
  by: string;
  text: string;
}

/** `text` in at most TEXT_LIMIT characters: whole sentences when one ends in time, otherwise whole words and "…". */
export function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= TEXT_LIMIT) return flat;
  const head = flat.slice(0, TEXT_LIMIT);
  const sentence = Math.max(head.lastIndexOf('. '), head.lastIndexOf('; '));
  if (sentence > TEXT_LIMIT / 2) return head.slice(0, sentence + 1).replace(/;$/, '.');
  return `${head.slice(0, Math.max(head.lastIndexOf(' ', TEXT_LIMIT - 2), TEXT_LIMIT / 2)).trimEnd()}…`;
}

/** Where a checkout's git directory is without asking git — one process per checkout, every round, is what that would cost. A worktree's `.git` is a file, and git is asked. */
const GIT_DIR = 'g="$p/.git"; [ -d "$g" ] || g=$(git -C "$p" rev-parse --absolute-git-dir 2>/dev/null)';

/**
 * The last statuses of each of `paths` — checkouts on one machine — oldest
 * first, by path. Only the checkouts that have any are in it. One command,
 * whatever their number.
 */
export async function statusLines(host: string | null, paths: string[]): Promise<Map<string, StatusLine[]>> {
  const found = new Map<string, StatusLine[]>();
  if (!paths.length) return found;
  const script = `for p in ${paths.map(shq).join(' ')}; do ${GIT_DIR}; [ -f "$g/ai-dashboard/status.md" ] && tail -n ${HISTORY} "$g/ai-dashboard/status.md" | sed "s|^|$p\t|"; done; true`;
  const reason = `statuses${host ? ` on ${host}` : ''}`;
  for (const line of (await shOn(host, script, { reason, display: reason })).split('\n')) {
    const [path = '', at = '', kind = '', by = '', ...text] = line.split('\t');
    if (!text.length || !Number(at)) continue;
    found.set(path, [...found.get(path) ?? [], { at: Number(at) * 1000, ask: kind === 'ask', by, text: clip(text.join(' ')) }]);
  }
  return found;
}

/** Add the dashboard's own status to the checkout at `addr`, and hand back the line as it will be read. */
export async function writeStatus(addr: string, ask: boolean, text: string): Promise<StatusLine> {
  const line: StatusLine = { at: Date.now(), ask, by: 'dashboard', text: clip(text).replace(/\t/g, ' ') };
  const script = `d="$(git rev-parse --absolute-git-dir)/ai-dashboard" && mkdir -p "$d" && printf '%s\\t%s\\tdashboard\\t%s\\n' "$(date +%s)" ${ask ? 'ask' : 'set'} ${shq(line.text)} >> "$d/status.md"`;
  const reason = `write the status of ${addr}`;
  await runIn(addr, 'sh', ['-c', script], { reason, display: reason });
  return line;
}

const ANSWER = {
  type: 'object',
  additionalProperties: false,
  required: ['statusText', 'needsMe'],
  properties: { statusText: { type: 'string' }, needsMe: { type: 'boolean' } },
};

const ago = (ms: number): string => {
  const minutes = Math.max(0, Math.round(ms / 60000));
  return minutes < 90 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
};

/** What an update is about: one checkout, what its row says now, and what is new. */
export interface StatusQuestion {
  addr: string;
  /** The pull request, or the branch when there is none: one line. */
  subject: string;
  /** What the row shows now. */
  current: string;
  history: StatusLine[];
  /** The lines the terminals printed since they were last read (tmux.ts newLines). */
  newLines: string;
  /** Whether the terminals are still printing. */
  working: boolean;
}

/**
 * Ask whether the status of a checkout still holds after what its terminals
 * just printed. A SMALL question on purpose — no tools, no repository, only
 * the statuses so far and the new lines — because it is asked every few
 * minutes for as long as an agent works. The in-depth judge, which reads the
 * code, is asked when the pull request or the commit moves, as before.
 *
 * The answer is the current status, word for word, when nothing worth saying
 * changed: then nothing is written and the row stays as it is.
 */
export async function updateStatus({ addr, subject, current, history, newLines, working }: StatusQuestion): Promise<{ statusText: string; needsMe: boolean }> {
  const now = Date.now();
  const past = history.map((line) => `- ${ago(now - line.at)}, ${line.by}${line.ask ? ' (needs me)' : ''}: ${line.text}`).join('\n');
  const { path } = parseCloneAddr(addr);
  const prompt = `You keep one status line on my dashboard, for the checkout ${path}.
It is about: ${subject}

The status shown now:

${current}

Statuses written for this checkout before, oldest first. A name other than
"dashboard" is an agent working there, speaking for itself:

${past || '(none)'}

What its tmux terminals printed since the last look, newest last. They are
${working ? 'still printing' : 'standing still now'}:

${newLines.slice(-NEW_LINES_SHOWN)}

Write the status. Be conservative:
- If the new lines add nothing I need to know, answer with the status shown
  now, character for character. Routine progress is nothing.
- An agent's own status stands until the terminals show it is no longer true.
- Change it when the work reached a result, failed, or changed direction, and
  above all when a terminal is waiting for me: a question, a permission prompt,
  a choice to make. Then say what it waits for first, and set needsMe.
- At most ${TEXT_LIMIT} characters. Plain words, no list of commands or files.
`;
  const raw = await askClaude({
    model: 'opus', prompt, reason: `status of ${addr}`,
    flags: ['--restricted', '--tools', '', '--no-session-persistence', '--output-format', 'json', '--json-schema', JSON.stringify(ANSWER)],
  });
  const reply = JSON.parse(raw);
  const answer = reply.structured_output as { statusText?: string; needsMe?: boolean } | undefined;
  if (reply.is_error || !answer?.statusText) throw new Error(`no usable status for ${addr}: ${String(reply.result ?? raw).slice(0, 300)}`);
  return { statusText: clip(answer.statusText), needsMe: answer.needsMe === true };
}
