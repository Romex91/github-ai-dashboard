// The `bad` button next to a gear: opus reads what an agent was told and what
// it answered, guesses what the user finds wrong with the answer, and words it
// as ONE short rule with a BAD and a GOOD example. The user edits the rule and
// appends it to that agent's editable prompt (prompts.ts).
//
// This agent's own prompt is built in and NOT editable: it has no gear and no
// entry in PROMPT_IDS. It is fixed prompt text, so an edit to it needs the
// user's review like every other prompt.
import { askClaude } from './claude.ts';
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

/** Nothing to look up: everything it needs is in the prompt. */
const FENCES = ['--tools', '', '--no-session-persistence', '--output-format', 'json', '--json-schema', JSON.stringify(ANSWER)];

/** The output a `bad` was pressed next to: what kind of thing it is ("TODO item"), and its text. */
export interface BadOutput {
  label: string;
  text: string;
}

/** The prompt the agent was sent, as its dialog shows it: the fixed text with the data, the user's text in use, the answer's shape. */
function sentPrompt(doc: PromptDoc): string {
  const text = (parts: PromptDoc['before']): string => parts.map((part) => part.text).join('');
  return [text(doc.before), doc.versions.at(-1)!.text, text(doc.after), doc.format].filter((piece) => piece.trim()).join('\n\n');
}

function assemble(doc: PromptDoc, output: BadOutput): string {
  return `You review the output of another AI agent. On a GitHub dashboard, the user pressed "bad" next to that agent's ${output.label}: something about it is wrong.

Below is everything that agent was given (its full prompt: the user's editable instructions, the data and the required answer format), and then the ${output.label} it produced.

Guess what the user finds wrong with it. Look for what a person reading it would object to: something false, vague or generic, not actionable, too long, missing the point, repeating the data back, ignoring an instruction, the wrong tone. Pick the ONE most likely problem.

Write a short rule that, appended to the agent's editable instructions, would have prevented it. Exactly this shape, in markdown, and nothing else:

# <the rule in one sentence>
BAD ${output.label}: <a short example in the spirit of the bad output; quote the real output if it fits on one line>
GOOD ${output.label}: <how the same thing should have read for this data>

The rule must generalize: it applies to every future answer of this agent, not just this one. Keep each line under 160 characters. Do not repeat a rule the prompt already has; if the output broke an existing rule, make the new rule sharper and more specific than the old one.

An example, for an agent that writes TODO items:

# Actionable items only, do not suggest generalities like "decide yourself what to do next".
BAD TODO item: Create a feature branch off master
GOOD TODO item: Checkout <PR-1> for review on machine 2

=== The agent's prompt: "${doc.title}" ===
${sentPrompt(doc)}
=== End of the agent's prompt ===

=== The ${output.label} it produced, marked bad by the user ===
${output.text}
=== End of the output ===`;
}

/** Ask the `badRule` model what is wrong with `output`; the rule it proposes, for the user to edit. */
export async function guessRule(doc: PromptDoc, output: BadOutput, model: ModelName): Promise<string> {
  const raw = await askClaude({ model, prompt: assemble(doc, output), flags: FENCES, timeout: BAD_TIMEOUT, reason: `"bad" rule for the ${doc.id} prompt` });
  const reply = JSON.parse(raw);
  const rule = reply.structured_output?.rule;
  if (reply.is_error || typeof rule !== 'string' || !rule.trim()) throw new Error(`"bad" rule: ${model} gave no usable answer: ${String(reply.result ?? raw).slice(0, 500)}`);
  return rule.trim();
}
