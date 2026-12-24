// Register questions before the agent starts replying, so it gets the exact response format.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { terminalOf, type HookInput } from './context.ts';
import { openTasks, registerPrompt, registerTasks, responseFormat, taskFormat } from './questions.ts';

if (process.env.GHD_STOP_HOOK) process.exit(0);
const input = JSON.parse(process.argv[2] ?? readFileSync(0, 'utf8')) as HookInput & { prompt?: string };
const text = input.prompt ?? '';
// What the dashboard types for the user (tellAgent in github-service.ts) has its question registered already; notices.ts gives its format.
const fromDashboard = /^My (?:answer|reply) on "[\s\S]*?": ([\s\S]*)$/.exec(text);
const where = text.trim() && !text.startsWith('<task-notification>') ? terminalOf(input) : null;
if (where && process.argv[2]) await registerTasks(where, fromDashboard![1]!);
else if (where) {
  const questions = fromDashboard ? [] : await registerPrompt(where, text);
  // The tasks in a reply are found in a process of their own: the user waits for the agent's answer to it. A pick alone names an option, no task.
  if (fromDashboard && !/^[A-D]: (?![^\n]* — )[^\n]*$/.test(fromDashboard[1]!)) {
    spawn(process.execPath, [import.meta.filename, JSON.stringify(input)], { cwd: input.cwd, detached: true, stdio: 'ignore' }).unref();
  }
  // The open tasks with every message of the user's (their pick, 2026-12-24).
  const said = [responseFormat(questions), taskFormat(openTasks(where))].filter(Boolean).join('\n\n');
  if (said) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: said } }));
}
