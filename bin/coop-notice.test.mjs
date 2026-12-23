import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/** The skill in a throwaway checkout, its terminal and its state folder stand-ins. */
function checkout(t) {
  const dir = mkdtempSync(join(tmpdir(), 'coop-notice-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = join(dir, 'state');
  for (const name of ['scripts', 'rules']) cpSync(new URL(`../skills/github-ai-dashboard-superpowers/${name}`, import.meta.url), join(dir, name), { recursive: true });
  writeFileSync(join(dir, 'scripts/checkout-dir'), `echo '${state}'\n`);
  writeFileSync(join(dir, 'scripts/dashboard-terminal'), 'echo %1\n');
  writeFileSync(join(dir, 'scripts/tmux'), `case "$*" in *session_name*|*'#S'*) printf '$1\\t1\\tdemo\\n';; *) printf '$1@1\\n';; esac\n`);
  const env = { ...process.env, TMUX: 'fake', TMUX_PANE: '%1' };
  delete env.GHD_STOP_HOOK;
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const hook = (script, input) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [`scripts/hooks/${script}.ts`],
      { cwd: dir, env, encoding: 'utf8', input: JSON.stringify({ cwd: dir, ...input }) });
    assert.equal(status, 0, stderr);
    return stdout && JSON.parse(stdout);
  };
  return { dir, state, hook };
}

test('an agent\'s first prompt carries the end of the cooperation log, and later ones only news of it', (t) => {
  const { state, hook } = checkout(t), log = join(state, 'cooperation.md');
  const told = (event, session) => {
    const out = hook('notices', { hook_event_name: event, session_id: session });
    return out && out.hookSpecificOutput.additionalContext.split('\n');
  };
  const line = (n) => `2026-12-23 12:00 [other] line ${n}`;

  assert.equal(told('UserPromptSubmit', 'one'), '', 'No log, nothing to tell');
  mkdirSync(state, { recursive: true });
  writeFileSync(log, Array.from({ length: 70 }, (_, i) => line(i + 1) + '\n').join(''));
  const first = told('UserPromptSubmit', 'one');
  assert.deepEqual(first.slice(1, -1), Array.from({ length: 50 }, (_, i) => line(i + 21)));
  assert.match(first.at(-1), /^\(run `sh .*coop read 200` if you need to see older logs\)$/);
  assert.equal(told('UserPromptSubmit', 'one'), '', 'Told once in a session');
  assert.equal(told('PostToolUse', 'one'), '');
  appendFileSync(log, line(71) + '\n');
  assert.match(told('PostToolUse', 'one')[0], /^New messages from other agents \(1\)/);
  assert.equal(told('UserPromptSubmit', 'two').at(-2), line(71), 'A new session in the same terminal has read nothing');
});

test('an agent that left a server running is told to log its PID, until it logs it or the server ends', (t) => {
  const { dir, hook } = checkout(t);
  // The judge, scripted: it lists what the hook marked as running in the background.
  writeFileSync(join(dir, 'scripts/hooks/claude.ts'), `
    export async function askJson(prompt, system, what) {
      if (what === 'stop turn') return { stalled: [], needs: [], 'attachment-required': [] };
      return { edited: [], ran: [], started: [...prompt.split('<unlogged-actions>').at(-1).matchAll(/^Bash \\(in the background\\): (.*)$/gm)].map((m) => m[1]) };
    }
  `);
  const transcript = join(dir, 'transcript.jsonl');
  const ran = (command, background) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(),
    message: { content: [{ type: 'tool_use', id: command, name: 'Bash', input: { command, run_in_background: background } }] } });
  const refusal = (...entries) => {
    writeFileSync(transcript, entries.join('\n'));
    return hook('stop-hook', { session_id: 'one', transcript_path: transcript, last_assistant_message: 'Done.' }).reason;
  };
  const server = ran('python3 -m http.server 8931', true);
  const said = (content) => JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { content } });
  const began = said([{ type: 'tool_result', tool_use_id: 'python3 -m http.server 8931', content: 'Command running in background with ID: abc1' }]);
  const pidless = ran('sh scripts/coop log me "Demo on 8931"');
  assert.match(refusal(server), /You started `python3 -m http\.server 8931`\. Log its PID with `coop log <your name> "… PID <pid>"`, so another agent can kill it\./);
  assert.match(refusal(server, began, pidless), /You started `python3/, 'A log line without the PID does not settle it');
  assert.doesNotMatch(refusal(server, began, pidless, ran('sh scripts/coop log me "Demo on 8931, PID 42"')), /PID/);
  assert.doesNotMatch(refusal(server, began, pidless, said('<task-notification><task-id>abc1</task-id></task-notification>')), /PID/);
  assert.doesNotMatch(refusal(ran('sh scripts/updates wait', true), pidless), /PID/);
  for (const over of ['(yarn a) & (yarn b) &\nwait', 'bin/dev & sleep 5; curl localhost; kill $!']) assert.doesNotMatch(refusal(ran(over), pidless), /PID/, over);
  // Two left running: each needs its own PID.
  const logs = (text) => refusal(server, ran('shaka-perf compare', true), ran('tail -f x.log', true), ran(`sh scripts/coop log me "${text}"`));
  const asked = (text) => (logs(text).match(/You started `[^`]*`/g) ?? []).length;
  assert.equal(asked('Demo and perf run, no PID yet'), 2);
  assert.equal(asked('Perf run, PID 42, 10 min'), 1);
  assert.match(logs('Perf run, PID 42'), /You started `python3/, 'The one named is the latest started');
  for (const both of ['Demo PID 41, perf PID 42', 'PIDs 41 and 42', 'PIDs 41 (port 8931), 42 (perf)', 'demo pid=$DEMO, perf pid=$!']) assert.equal(asked(both), 0, both);
  assert.match(refusal(ran('bin/dev > dev.log 2>&1 & sh scripts/coop log me "Dev server up"')), /You started `bin\/dev/, 'Started and logged in one command');
});
