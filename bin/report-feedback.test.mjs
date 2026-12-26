import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/** The real `report`, in a copy of the skill that takes this process for a terminal the dashboard opened. */
function reportScript(t) {
  const skill = realpathSync(mkdtempSync(join(tmpdir(), 'skill-')));
  t.after(() => rmSync(skill, { recursive: true, force: true }));
  for (const path of ['scripts', 'assets']) cpSync(new URL(`../skills/github-ai-dashboard-superpowers/${path}`, import.meta.url), join(skill, path), { recursive: true });
  writeFileSync(join(skill, 'scripts/dashboard-terminal'), 'echo %1\n');
  return join(skill, 'scripts/report');
}

test('one AI verdict per report and agent session', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'report-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const skill = new URL('../skills/github-ai-dashboard-superpowers/', import.meta.url);
  for (const path of ['scripts', 'rules/report']) cpSync(new URL(path, skill), join(dir, path), { recursive: true });
  writeFileSync(join(dir, 'scripts/hooks/claude.ts'), `
    import { appendFileSync } from 'node:fs';
    export async function askJson() {
      appendFileSync('calls', process.env.RESULT + '\\n');
      if (process.env.RESULT === 'invalid') return {};
      return { found: process.env.RESULT === 'reject' ? ['Missing tradeoff'] : [] };
    }`);
  function ask(report, session, result, status = 0) {
    mkdirSync(join(dir, report), { recursive: true });
    writeFileSync(join(dir, report, 'report.md'), result);
    const run = spawnSync(process.execPath, ['scripts/hooks/report-check.ts', report, 'Title'], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, CLAUDE_CODE_SESSION_ID: session, RESULT: result },
    });
    assert.equal(run.status, status, run.stderr);
    return run.stdout;
  }
  assert.match(ask('first', 'a', 'reject', 1), /Missing tradeoff/);
  assert.equal(ask('first', 'a', 'revised'), '');
  ask('first', 'b', 'pass');
  ask('first', 'b', 'again');
  ask('second', 'a', 'invalid', 1);
  ask('second', 'a', 'pass');
  assert.equal(readFileSync(join(dir, 'calls'), 'utf8'), 'reject\npass\ninvalid\npass\n');
});

