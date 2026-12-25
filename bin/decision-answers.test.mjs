// What an agent is told when the user answers its decision, and what each command it can run says back: bin/snapshots/decision-answers.md.
// DECISION_ANSWERS_RECORD=1 rewrites the snapshot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decisions } from './fixtures/decisions.mjs';

const snapshot = new URL('./snapshots/decision-answers.md', import.meta.url);

test('an agent is told what the user answered and what it can do', (t) => {
  const { dir, message, report, news, folder, ask, answer, add } = decisions(t);
  const parts = ['# What an agent gets when the user answers its decision\n\nWritten by `bin/decision-answers.test.mjs` from the real commands. No model is asked. Paths and ids are shortened.'];
  const plain = (text) => text.replaceAll(join(dir, 'scripts'), '<skill>/scripts').replaceAll(dir, '<checkout>').replace(/\b\d{8}-\d{6}-\d+\b/g, '<id>').trim();
  const block = (label, text) => parts.push(`**${label}**\n\n\`\`\`text\n${plain(text) || '(nothing)'}\n\`\`\``);
  /** The user answers Colors, with `queued` behind it. */
  const answered = (title, says, words = '', queued = ['layout', 'fonts']) => {
    parts.push(`## ${title}`);
    for (const name of ['colors', ...queued]) ask(name);
    answer('colors', says, words);
  };
  const told = () => { block('Typed into the agent\'s terminal', message()); block('Its hook adds', news()); };
  const run = (args, status) => block(`The agent runs \`report ${args.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg)).join(' ')}\``, report(args, status));
  const clear = (...names) => names.forEach((name) => report(['withdraw', '--report', name]));

  answered('The user picks, and two decisions are queued', 'B: Colors B');
  told();
  run(['show-next-decision']);
  clear('layout', 'fonts');

  answered('The user picks with a note', 'B: Colors B — Does it work in dark mode?', 'Does it work in dark mode?');
  told();
  run(['answer-question', 'from my current understanding both colors have a dark variant, want me to double-check?']);
  clear('colors', 'layout', 'fonts');

  answered('The user types instead of picking, and the agent needs time', 'Show me a third option', 'Show me a third option');
  told();
  run(['let-user-know-it-needs-time', 'Taking screenshots of a third option, two minutes']);
  run(['ask', '--report', 'colors'], 1);
  run(['ask', '--report', 'colors', '--answer', 'Option C is the third one.']);
  clear('colors', 'layout', 'fonts');

  answered('The user adds a message before the agent answered the first', 'Show me a third option', 'Show me a third option', []);
  told();
  const more = add('colors', 'And make it green');
  block('Typed into the agent\'s terminal', more);
  block('Its hook adds', news(more));
  run(['answer-question', 'Option C is green. Want me to add it?']);
  clear('colors');

  answered('The user types what to do, and there is nothing more to decide', 'Repeat every question', 'Repeat every question', []);
  told();
  run(['show-next-decision'], 1);
  run(['show-next-decision', 'Agreed, I do that now.']);

  answered('The answer makes the queued decisions outdated', 'A: Colors A');
  told();
  run(['discard-queue']);

  answered('Nothing is queued', 'A: Colors A', '', []);
  told();
  run(['show-next-decision']);

  answered('The agent says nothing for 10 seconds after a pick without words', 'A: Colors A');
  // As the dashboard discards a queue (releaseHeld in server/data/artifacts.ts).
  for (const name of ['layout', 'fonts']) writeFileSync(join(folder(name), 'stopped'), 'no answer in 10 seconds');
  rmSync(join(folder('colors'), 'held'));
  told();
  run(['show-next-decision']);

  const written = `${parts.join('\n\n')}\n`;
  if (process.env.DECISION_ANSWERS_RECORD) writeFileSync(snapshot, written);
  assert.equal(written, readFileSync(snapshot, 'utf8'));
});
