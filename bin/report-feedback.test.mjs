import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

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
  writeFileSync(join(machine, 'dashboard.json'), '{"machine":"test","artifactsPort":7778}');
  writeFileSync(join(machine, 'ports.md'), '3000\tme\t1\n');
  const env = { ...process.env, HOME: join(dir, 'home'), REPORT_TEST_STATE: join(dir, 'state'), TMUX: '', CLAUDE_CODE_SESSION_ID: 'one', CHROME: join(dir, 'chrome') };
  writeFileSync(env.CHROME, '#!/bin/sh\necho ok\n', { mode: 0o755 });
  writeFileSync(join(dir, 'scripts/checkout-dir'), 'echo "$REPORT_TEST_STATE"\n');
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
    import { pendingQuestions, publishAnswers } from './scripts/hooks/questions.ts';
    const where = { dir: process.env.REPORT_TEST_STATE, terminalId: '', name: 'test' };
    publishAnswers(where, process.cwd(), 'Q: How long?\\nA: Twenty minutes', pendingQuestions(where));
  `]);
  report('set', ['--title', 'Wait for tests?']);
  report('ask');
  assert.equal(calls().length, 1);
  assert.match(calls()[0].prompt, /\nForwarded ports: 7777, 7778, 3000\n/);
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
  // The first version has an answer, but the newest is still pending.
  function blocked(args) {
    const failure = spawnSync(process.execPath, ['scripts/report', 'ask', ...args], { cwd: dir, encoding: 'utf8', env });
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /Theme.*after the user answers.*report withdraw --report review/);
    assert.match(failure.stderr, /Do not restate the question in prose.*stop hook/);
  }
  const other = (cmd, ...args) => run(process.execPath, ['scripts/report', cmd, '--report', 'layout', ...args]);
  other('new', '--kind', 'decision', '--title', 'Layout', '--what-problem', 'Spacing');
  for (const key of ['A', 'B']) other('option', '--letter', key, '--name', key, '--summary', key);
  other('steps', '--step', 'Open PR', '--outcomes', 'Wide,Narrow');
  blocked(['--report', 'layout']);
  blocked(['--report', 'review', '--new-decision']);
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
  writeFileSync(join(latest(), 'answer'), 'A');
  // A pending decision belonging to another terminal must not block this one.
  const foreign = join(dir, 'state/artifacts/20260101-000000-1');
  mkdirSync(foreign);
  writeFileSync(join(foreign, 'meta'), 'file=other.html\nterminal_id=another\ntitle=Other\n');
  writeFileSync(join(foreign, 'ask'), '{}');
  assert.match(other('ask'), /asked .*Layout/);
  other('withdraw');
});