test('one review uses the active thread and a reset excludes earlier discussions', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'decision-thread-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const skill = new URL('../skills/github-ai-dashboard-superpowers/', import.meta.url);
  for (const path of ['scripts', 'rules', 'assets']) cpSync(new URL(path, skill), join(dir, path), { recursive: true });
  const machine = join(dir, 'home/.local/state/github-ai-dashboard');
  mkdirSync(machine, { recursive: true });
  writeFileSync(join(machine, 'dashboard.json'), '{"machine":"test","port":7777}');
  writeFileSync(join(machine, 'ports.md'), '3000\tme\t1\n');
  const env = { ...process.env, HOME: join(dir, 'home'), REPORT_TEST_STATE: join(dir, 'state'), TMUX: '', CLAUDE_CODE_SESSION_ID: 'one', CHROME: join(dir, 'chrome') };
  writeFileSync(env.CHROME, '#!/bin/sh\necho ok\n', { mode: 0o755 });
  writeFileSync(join(dir, 'scripts/checkout-dir'), 'echo "$REPORT_TEST_STATE"\n');
  writeFileSync(join(dir, 'scripts/dashboard-terminal'), 'echo %1\n');
  writeFileSync(join(dir, 'scripts/hooks/claude.ts'), `
    import { appendFileSync } from 'node:fs';
    export async function askJson(prompt, system) {
      appendFileSync('calls', JSON.stringify({prompt, system}) + '\\n');
      return {found: prompt.includes('Current decision:\\n### Decide: Theme') ? ['Use --new-decision for the theme question.'] : []};
    }`);
  function run(cmd, args, status = 0) {
    const result = spawnSync(cmd, args, { cwd: dir, env, encoding: 'utf8' });
    assert.equal(result.status, status, result.stdout + result.stderr);
    return result.stdout;
  }
  const report = (cmd, args = [], status) => run(process.execPath, ['scripts/report', cmd, '--report', 'review', ...args], status);
  const calls = () => readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const latest = () => join(dir, 'state/artifacts', readFileSync(join(dir, 'state/reports/review/asking'), 'utf8'));
  run('git', ['init', '-q']);
  run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-qm', 'base']);
  report('new', ['--kind', 'decision', '--title', 'Run tests?', '--what-problem', 'Review timing']);
  for (const key of ['A', 'B']) report('option', ['--letter', key, '--name', key, '--summary', key]);
  report('steps', ['--step', 'Open PR', '--outcomes', 'Now,Later']);
  report('ask');
  writeFileSync(join(latest(), 'answer'), 'How long?');
  run(process.execPath, ['--input-type=module', '-e', `
    import { publishMessage } from './scripts/hooks/questions.ts';
    const where = { dir: process.env.REPORT_TEST_STATE, terminalId: '', name: 'test' };
    publishMessage(where, process.cwd(), 'Q: How long?\\nA: Twenty minutes', Date.now());
  `]);
  report('set', ['--title', 'Wait for tests?']);
  report('ask');
  assert.equal(calls().length, 1);
  assert.match(calls()[0].prompt, /\nForwarded ports: 7777, 3000\n/);
  env.CLAUDE_CODE_SESSION_ID = 'two';
  report('set', ['--title', 'Theme', '--what-problem', 'Contrast']);
  const prior = latest();
  assert.match(report('ask', [], 1), /--new-decision/);
  assert.equal(latest(), prior);
  const reportPrompt = calls()[1].prompt;
  for (const text of ['Run tests?', 'Wait for tests?', 'How long?', 'Twenty minutes', 'Can the user choose confidently']) {
    assert.ok(reportPrompt.includes(text), text);
  }
  report('ask');
  assert.equal(calls().length, 2);
  const other = (cmd, ...args) => run(process.execPath, ['scripts/report', cmd, '--report', 'layout', ...args]);
  other('new', '--kind', 'decision', '--title', 'Layout', '--what-problem', 'Spacing');
  for (const key of ['A', 'B']) other('option', '--letter', key, '--name', key, '--summary', key);
  other('steps', '--step', 'Open PR', '--outcomes', 'Wide,Narrow');
  // The first version has an answer, but the newest is still pending: its page would be overwritten.
  report('ask', ['--new-decision'], 1);
  assert.equal(calls().length, 2);
  report('withdraw');
  report('ask', ['--new-decision']);
  assert.equal(calls().length, 2);
  env.CLAUDE_CODE_SESSION_ID = 'three';
  report('set', ['--title', 'Colors']);
  report('ask');
  assert.match(calls()[2].prompt, /Theme/);
  assert.match(calls()[2].prompt, /Can the user choose confidently/);
  assert.doesNotMatch(calls()[2].prompt, /Twenty minutes|How long\?|Run tests\?/);
  // Built while the agent stood in another checkout: its folder is there, and here lies an older one of that name, with a key of its own.
  const built = join(dir, 'elsewhere/review'), here = join(dir, 'state/reports/review'), first = latest();
  cpSync(here, built, { recursive: true });
  unlinkSync(join(first, 'dir'));
  symlinkSync(built, join(first, 'dir'));
  writeFileSync(join(here, 'key'), 'f'.repeat(48));
  writeFileSync(join(first, 'answer'), 'Which colors?');
  writeFileSync(join(first, 'chat-question'), 'Which colors?');
  writeFileSync(join(first, 'held'), '');
  const [, id] = /^asked (\S+):/m.exec(run(process.execPath, ['scripts/report', 'answer-question', 'Red and blue']));
  const again = join(dir, 'state/artifacts', id);
  assert.equal(readFileSync(join(again, 'dir/key'), 'utf8'), JSON.parse(readFileSync(join(again, 'ask'), 'utf8')).key, 'the page sends a key the dashboard refuses, and opens read-only');
  writeFileSync(join(again, 'answer'), 'A');
  // A pending decision belonging to another terminal must not block this one.
  const foreign = join(dir, 'state/artifacts/20260101-000000-1');
  mkdirSync(foreign);
  writeFileSync(join(foreign, 'meta'), 'file=other.html\nterminal_id=another\ntitle=Other\n');
  writeFileSync(join(foreign, 'ask'), '{}');
  assert.match(other('ask'), /asked .*Layout/);
  other('withdraw');
});

