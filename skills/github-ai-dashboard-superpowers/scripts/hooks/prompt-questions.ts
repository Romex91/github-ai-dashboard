// Register questions before the agent starts replying, so it gets the exact response format.
import { readFileSync } from 'node:fs';
import { terminalOf, type HookInput } from './context.ts';
import { registerPrompt, responseFormat } from './questions.ts';

if (process.env.GHD_STOP_HOOK) process.exit(0);
const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput & { prompt?: string };
const text = input.prompt ?? '';
// What the dashboard types for the user (tellAgent in github-service.ts) is registered with its answer already; notices.ts gives its format.
const fromDashboard = /^My (answer|reply) on "/.test(text);
const where = text.trim() && !fromDashboard && !text.startsWith('<task-notification>') ? terminalOf(input) : null;
if (where) {
  const questions = await registerPrompt(where, text);
  if (!questions.length) process.exit(0);
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: responseFormat(questions) },
  }));
}
