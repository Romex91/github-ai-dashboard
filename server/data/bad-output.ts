// The `bad` button next to a gear: the user says what is wrong with an
// agent's answer, then opus reads what that agent was sent and answered — as
// kept when it answered (sent-prompts.ts) — and words the user's complaint as
// ONE short rule with a BAD and a GOOD example. The user edits the rule and
// approves it: it is appended to that agent's editable prompt (prompts.ts).
//
// This agent's own prompt is built in and NOT editable: it has no gear and no
// entry in PROMPT_IDS. It is fixed prompt text, so an edit to it needs the
// user's review like every other prompt.
import { askJson } from './claude.ts';
import type { ModelName, PromptDoc } from '../../shared/types.ts';

/** Opus with the whole of another agent's prompt to read: a minute or two, not seconds. */
const BAD_TIMEOUT = 5 * 60 * 1000;

const ANSWER = {
  type: 'object',
  additionalProperties: false,
  required: ['rule'],
  properties: {
    rule: { type: 'string', description: 'The rule in the exact three-line shape the prompt asks for.' },
  },
};

/** The answer a `bad` was pressed next to: the prompt `title`, what kind of thing the answer is ("TODO item"), what the agent was sent and what it answered. */
export interface BadOutput {
  title: string;
  label: string;
  prompt: string;
  text: string;
}

/** The prompt as its dialog shows it, all of it: the fixed text with the data, the user's text in use, the answer's shape. A plugin's, which keeps no sent copy. */
export function sentPrompt(doc: PromptDoc): string {
  const text = (parts: PromptDoc['before']): string => parts.map((part) => part.text).join('');
  return [text(doc.before), doc.versions.at(-1)!.text, text(doc.after), doc.format].filter((piece) => piece.trim()).join('\n\n');
}

function assemble(output: BadOutput, why: string): string {
  return `You review the output of another AI agent. On a GitHub dashboard, the user pressed "bad" next to that agent's ${output.label}: something about it is wrong.

Below is everything that agent was given (its full prompt: the user's editable instructions, the data and the required answer format), the ${output.label} it produced, and what the user says is wrong with it.

Write a short rule against exactly what the user says is wrong: one that, appended to the agent's editable instructions, would have prevented it. Do not swap in a problem of your own. Exactly this shape, in markdown, and nothing else:

# <the rule in one sentence>
BAD ${output.label}: <a short example in the spirit of the bad output; quote the real output if it fits on one line>
GOOD ${output.label}: <how the same thing should have read for this data>

The rule must generalize: it applies to every future answer of this agent, not just this one. Keep each line under 160 characters. Do not repeat a rule the prompt already has; if the output broke an existing rule, make the new rule sharper and more specific than the old one.

An example, for an agent that writes TODO items:

# Actionable items only, do not suggest generalities like "decide yourself what to do next".
BAD TODO item: Create a feature branch off master
GOOD TODO item: Checkout <PR-1> for review on machine 2

=== The agent's prompt: "${output.title}" ===
${output.prompt}
=== End of the agent's prompt ===

=== The ${output.label} it produced, marked bad by the user ===
${output.text}
=== End of the output ===

=== What the user says is wrong with it ===
${why}
=== End of what the user says ===`;
}

/** Ask the `badRule` model for a rule against what the user says (`why`) is wrong with `output`; the rule, for the user to edit and approve. */
export async function writeRule(output: BadOutput, why: string, model: ModelName): Promise<string> {
  const { rule } = await askJson<{ rule: string }>({ model, prompt: assemble(output, why), schema: ANSWER, timeout: BAD_TIMEOUT, reason: `"bad" rule for the "${output.title}" prompt` });
  if (!rule.trim()) throw new Error(`"bad" rule: ${model} answered with an empty rule`);
  return rule.trim();
}
