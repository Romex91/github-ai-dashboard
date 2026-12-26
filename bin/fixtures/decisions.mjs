// Three decisions, Colors, Layout and Fonts, built with the real `report` in a throwaway checkout. No model is asked, and Chrome is a stand-in.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export function decisions(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'decision-chain-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const skill = new URL('../../skills/github-ai-dashboard-superpowers/', import.meta.url);
  for (const path of ['scripts', 'rules', 'assets']) cpSync(new URL(path, skill), join(dir, path), { recursive: true });
  const env = { ...process.env, HOME: dir, REPORT_TEST_STATE: join(dir, 'state'), TMUX: '', CLAUDE_CODE_SESSION_ID: 'one', CHROME: join(dir, 'chrome') };
  writeFileSync(env.CHROME, '#!/bin/sh\necho ok\n', { mode: 0o755 });
  writeFileSync(join(dir, 'scripts/checkout-dir'), 'echo "$REPORT_TEST_STATE"\n');
  writeFileSync(join(dir, 'scripts/dashboard-terminal'), 'echo %1\n');
  writeFileSync(join(dir, 'scripts/hooks/claude.ts'), 'export async function askJson() { return { found: [] }; }');
  const store = join(dir, 'state/artifacts');
  const run = (cmd, args, status = 0) => {
    const done = spawnSync(cmd, args, { cwd: dir, env, encoding: 'utf8' });
    assert.equal(done.status, status, done.stdout + done.stderr);
    return done.stdout + done.stderr;
  };
  const report = (args, status) => run(process.execPath, ['scripts/report', ...args], status);
  // What the dashboard typed last for the user, and what the hook adds to it. After a tool there is no message.
  let typed = '';
  const news = (prompt = typed) => run(process.execPath, ['--input-type=module', '-e', `import { takeUpdates } from './scripts/hooks/questions.ts';
    process.stdout.write(takeUpdates({ dir: process.env.REPORT_TEST_STATE, terminalId: '' }, process.argv[1]));`, prompt]);
  const folder = (name) => join(store, readFileSync(join(dir, 'state/reports', name, 'asking'), 'utf8'));
  const has = (name, mark) => existsSync(join(folder(name), mark));
  const shown = () => readdirSync(store).filter((id) => !['queued', 'answer', 'stopped'].some((mark) => existsSync(join(store, id, mark))))
    .flatMap((id) => /^title=Decide: (.*)$/m.exec(readFileSync(join(store, id, 'meta'), 'utf8'))?.[1] ?? []);
  const ask = (name) => report(['ask', '--report', name]);
  // As the dashboard writes an answer: words are kept apart, and `held` keeps the page open (answer in server/data/artifacts.ts).
  const answer = (name, text, words = '') => { for (const [mark, said] of [...(words ? [['chat-question', words]] : []), ['held', ''], ['answer', text]]) writeFileSync(join(folder(name), mark), said); typed = `My answer on "${/^title=(.*)$/m.exec(readFileSync(join(folder(name), 'meta'), 'utf8'))[1]}": ${text}`; };
  // More words while the agent has not answered: as `say` in github-service.ts leaves them. Returns what the dashboard types.
  const add = (name, words) => { const more = join(folder(name), 'followups'); mkdirSync(more, { recursive: true }); writeFileSync(join(more, `${Date.now()}-${readdirSync(more).length + 1}.md`), words); return `My reply on "${/^title=(.*)$/m.exec(readFileSync(join(folder(name), 'meta'), 'utf8'))[1]}": ${words}`; };
  mkdirSync(join(dir, 'state'));
  writeFileSync(join(dir, 'state/dashboard.json'), JSON.stringify({ machine: 'example', port: 7777 }));
  run('git', ['init', '-q']);
  run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-qm', 'base']);
  for (const title of ['Colors', 'Layout', 'Fonts']) {
    const name = title.toLowerCase();
    report(['new', '--report', name, '--kind', 'decision', '--title', title, '--what-problem', 'Review']);
    for (const key of ['A', 'B']) report(['option', '--report', name, '--letter', key, '--name', `${title} ${key}`, '--summary', key]);
    report(['steps', '--report', name, '--step', 'Open', '--outcomes', 'One,Two']);
  }
  return { dir, store, message: () => typed, report, news, folder, has, shown, ask, answer, add };
}
