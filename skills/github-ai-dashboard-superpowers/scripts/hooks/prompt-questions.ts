// prompt-questions.ts — the hook on UserPromptSubmit: the questions in what the user just typed go on the terminal's
// list (questions.ts), found by the "new questions" check (rules/start/unanswered.md). Its call takes seconds, so it
// runs detached and the prompt goes on at once; the stop hook waits for it (awaitListing) before it reads the list.
// Quiet outside a dashboard terminal, and for what Claude Code hands over as a prompt that nobody typed (a background
// task's end).
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { terminalOf, type HookInput } from './context.ts';
import { endListing, listingErrors, listQuestions, startListing } from './questions.ts';

if (process.env.GHD_STOP_HOOK) process.exit(0);
if (process.argv[2] === '--list') {
  const job = JSON.parse(process.argv[3]!) as { of: { dir: string; terminalId: string }; words: { at: number; text: string }[] };
  await listQuestions(job.of, job.words, 'start questions');
  endListing(job.of, process.pid);
} else {
  const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput & { prompt?: string };
  const text = (input.prompt ?? '').trim();
  const where = text && !text.startsWith('<task-notification>') ? terminalOf(input) : null;
  if (where) {
    const job = { of: { dir: where.dir, terminalId: where.terminalId }, words: [{ at: Date.now(), text }] };
    // Its errors go to a file the stop hook shows the agent (listingErrors): a detached process has no one else to tell.
    mkdirSync(join(where.dir, 'questions'), { recursive: true });
    const child = spawn(process.execPath, [new URL(import.meta.url).pathname, '--list', JSON.stringify(job)], { cwd: input.cwd, detached: true, stdio: ['ignore', 'ignore', openSync(listingErrors(job.of), 'a')] });
    startListing(job.of, child.pid!);
    child.unref();
  }
}
