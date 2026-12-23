// The two questions a notification is asked before the tray shows it:
//
// - `needsMe`: is an action expected from me because of what happened — a
//   comment, a review, a merge, a CI result? Two people talking to each other
//   while nothing waits on me is not. For a comment its answer also quotes the
//   conversation it belongs to, which the tray shows under the pointer.
// - `reviewReason`: why was my review asked for — by name, through a team, as
//   an owner — and is the merge blocked on it?
//
// What the model is shown is the row's pull request or issue exactly as its
// status judge laid it out (AiVerdict.prContext, without the diff: a comment's
// worth does not hang on it), plus what happened — a comment word for word. Nothing
// is fetched for it. The editable rules are prompts.ts's; the frame around
// them is here, and prompt-docs.ts shows it through eventFrame.
import { askJson, askWithin, overLimit } from './claude.ts';
import { limits } from './limits.ts';
import { models } from './models.ts';
import { guarded, prompts } from './prompts.ts';
import { rememberSent, sentSubject } from './sent-prompts.ts';
import type { EventJudgement } from '../../shared/types.ts';

export type EventPrompt = EventJudgement['prompt'];

/** What one event's question is built from. */
export interface EventData {
  username: string;
  /** The row's pull request or issue, as its status judge was shown it. */
  context: string;
  /** `needsMe`: what happened — a comment as `@who (url):` and its text in full. '' for `reviewReason`. */
  happened: string;
}

/** The row's context without its diff: everything up to the `Diff:` heading the status judge's layout ends with. */
export function withoutDiff(context: string): string {
  const at = context.indexOf('\nDiff:\n');
  return at < 0 ? context : context.slice(0, at);
}

const TRIAGE_SHAPE = {
  type: 'object',
  additionalProperties: false,
  required: ['important', 'reason', 'thread'],
  properties: {
    important: { type: 'boolean', description: 'true when an action is expected from me because of it' },
    reason: { type: 'string', description: 'why it does or does not need me, in one short sentence' },
    thread: {
      type: 'array',
      description: 'for a comment or a review, the conversation it belongs to, oldest first; empty otherwise',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['author', 'text'],
        properties: {
          author: { type: 'string', description: 'GitHub login, without @' },
          text: { type: 'string', description: 'what they said, in short' },
          url: { type: 'string', description: 'the comment URL when the data gives one' },
        },
      },
    },
  },
};

const REASON_SHAPE = {
  type: 'object',
  additionalProperties: false,
  required: ['reason'],
  properties: {
    reason: { type: 'string', description: 'why my review was asked for; it follows "Review requested because "' },
  },
};

/** The whole prompt, with `rules` where the editable text goes. */
export function eventFrame(id: EventPrompt, rules: string, of?: EventData): string {
  const username = of?.username ?? '‹your GitHub username›';
  const context = of?.context ?? '‹the pull request or issue: title, repo, author, my teams, review decision, pending review requests, merge state, labels, CI checks, every comment and review in order, the body›';
  const limit = limits.of(id);
  if (id === 'reviewReason') {
    return `You explain a GitHub review request to me, @${username}: why my review was asked for on this pull request.

# The pull request
${context}

${guarded(rules)}

Answer with JSON: "reason", one sentence that follows "Review requested because ".
- At most ${limit} characters: a hard limit, an answer over it is thrown away, never cut.`;
  }
  const happened = of?.happened ?? '‹what happened: a comment with who wrote it, its address and its whole text; or who merged, closed, pushed, approved; or which checks failed›';
  return `You read one thing that happened on GitHub for me, @${username}, and decide whether it is worth a notification.

# Where it happened
${context}

# What happened
${happened}

Judge this alone.
- The data may show what happened after it: each of those gets a notification of its own, so what they ask of me does not make this one important.

${guarded(rules)}

Answer with JSON: "important" (true or false), "reason", and "thread" — for a comment or a review the conversation it belongs to, each entry {"author", "text", "url"}; empty otherwise.
- The reason and each thread text at most ${limit} characters: a hard limit, an answer over it is thrown away, never cut.`;
}

/** Ask `id` about the event kept under `key`. Throws when the model fails or keeps breaking the length limit. */
export async function judgeEvent(key: string, id: EventPrompt, of: EventData, what: string): Promise<EventJudgement> {
  const prompt = eventFrame(id, prompts.fill(id, { username: of.username }), of);
  const model = models.of(id);
  const limit = limits.of(id);
  if (id === 'reviewReason') {
    const { reason } = await askWithin(prompt,
      (asked) => askJson<{ reason: string }>({ model, prompt: asked, schema: REASON_SHAPE, reason: `review reason: ${what}` }),
      (answer) => overLimit([['reason', answer.reason]], limit), what, { shorten: true });
    rememberSent(sentSubject.event(key), prompt, `Review requested because ${reason.trim()}`);
    return { prompt: id, important: true, text: reason.trim(), thread: [] };
  }
  const answer = await askWithin(prompt,
    (asked) => askJson<{ important: boolean; reason: string; thread: { author: string; text: string; url?: string }[] }>({ model, prompt: asked, schema: TRIAGE_SHAPE, reason: `does it need me: ${what}` }),
    (reply) => overLimit([['reason', reply.reason], ...reply.thread.map((entry, n): [string, string] => [`thread[${n}].text`, entry.text])], limit), what, { shorten: true });
  rememberSent(sentSubject.event(key), prompt, [`${answer.important ? 'IMPORTANT' : 'NOT IMPORTANT'}: ${answer.reason.trim()}`, 'Thread:', ...answer.thread.map((entry) => `@${entry.author}: ${entry.text}`)].join('\n'));
  return { prompt: id, important: answer.important, text: answer.reason.trim(), thread: answer.thread.map((entry) => ({ author: entry.author.replace(/^@/, ''), text: entry.text, ...(entry.url && { url: entry.url }) })) };
}
