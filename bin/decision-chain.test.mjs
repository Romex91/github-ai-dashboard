import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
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
  assert.match(report(['ask', '--report', 'fonts'], 1), /the user answered "Decide: Colors", and their message is on its way to this chat/);
  assert.equal(news(''), '', 'No hook hands over the answer before it was typed');
  const told = news();
  assert.match(report(['ask', '--report', 'fonts'], 1), /the user answered "Decide: Colors"\. If you don't answer immediately/);
  assert.match(told, /^If you don't answer immediately without thinking, the user will have to wait! .*`let-user-know-it-needs-time`\. Run one of these with `node .*report`:\n- `answer-question "<your answer>"`: .* Preferred: `from my current understanding <immediate answer>, want me to double-check\?`\n- `show-next-decision`: "Decide: Layout" opens\.\n- `discard-queue`: .*\n- `let-user-know-it-needs-time "<what you do>"`: "Decide: Colors" closes, and its chat says "On it: <what you do>"\./);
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
  assert.match(report(['let-user-know-it-needs-time', 'Taking screenshots']), /^"Decide: Fonts" takes no pick now, and the user reads that you are on it/);
  assert.deepEqual(shown(), [], 'It closes, and no other of this terminal opens');
  assert.match(report(['answer-question', 'It is.']), /^asked .*with your answer/, 'The answer after the work');
  assert.deepEqual(shown(), ['Fonts']);
  assert.match(ask('fonts'), /^asked /);
  answer('fonts', 'Is it readable in the dark?', 'Is it readable in the dark?');
  news();
  assert.match(report(['answer-question', 'Yes.\nQ: no question here']), /^asked .*Decide: Fonts, with your answer/);
  assert.deepEqual(shown(), ['Fonts']);
  const answers = readdirSync(store).map((id) => join(store, id)).filter((dir) => /^question=Is it readable in the dark\?$/m.test(readFileSync(join(dir, 'meta'), 'utf8')));
  assert.equal(answers.length, 1);
  assert.equal(readFileSync(join(answers[0], 'file', readdirSync(join(answers[0], 'file'))[0]), 'utf8'), 'Yes.\nQ: no question here\n');
  // Rebuilt and asked again: first too.
  answer('fonts', 'Show me a third option', 'Show me a third option');
  news();
  assert.match(report(['ask', '--report', 'fonts'], 1), /the user wrote on "Decide: Fonts": "Show me a third option"\. Answer that with the new version: report ask --report fonts --answer/);
  assert.match(report(['ask', '--report', 'fonts', '--answer', 'Added.']), /^asked /);
  assert.match(report(['ask', '--report', 'fonts', '--answer', 'Again.'], 1), /no words of the user wait/);
  // A note with a pick may be a question too.
  answer('fonts', 'B: Fonts B — Slower?', 'Slower?');
  assert.match(news(), /^If you don't answer immediately/);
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
  assert.match(late, /^"Decide: Fonts" is closed: do what the user picked/);
  assert.match(late, gone);
  assert.match(late, /You made the user wait for 10 seconds\. Please, respond faster the next time\./);
  assert.match(ask('layout'), /^asked /);
});

test('decisions asked in one command are stacked at once, and one that fails its check holds back all of them', (t) => {
  const { report, news, shown, has, answer } = decisions(t);
  assert.match(report(['ask', '--report', 'colors', '--report', 'layout', '--report', 'fonts', '--new-decision']), /^asked .*Decide: Colors\nqueued .*Decide: Layout \(.*\nqueued .*Decide: Fonts \(/);
  assert.deepEqual(shown(), ['Colors']);
  assert.ok(has('layout', 'queued') && has('fonts', 'queued'));
  answer('colors', 'A: Colors A');
  news();
  report(['show-next-decision']);
  assert.deepEqual(shown(), ['Layout']);
  assert.match(report(['ask', '--report', 'fonts', '--report', 'fonts'], 1), /the same report twice/);
  assert.match(report(['ask', '--report', 'layout', '--report', 'fonts', '--answer', 'Yes'], 1), /--answer is for one report/);
});

test('one answer covers every message sent before it, and one that comes after it is asked for on its own', (t) => {
  const { dir, report, news, ask, answer, add } = decisions(t);
  const pending = () => news('nothing typed') + spawnSync(process.execPath, ['--input-type=module', '-e', `import { pendingQuestions } from './scripts/hooks/questions.ts';
    process.stdout.write(pendingQuestions({ dir: process.env.REPORT_TEST_STATE, terminalId: '' }).map(({ text }) => text).join('|'));`], { cwd: dir, encoding: 'utf8', env: { ...process.env, REPORT_TEST_STATE: join(dir, 'state') } }).stdout;
  ask('colors');
  answer('colors', 'Is it readable?', 'Is it readable?');
  news();
  const added = news(add('colors', 'In the dark too?'));
  assert.match(added, /^The user added this to "Decide: Colors"\. Answer it together with what they wrote before/);
  assert.match(added, /answer-question "<your answer>"/);
  assert.doesNotMatch(added, /^Q: /m);
  // While the agent is on it, too.
  report(['let-user-know-it-needs-time', 'Taking screenshots']);
  const working = news(add('colors', 'And on a phone?'));
  assert.match(working, /^The user added this to "Decide: Colors"/);
  // This one is on its way when the answer goes out.
  const late = add('colors', 'And in print?');
  assert.match(report(['answer-question', 'Yes, all of it.']), /^asked /);
  assert.equal(pending(), 'And in print?');
  assert.match(news(late), /^Q: And in print\?\nA: <your answer>/m);
});

test('an agent adds another message to a chat it answered already, also once the next decision is shown', (t) => {
  const { dir, report, news, ask, answer } = decisions(t);
  const said = () => readdirSync(join(dir, 'state', 'artifacts')).map((id) => join(dir, 'state', 'artifacts', id))
    .filter((folder) => /^question_id=chat-/m.test(readFileSync(join(folder, 'meta'), 'utf8')))
    .map((folder) => readFileSync(join(folder, 'file', readdirSync(join(folder, 'file'))[0]), 'utf8').trim()).sort();
  ask('colors');
  ask('layout');
  answer('colors', 'Is it readable?', 'Is it readable?');
  news();
  report(['answer-question', 'Probably yes.']);
  assert.match(report(['answer-question', 'I checked: no.']), /^Added to the chat of "Decide: Colors"/);
  assert.deepEqual(said(), ['I checked: no.', 'Probably yes.'], 'The first one stays as it was');
  report(['answer-question'], 1);
  answer('colors', 'A: Colors A');
  news();
  report(['show-next-decision']);
  assert.match(report(['answer-question', 'One thing more.']), /^Added to the chat of "Decide: Colors"/);
  assert.equal(said().length, 3);
});

test('a stack with a report that breaks a rule asks nothing', (t) => {
  const { report, store } = decisions(t);
  report(['option', '--report', 'layout', '--letter', 'C', '--name', 'Layout C', '--summary', 'C']);
  assert.match(report(['ask', '--report', 'colors', '--report', 'layout'], 1), /layout: NOT asked[\s\S]*None of them was asked/);
  assert.ok(!existsSync(store), 'Nothing was attached');
});

test('checking or changing a report leaves the page the user has open as it was asked', (t) => {
  const { store, report, folder, ask } = decisions(t);
  ask('colors');
  const page = () => readFileSync(join(folder('colors'), 'dir', 'report.html'), 'utf8');
  const asked = page();
  assert.match(asked, /"ask":\{"asked":true\}/, 'It takes a pick');
  report(['show', '--report', 'colors']);
  assert.equal(page(), asked, 'report show');
  // An ask the checks refuse: an option its steps say nothing of.
  report(['option', '--report', 'colors', '--letter', 'C', '--name', 'Colors C', '--summary', 'C']);
  assert.match(report(['ask', '--report', 'colors'], 1), /NOT asked/);
  assert.equal(page(), asked, 'a refused ask');
});

test('a decision the user just answered is not asked again before its agent heard the answer', (t) => {
  const { report, news, shown, ask, answer } = decisions(t);
  ask('colors');
  answer('colors', 'B: Colors B');
  assert.match(report(['ask', '--report', 'colors'], 1), /the user answered "Decide: Colors"/);
  assert.deepEqual(shown(), []);
  assert.match(news(), /^If you don't answer immediately/);
  assert.match(ask('colors'), /^asked /);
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
  assert.match(news('My answer on "Decide: Colors": A: Colors A'), /show-next-decision`: "Decide: Layout" opens/);
  report(['show-next-decision']);
  assert.deepEqual(shown(), ['Layout']);
});

test('words the user typed get an answer before their decision closes, also after "On it"', (t) => {
  const { store, report, news, shown, has, ask, answer } = decisions(t);
  const said = (words) => readdirSync(store).some((id) => existsSync(join(store, id, 'file')) && readdirSync(join(store, id, 'file')).some((file) => readFileSync(join(store, id, 'file', file), 'utf8') === `${words}\n`));
  ask('colors');
  ask('layout');
  answer('colors', 'Repeat every question', 'Repeat every question');
  assert.match(news(), /`show-next-decision "<your answer>"`: the user reads your answer there, and opens "Decide: Layout" from it\./);
  assert.match(report(['show-next-decision'], 1), /takes one text in quotes: your answer to what the user typed/);
  assert.ok(has('colors', 'held'), 'Refused: the page still waits');
  assert.match(report(['show-next-decision', 'Agreed, I do that now.']), /"Decide: Layout" is shown/);
  assert.ok(said('Agreed, I do that now.'));

  answer('layout', 'Is it fast?', 'Is it fast?');
  news();
  // Nothing queued: another question does not go out over words nobody answered.
  assert.match(report(['ask', '--report', 'fonts'], 1), /the user answered "Decide: Layout"/);
  report(['let-user-know-it-needs-time', 'Measuring']);
  assert.ok(said('On it: Measuring'));
  assert.match(report(['show-next-decision', 'Yes, 20 ms.']), /"Decide: Layout" is closed/);
  assert.ok(said('Done: Yes, 20 ms.'));
  assert.deepEqual(shown(), []);
  assert.ok(!has('layout', 'promised'));
});

// The user, 2026-12-24, on a redo that opened the next decision and came back last.
test('a decision its agent redoes closes, nothing else of the terminal opens meanwhile, and its new version comes first', (t) => {
  const { store, report, news, shown, ask, answer } = decisions(t);
  const said = (words) => readdirSync(store).some((id) => existsSync(join(store, id, 'file')) && readdirSync(join(store, id, 'file')).some((file) => readFileSync(join(store, id, 'file', file), 'utf8') === `${words}\n`));
  ask('colors');
  ask('layout');
  answer('colors', 'Redo it: no tint', 'Redo it: no tint');
  news();
  report(['let-user-know-it-needs-time', 'On it: new colors without the tint']);
  assert.ok(said('On it: new colors without the tint'), 'The label once');
  assert.deepEqual(shown(), []);
  // Asked meanwhile: behind the redone one. Built again from nothing: still nothing opens.
  assert.match(ask('fonts'), /^queued .*after "Decide: Colors"\)/);
  report(['remove', '--report', 'colors', '--whole-report']);
  assert.deepEqual(shown(), []);
  report(['new', '--report', 'colors', '--kind', 'decision', '--title', 'Colors', '--what-problem', 'Review']);
  for (const key of ['A', 'B']) report(['option', '--report', 'colors', '--letter', key, '--name', `Plain ${key}`, '--summary', key]);
  report(['steps', '--report', 'colors', '--step', 'Open', '--outcomes', 'One,Two']);
  assert.match(report(['ask', '--report', 'colors'], 1), /the user wrote on "Decide: Colors": "Redo it: no tint"/);
  assert.match(report(['ask', '--report', 'colors', '--answer', 'The tint is gone.']), /^asked /);
  assert.ok(said('Done: The tint is gone.'));
  for (const title of ['Colors', 'Layout', 'Fonts']) {
    assert.deepEqual(shown(), [title]);
    answer(title.toLowerCase(), 'A: it');
    report(['show-next-decision']);
  }

  // A pick alone closes the same way.
  ask('colors');
  ask('layout');
  answer('colors', 'B: Plain B');
  report(['let-user-know-it-needs-time', 'Building it']);
  assert.deepEqual(shown(), []);
  assert.match(report(['show-next-decision'], 1), /takes one text in quotes: what you did/);
  assert.match(report(['show-next-decision', 'Built.']), /"Decide: Layout" is shown/);
  assert.ok(said('Done: Built.'));
});

test('an answer to an agent in the middle of a turn is marked: no quick reply is expected', async (t) => {
  const { dir, folder, has, ask } = decisions(t);
  // The dashboard's own command, on this checkout's folder.
  const state = join(dir, '.local/state/github-ai-dashboard/checkouts', dir.replaceAll('/', '%'));
  mkdirSync(join(state, '..'), { recursive: true });
  symlinkSync(join(dir, 'state'), state);
  mkdirSync(join(dir, 'state/sessions'));
  for (const [name, turn, busy] of [['colors', 'working', true], ['layout', 'ended', false], ['fonts', '', false]]) {
    ask(name);
    const meta = join(folder(name), 'meta');
    // Asked outside tmux, a decision names no terminal.
    writeFileSync(meta, `${readFileSync(meta, 'utf8').replace(/^terminal_id=.*\n/m, '')}terminal_id=$7@${name}\n`);
    if (turn) writeFileSync(join(dir, `state/sessions/$7@${name}`), `${turn}\t1\n`);
    const said = spawnSync(process.execPath, ['--input-type=module', '-e', `import { answer } from ${JSON.stringify(new URL('../server/data/artifacts.ts', import.meta.url).href)};
      console.log('busy', await answer(process.argv[1], process.argv[2], 'A: One'));`, dir, folder(name).split('/').at(-1)], { cwd: dir, env: { ...process.env, HOME: dir }, encoding: 'utf8' });
    assert.match(said.stdout, new RegExp(`^busy ${busy}$`, 'm'), name + said.stdout + said.stderr);
    assert.equal(has(name, 'busy'), busy, name);
    assert.ok(has(name, 'answer') && has(name, 'held'), name);
  }
});
