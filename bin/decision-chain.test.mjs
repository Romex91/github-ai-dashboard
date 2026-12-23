import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decisions } from './fixtures/decisions.mjs';

test('decisions queue behind the one the user sees, and each answer waits for the agent to say what is next', (t) => {
  const { store, report, news, folder, has, shown, ask, answer } = decisions(t);
  assert.match(ask('colors'), /^asked /);
  assert.match(ask('layout'), /^queued .*after "Decide: Colors"\)/);
  assert.match(ask('fonts'), /^queued /);
  // Asked again, a queued decision keeps its place, and the shown one stays shown.
  assert.match(ask('layout'), /^queued /);
  assert.match(ask('colors'), /^asked /);
  assert.deepEqual(shown(), ['Colors']);

  answer('colors', 'B: Colors B');
  assert.match(report(['ask', '--report', 'fonts'], 1), /the user answered "Decide: Colors"\. If you don't answer immediately/);
  const told = news();
  assert.match(told, /^The user picked "B: Colors B" on "Decide: Colors"\.\n\nIf you don't answer immediately without thinking, the user will have to wait! .*`let-user-know-it-needs-time`\. Run one of these with `node .*report`:\n- `answer-question "<your answer>"`: .* Preferred: `from my current understanding <immediate answer>, want me to double-check\?`\n- `show-next-decision`: "Decide: Layout" opens\.\n- `discard-queue`: .*\n- `let-user-know-it-needs-time "<what takes time>"`: /);
  assert.equal(news(), '', 'Told once');
  assert.match(report(['show-next-decision']), /"Decide: Layout" is shown/);
  assert.deepEqual(shown(), ['Layout']);
  assert.match(report(['discard-queue']), /No answered decision waits/);
  assert.ok(!has('fonts', 'stopped'), 'A late word discards nothing');

  // Taken back unanswered: no pick can have changed the next one.
  report(['withdraw', '--report', 'layout']);
  assert.deepEqual(shown(), ['Fonts']);

  ask('colors');
  ask('layout');
  const gone = /"Decide: Colors", "Decide: Layout" were discarded, queue them again using `report ask --report colors`, `report ask --report layout` if you want them to reach the user\./;
  // A question: time to think, then the answer, and the same decision takes a pick again before the queued ones.
  answer('fonts', 'Is it readable?', 'Is it readable?');
  assert.doesNotMatch(news(), /^Q: /m);
  report(['answer-question'], 1);
  report(['let-user-know-it-needs-time', 'Taking screenshots']);
  assert.equal(readFileSync(join(folder('fonts'), 'held'), 'utf8'), 'Taking screenshots');
  assert.match(report(['answer-question', 'Yes.\nQ: no question here']), /^asked .*Decide: Fonts, with your answer/);
  assert.deepEqual(shown(), ['Fonts']);
  const answers = readdirSync(store).map((id) => join(store, id)).filter((dir) => /^question=Is it readable\?$/m.test(readFileSync(join(dir, 'meta'), 'utf8')));
  assert.equal(answers.length, 1);
  assert.equal(readFileSync(join(answers[0], 'file', readdirSync(join(answers[0], 'file'))[0]), 'utf8'), 'Yes.\nQ: no question here\n');
  // Rebuilt and asked again: first too.
  answer('fonts', 'Show me a third option', 'Show me a third option');
  news();
  assert.match(ask('fonts'), /^asked /);
  // A note with a pick may be a question too.
  answer('fonts', 'B: Fonts B — Slower?', 'Slower?');
  assert.match(news(), /^The user picked "B: Fonts B — Slower\?" on "Decide: Fonts"\./);
  assert.match(report(['answer-question', 'No.']), /^asked /);
  answer('fonts', 'B: Fonts B');
  assert.match(report(['discard-queue']), gone);
  assert.deepEqual(shown(), []);

  // Nothing queued: the page waits all the same.
  ask('fonts');
  answer('fonts', 'A: Fonts A');
  const alone = news();
  assert.match(alone, /show-next-decision`: "Decide: Fonts" closes/);
  assert.doesNotMatch(alone, /discard-queue/);
  assert.match(report(['show-next-decision']), /"Decide: Fonts" is closed/);

  // Too slow after a pick without words: the dashboard discarded the queue (releaseHeld in server/data/artifacts.ts).
  ask('fonts');
  ask('colors');
  ask('layout');
  answer('fonts', 'A: Fonts A');
  for (const name of ['colors', 'layout']) writeFileSync(join(folder(name), 'stopped'), 'no answer in 10 seconds');
  rmSync(join(folder('fonts'), 'held'));
  const late = news();
  assert.match(late, /^The user picked "A: Fonts A" on "Decide: Fonts"\./);
  assert.match(late, gone);
  assert.match(late, /You made the user wait for 10 seconds\. Please, respond faster the next time\./);
  assert.match(ask('layout'), /^asked /);
});

test('an answer that arrives while the next decision is being queued still waits for the agent, and the queue goes on', (t) => {
  const { dir, news, report, folder, has, shown, ask } = decisions(t);
  ask('colors');
  // The user picks while `report ask` attaches the next one.
  const script = join(dir, 'scripts/artifact');
  renameSync(script, script + '.real');
  writeFileSync(script, `if [ ! -e '${folder('colors')}/answer' ]; then : > '${folder('colors')}/held'; printf 'A: Colors A' > '${folder('colors')}/answer'; fi\nexec sh "$0.real" "$@"\n`);
  assert.match(ask('layout'), /^queued /);
  assert.ok(has('colors', 'held'), 'The page still waits for the agent');
  assert.match(news(), /show-next-decision`: "Decide: Layout" opens/);
  report(['show-next-decision']);
  assert.deepEqual(shown(), ['Layout']);
});
