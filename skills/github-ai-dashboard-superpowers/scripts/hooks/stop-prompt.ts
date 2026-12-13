// stop-prompt.ts — the stop hook's prompt to Opus: the rules (rules/stop.md,
// the `stopHook` prompt), then this fixed part and the turn's data. The
// dashboard's prompt editor shows the same frame (server/data/prompt-docs.ts),
// so what it shows cannot drift from what is sent.
import type { HookContext } from './context.ts';

export interface Verdict {
  unanswered: string[];
  needs: string;
}

/** Where the turn's data goes when the editor shows the frame without a turn. */
export const NO_TURN = '‹what the user said, the answers on the dashboard, the artifacts, the TODO list, the cooperation log and the last message of the turn›';

export function judgePrompt(rules: string, data: string): string {
  return `${rules}

---

You judge one turn of an AI agent by the rules above. A "Refusal:" is what the agent is told when you find something; you only judge. Answer with JSON only:
{"unanswered": ["<question>", …], "needs": "<what the last message needs from the user>"}

"unanswered": what "Unanswered questions" finds, in the user's words. [] if none.
"needs": what "Needs the user" finds, in a few words. "" when it needs nothing.

${data}`;
}

/** The turn, as the judge reads it. */
export function turnText(of: HookContext): string {
  const block = (tag: string, body: string): string => `<${tag}>\n${body.trim() || '(nothing)'}\n</${tag}>`;
  return [
    block('user', of.said.slice(-12).map((one) => (one.how === 'typed' ? `USER: ${one.text}` : `USER, in the prompt tool, to "${one.asked}": ${one.text}`)).join('\n\n')),
    block('answered', of.artifacts.filter((a) => a.kind === 'answer').map((a) => `### ${a.title}\n${a.text}`).join('\n\n')),
    block('artifacts', of.artifacts.filter((a) => a.kind !== 'answer').map((a) => `### ${a.title} (${a.file}, ${a.created})\n${a.text}`).join('\n\n')),
    block('todo', of.todo.map((item) => `- [${item.done ? 'x' : ' '}] ${item.text}`).join('\n')),
    block('cooperation-log', of.cooperation.join('\n')),
    block('last-message', of.lastMessage.slice(-4000)),
  ].join('\n\n');
}
