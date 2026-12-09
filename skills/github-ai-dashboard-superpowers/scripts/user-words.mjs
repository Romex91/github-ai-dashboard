// user-words.mjs — what ask-hook and stop-hook both need: the recent
// conversation as Opus reads it, the definition of "the user is asking", and
// the Opus call itself.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** How many of the user's turns Opus reads, and how much of each. */
const TURNS = 8, USER_CHARS = 1500, AGENT_CHARS = 600;

const clean = (text) => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();

/**
 * The transcript as a few lines Opus reads: the user's last TURNS turns —
 * what they typed, and what they wrote into the prompt tool, an answer in a
 * box being a turn too — each followed by the agent's last words after it.
 * `last` is the agent's text after the user's last turn; `ended` says whether
 * the transcript already ends with it.
 */
export function conversation(transcriptPath) {
  const turns = [];
  let last = '';
  let ended = false;
  for (const line of readFileSync(transcriptPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line);
    const content = entry.message?.content;
    if (entry.type === 'user' && !entry.isMeta && !entry.isCompactSummary) {
      ended = false;
      const typed = clean(typeof content === 'string' ? content
        : (content ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('\n'));
      // A command's output, a task's notice, an interruption: the harness wrote it, not the user.
      if (typed && !typed.startsWith('<') && !typed.startsWith('[Request interrupted')) {
        turns.push({ who: 'USER', text: typed.slice(0, USER_CHARS), reply: '' });
        last = '';
      }
      const answers = entry.toolUseResult?.answers;
      if (answers && typeof answers === 'object') {
        const text = Object.entries(answers).map(([question, answer]) => `asked "${question.slice(0, 300)}" -> answered "${answer}"`).join('\n');
        turns.push({ who: 'USER (in the prompt tool)', text: text.slice(0, USER_CHARS), reply: '' });
        last = '';
      }
    }
    if (entry.type === 'assistant' && Array.isArray(content)) {
      const text = content.filter((part) => part.type === 'text').map((part) => part.text).join('\n').trim();
      ended = !!text;
      if (text) {
        last = text;
        if (turns.length) turns[turns.length - 1].reply = text;
      }
    }
  }
  const excerpt = turns.slice(-TURNS)
    .map((turn) => `${turn.who}: ${turn.text}${turn.reply ? `\nAGENT: ${turn.reply.slice(-AGENT_CHARS)}` : ''}`)
    .join('\n\n');
  return { excerpt, last, ended };
}

/** When the user counts as asking: the same words for both hooks, so they never disagree. */
export const ASKING = `The user is ASKING when, in the conversation below, they asked the agent a question that wants an answer — "why were the reports deleted?", "where is it used?", "is this the same bug?" — typed or written into the prompt tool, AND after that question they have not told the agent to go on: "continue", "go on", "back to the reports", "next", "ok, do it", picking one of the agent's options, or giving it new work. A request worded as a question ("can you fix the test?") is an order, not a question. So is a rule ABOUT questions ("when I ask questions, answer them"). Questions keep the user ASKING for as long as they keep asking: one answered question followed by another is still ASKING.`;

/** Opus's one-word answer to `prompt`. */
export function judge(prompt, system) {
  return execFileSync('claude', ['-p', '--model', 'opus', '--no-session-persistence', '--tools', '', '--system-prompt', system], {
    input: prompt,
    encoding: 'utf8',
    // Where the claude installer puts it: a PATH Claude Code hands its hooks may lack it.
    // GHD_STOP_HOOK: the claude run here reads the same settings, and must not judge itself.
    env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH ?? ''}`, GHD_STOP_HOOK: '1', DISABLE_AUTOUPDATER: '1' },
    timeout: 50_000,
  }).trim();
}