test('a report shows the change of a file in another repository, named by its full path', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'other-repository-')));
  const script = reportScript(t);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const own = join(dir, 'own'), other = join(dir, 'other');
  const git = (cwd, ...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd }).status, 0);
  for (const repo of [own, other]) { mkdirSync(join(repo, 'src'), { recursive: true }); git(repo, 'init', '-q'); writeFileSync(join(repo, 'src/a.js'), 'const a = 1;\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'one'); }
  writeFileSync(join(other, 'src/a.js'), 'const a = 2;\n');
  const report = (...args) => {
    const run = spawnSync(process.execPath, [script, ...args], { cwd: own, encoding: 'utf8', env: { ...process.env, HOME: dir, TMUX: '' } });
    return run.stdout + run.stderr;
  };
  report('new', '--report', 'fix', '--kind', 'change', '--title', 'Fix', '--what-problem', 'Broken');
  assert.match(report('code', '--report', 'fix', '--file', join(other, 'src/a.js')), /added s1/);
  assert.match(report('code', '--report', 'fix', '--file', 'src/a.js'), /no difference between HEAD and worktree/);
  assert.match(report('code', '--report', 'fix', '--file', join(other, 'src/b.js')), /no such file in HEAD or worktree/);
  assert.match(report('code', '--report', 'fix', '--file', join(dir, 'c.js')), /not in a git checkout/);
});

test('a decision has one side per option for all it shows: more sides remake it, and a shared change stands in the options that carry it', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sides-')));
  const script = reportScript(t);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const args of [['init', '-q'], ['add', '.'], ['commit', '-qm', 'one']]) {
    writeFileSync(join(dir, 'a.js'), 'const food = "cat";\n');
    assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir }).status, 0);
  }
  writeFileSync(join(dir, 'a.js'), 'const food = "dog";\n');
  const report = (command, ...args) => {
    const run = spawnSync(process.execPath, [script, command, '--report', 'food', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, HOME: dir, TMUX: '' } });
    return run.stdout + run.stderr;
  };
  const option = (letter) => report('option', '--letter', letter, '--name', `Food ${letter}`, '--summary', 'Feeds the dog');
  report('new', '--kind', 'decision', '--title', 'What does the dog eat?', '--what-problem', 'Cat food');
  option('A'); option('B');
  const three = ['HEAD', 'worktree', 'HEAD'].flatMap((version) => ['--option-version', version]);
  for (const more of [report('code', '--file', 'a.js', ...three), report('steps', '--step', 'Call the dog', '--outcomes', 'one,two,three'), report('measure', '--how', 'counted', '--row-label', 'Bowls', '--values', '1,2,3')]) {
    assert.match(more, /Remake this decision with 3 options.*attach nothing beside it: report option --report food --letter C/);
  }
  assert.match(report('code', '--file', 'a.js', '--changed-in', 'B'), /added s1/);
  option('C');
  assert.match(report('show'), /s1: its code has 2 sides and the report 3 options: remove it .* add it again/);
  report('remove', '--part', 's1');
  assert.match(report('code', '--file', 'a.js'), /name the options that carry the change \(--changed-in B --changed-in C\)/);
  assert.match(report('code', '--file', 'a.js', '--changed-in', 'D'), /the options are A, B, C/);
  assert.match(report('code', '--file', 'a.js', '--changed-in', 'B', '--changed-in', 'C'), /added s/);
  assert.match(report('show'), /a\.js \(HEAD \| worktree \| worktree\)/);
});
