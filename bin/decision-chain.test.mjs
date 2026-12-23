import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('decisions queue behind the one the user sees, and each pick asks the agent about the next', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'decision-chain-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const skill = new URL('../skills/github-ai-dashboard-superpowers/', import.meta.url);
  for (const path of ['scripts', 'rules', 'assets']) cpSync(new URL(path, skill), join(dir, path), { recursive: true });
  const env = { ...process.env, HOME: dir, REPORT_TEST_STATE: join(dir, 'state'), TMUX: '', CLAUDE_CODE_SESSION_ID: 'one', CHROME: join(dir, 'chrome') };
  writeFileSync(env.CHROME, '#!/bin/sh\necho ok\n', { mode: 0o755 });
  writeFileSync(join(dir, 'scripts/checkout-dir'), 'echo "$REPORT_TEST_STATE"\n');
  writeFileSync(join(dir, 'scripts/hooks/claude.ts'), 'export async function askJson() { return { found: [] }; }');
  const store = join(dir, 'state/artifacts');
  const run = (cmd, args, status = 0) => {
    const done = spawnSync(cmd, args, { cwd: dir, env, encoding: 'utf8' });
    assert.equal(done.status, status, done.stdout + done.stderr);
    return done.stdout + done.stderr;
  };
  const report = (args, status) => run(process.execPath, ['scripts/report', ...args], status);
  const news = () => run(process.execPath, ['--input-type=module', '-e', `import { takeUpdates } from './scripts/hooks/questions.ts';
    process.stdout.write(takeUpdates({ dir: process.env.REPORT_TEST_STATE, terminalId: '' }));`]);
  const folder = (name) => join(store, readFileSync(join(dir, 'state/reports', name, 'asking'), 'utf8'));
  const has = (name, mark) => existsSync(join(folder(name), mark));
  const shown = () => readdirSync(store).filter((id) => !['queued', 'answer', 'stopped'].some((mark) => existsSync(join(store, id, mark))))
    .map((id) => /^title=Decide: (.*)$/m.exec(readFileSync(join(store, id, 'meta'), 'utf8'))[1]);
  const ask = (name) => report(['ask', '--report', name]);
  const pick = (name, words) => writeFileSync(join(folder(name), 'answer'), words);
  run('git', ['init', '-q']);
  run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-qm', 'base']);
  for (const title of ['Colors', 'Layout', 'Fonts']) {
    const name = title.toLowerCase();
    report(['new', '--report', name, '--kind', 'decision', '--title', title, '--what-problem', 'Review']);
    for (const key of ['A', 'B']) report(['option', '--report', name, '--letter', key, '--name', `${title} ${key}`, '--summary', key]);
    report(['steps', '--report', name, '--step', 'Open', '--outcomes', 'One,Two']);
  }

  assert.match(ask('colors'), /^asked /);
  assert.match(ask('layout'), /^queued .*after "Decide: Colors"\)/);
  assert.match(ask('fonts'), /^queued /);
  // Asked again, a queued decision keeps its place, and the shown one stays shown.
  assert.match(ask('layout'), /^queued /);
  assert.match(ask('colors'), /^asked /);
  assert.deepEqual(shown(), ['Colors']);

  pick('colors', 'B: Colors B');
  assert.match(report(['ask', '--report', 'fonts'], 1), /the user picked and waits/);
  const told = news();
  assert.match(told, /^User picked "B: Colors B" for "Decide: Colors"\. React quickly, can we show "Decide: Layout" or do you need to rebuild it\? Respond with `node .*report rebuild yes`.*The user is waiting!$/);
  assert.equal(news(), '', 'Told once');
  assert.match(report(['rebuild', 'no']), /"Decide: Layout" is shown/);
  assert.deepEqual(shown(), ['Layout']);
  assert.match(report(['rebuild', 'yes']), /No queued decision waits/);
  assert.ok(!has('fonts', 'stopped'), 'A late yes discards nothing');

  // Taken back unanswered: no pick can have changed the next one.
  report(['withdraw', '--report', 'layout']);
  assert.deepEqual(shown(), ['Fonts']);

  ask('colors');
  ask('layout');
  pick('fonts', 'Show me a third option');
  assert.match(news(), /^User replied "Show me a third option" for "Decide: Fonts"\. React quickly, can we show "Decide: Colors"/);
  const gone = /"Decide: Colors", "Decide: Layout" were discarded, queue them again using `report ask --report colors`, `report ask --report layout` if you want them to reach the user\./;
  assert.match(report(['rebuild', 'yes']), gone);
  assert.deepEqual(shown(), []);
  assert.equal(news(), '');

  // Too slow: the dashboard discarded the queue (discardQueue in server/data/artifacts.ts). The pick is told as the last one's is.
  ask('fonts');
  ask('colors');
  ask('layout');
  pick('fonts', 'A: Fonts A');
  for (const name of ['colors', 'layout']) writeFileSync(join(folder(name), 'stopped'), 'no answer in 10 seconds');
  const late = news();
  assert.match(late, /^The user picked on "Decide: Fonts":\n\nA: Fonts A/);
  assert.match(late, gone);
  assert.match(late, /You made the user wait for 10 seconds\. Please, respond faster the next time\./);
  assert.match(ask('layout'), /^asked /);
});
