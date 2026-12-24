import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

test('hooks and dashboard preserve exact questions and settle replies individually', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'question-format-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = join(dir, 'state'), terminalId = '$1@1';
  const skill = new URL('../skills/github-ai-dashboard-superpowers/', import.meta.url);
  for (const name of ['scripts', 'rules']) cpSync(new URL(name, skill), join(dir, name), { recursive: true });
  const env = { ...process.env, QUESTION_TEST_STATE: state, TMUX: 'fake', TMUX_PANE: '%1' };
  delete env.GHD_STOP_HOOK;
  function run(command, args, input = '') {
    const result = spawnSync(command, args, { cwd: dir, input, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  writeFileSync(join(dir, 'scripts/checkout-dir'), 'printf "%s\\n" "$QUESTION_TEST_STATE"\n');
  writeFileSync(join(dir, 'scripts/dashboard-terminal'), 'echo %1\n');
  writeFileSync(join(dir, 'scripts/tmux'), `case "$*" in *session_name*|*'#S'*) printf '$1\\t1\\tdemo\\n';; *) printf '$1@1\\n';; esac\n`);
  writeFileSync(join(dir, 'scripts/artifact'), 'echo https://example.org/artifact\n');
  writeFileSync(join(dir, 'scripts/hooks/claude.ts'), `
    import { readFileSync, writeFileSync } from 'node:fs';
    export async function askJson(prompt, system, what) {
      if (what === 'stop turn') return {stalled: [], needs: [], 'attachment-required': []};
      if (what === 'start questions') writeFileSync(${JSON.stringify(join(dir, 'during'))}, readFileSync(${JSON.stringify(join(state, 'questions', terminalId + '.json'))}));
      if (what === 'start questions' && prompt.endsWith('Dude!')) await new Promise(resolve => setTimeout(resolve, 60_000));
      if (what === 'start questions' && prompt.endsWith('Again? Again?')) return {found: ['Again?', 'Again?']};
      return {found: what === 'start questions' ? ['ChatGBT, where is my glasses', 'Second  question?'] : []};
    }
  `);
  run('git', ['init', '-q']);
  run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-qm', 'base']);
  const transcript = join(dir, 'transcript.jsonl');
  const hook = { session_id: 'session', cwd: dir, transcript_path: transcript };
  const message = 'ChatGBT, where is my glasses\nSecond  question?';
  const start = JSON.parse(run(process.execPath, ['scripts/hooks/prompt-questions.ts'], JSON.stringify({ ...hook, prompt: message })));
  assert.match(start.hookSpecificOutput.additionalContext, /Q: ChatGBT, where is my glasses\nA: <your answer>/);
  assert.match(start.hookSpecificOutput.additionalContext, /Q: Second  question\?/);
  const listed = path => JSON.parse(readFileSync(path, 'utf8')).questions.map(q => q.text);
  assert.deepEqual(listed(join(dir, 'during')), [message], 'The whole message is listed before the model reads it');
  assert.deepEqual(listed(join(state, 'questions', terminalId + '.json')), message.split('\n'));
  assert.doesNotMatch(start.hookSpecificOutput.additionalContext, /final response/);
  const assistant = text => ({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text }] } });
  const writeTranscript = (...entries) => writeFileSync(transcript, entries.map(entry => JSON.stringify(entry)).join('\n'));
  const toolEvent = (script, event) => run(process.execPath, [`scripts/hooks/${script}.ts`], JSON.stringify({ ...hook, hook_event_name: event }));
  function stop(text) {
    writeTranscript(assistant(text));
    const output = run(process.execPath, ['scripts/hooks/stop-hook.ts'], JSON.stringify({ ...hook, last_assistant_message: text, stop_hook_active: true }));
    return output ? JSON.parse(output) : null;
  }
  const malformed = stop('Q: ChatGPT, where are my glasses?\nA: In the bag.');
  assert.match(malformed.reason, /Q: ChatGBT, where is my glasses/);
  const old = { ...assistant('Q: ChatGBT, where is my glasses\nA: Last month.'), timestamp: '2000-01-01T00:00:00Z' };
  writeTranscript(old, { type: 'user', message: { content: 'Q: ChatGBT, where is my glasses\nA: This was typed by the user.' } });
  toolEvent('notices', 'PostToolUse');
  assert.ok(!existsSync(join(state, 'artifacts')), 'History and user text must not answer a new question');
  writeTranscript(old, assistant('Q: ChatGBT, where is my glasses\nA: On the shelf.'));
  toolEvent('turn-state', 'PreToolUse');
  assert.equal(readdirSync(join(state, 'artifacts')).length, 1, 'The answer appears before the tool runs');
  toolEvent('notices', 'PostToolUse');
  assert.equal(readdirSync(join(state, 'artifacts')).length, 1, 'Repeated hook reads publish once');
  const partial = stop('I am still checking.');
  assert.match(partial.reason, /Q: Second  question\?/);
  assert.doesNotMatch(partial.reason, /ChatGBT/);
  assert.equal(stop('Q: Second  question?\nA: The second answer.'), null);

  // Exercise the real dashboard registration and listing shell commands against this fixture.
  for (const path of ['server/data', 'server/lib', 'shared']) mkdirSync(join(dir, path), { recursive: true });
  cpSync(new URL('../server/data/artifacts.ts', import.meta.url), join(dir, 'server/data/artifacts.ts'));
  cpSync(new URL('../shared/types.ts', import.meta.url), join(dir, 'shared/types.ts'));
  writeFileSync(join(dir, 'server/lib/helpers.ts'), `
    import { execFileSync } from 'node:child_process';
    export async function runIn(addr, command, args) {
      return execFileSync(command, args, {cwd: ${JSON.stringify(dir)}, encoding: 'utf8'});
    }
  `);
  writeFileSync(join(dir, 'server/data/checkout-dir.ts'), `export const DIR = ${JSON.stringify(`d='${state}'`)};`);
  const api = await import(pathToFileURL(join(dir, 'server/data/artifacts.ts')));
  const artifact = readdirSync(join(state, 'artifacts')).find(id => readFileSync(join(state, 'artifacts', id, 'meta'), 'utf8').includes('title=ChatGBT'));
  const at = Date.now();
  await api.reply(dir, artifact, ' First reply  ', at);
  await api.reply(dir, artifact, 'Second reply\nwith a typo teh', at);
  const decision = join(state, 'artifacts', '20260101-010101-500');
  mkdirSync(join(decision, 'file'), { recursive: true });
  writeFileSync(join(decision, 'file', 'layout.html'), '');
  writeFileSync(join(decision, 'meta'), `terminal_id=${terminalId}\ntitle=Pick a layout\nfile=layout.html\ncreated=2026-01-01T01:01:01Z\n`);
  writeFileSync(join(decision, 'ask'), '{"options":[{"key":"A","name":"Tabs"}]}');
  await api.answer(dir, '20260101-010101-500', 'A: Tabs — Shoud we\nkeep the menu?', 'Shoud we\nkeep the menu?');
  // Its agent moved on (report show-next-decision): the words are still a question to answer.
  rmSync(join(decision, 'held'));

  const purePick = join(state, 'artifacts', '20260101-010102-501');
  mkdirSync(join(purePick, 'file'), { recursive: true });
  writeFileSync(join(purePick, 'file', 'pure.html'), '');
  writeFileSync(join(purePick, 'meta'), `terminal_id=${terminalId}\ntitle=Pick only\nfile=pure.html\ncreated=2026-01-01T01:01:02Z\n`);
  writeFileSync(join(purePick, 'ask'), '{"options":[{"key":"A","name":"Tabs"}]}');
  await api.answer(dir, '20260101-010102-501', 'A: Tabs');
  rmSync(join(purePick, 'held'));
  // The dashboard typed the last one: the hook hands over the words with what to do, once, and takes no typed answer for a new question.
  const typed = JSON.stringify({ ...hook, hook_event_name: 'UserPromptSubmit', prompt: 'My answer on "Decide: Menu": Shoud we\nkeep the menu?' });
  assert.equal(run(process.execPath, ['scripts/hooks/prompt-questions.ts'], typed), '');
  const told = () => { const out = run(process.execPath, ['scripts/hooks/notices.ts'], typed); return out && JSON.parse(out).hookSpecificOutput.additionalContext; };
  const notice = told();
  assert.match(notice, /Q:  First reply  \nA:/);
  assert.match(notice, /Q: Second reply\nwith a typo teh\nA:/);
  assert.match(notice, /Q: Shoud we\nkeep the menu\?\nA:/);
  assert.doesNotMatch(notice, /^Q: A: Tabs/m);
  assert.doesNotMatch(told(), /First reply|Tabs/, 'Told once');
  const oneReply = stop('Q:  First reply  \nA: First response.');
  assert.doesNotMatch(oneReply.reason, /First reply/);
  assert.match(oneReply.reason, /Second reply/);
  let visible = await api.overview(null, [dir]);
  assert.ok(visible.some(row => row.artifact.question?.startsWith('ChatGBT') && row.artifact.replied));
  assert.equal(stop('Q: Second reply\nwith a typo teh\nA: Second response.\n\nQ: Shoud we\nkeep the menu?\nA: Yes.\nhttps://example.org/artifact'), null);
  visible = await api.overview(null, [dir]);
  assert.ok(!visible.some(row => row.artifact.replied));
  assert.ok(visible.some(row => row.artifact.questionId === 'chat-20260101-010101-500'));
  assert.equal((await api.replies(dir, [artifact])).length, 2);

  run(process.execPath, ['scripts/hooks/prompt-questions.ts'], JSON.stringify({ ...hook, prompt: 'Again? Again?' }));
  const first = assistant('Q: Again?\nA: First answer.');
  writeTranscript(first);
  toolEvent('notices', 'PostToolUse');
  toolEvent('notices', 'PostToolUse');
  visible = await api.overview(null, [dir]);
  const again = () => visible.filter(row => row.artifact.question === 'Again?').map(row => row.artifact.unanswered);
  assert.deepEqual(again().sort(), [false, true], 'Asked twice, answered once: the other still waits');
  writeTranscript(first, assistant('Q: Again?\nA: Second answer.'), assistant('Finished.'));
  assert.equal(run(process.execPath, ['scripts/hooks/stop-hook.ts'],
    JSON.stringify({ ...hook, last_assistant_message: 'Finished.', stop_hook_active: true })), '');
  visible = await api.overview(null, [dir]);
  assert.deepEqual(again(), [false, false]);

  // Esc kills the start hook while the model reads the message: it is still unanswered, and the agent is told so.
  const reader = spawn(process.execPath, ['scripts/hooks/prompt-questions.ts'], { cwd: dir, env });
  t.after(() => reader.kill('SIGKILL'));
  reader.stdin.end(JSON.stringify({ ...hook, prompt: 'Dude!' }));
  for (let i = 0; i < 100 && !listed(join(state, 'questions', terminalId + '.json')).includes('Dude!'); i++) await sleep(50);
  assert.ok(listed(join(state, 'questions', terminalId + '.json')).includes('Dude!'));
  assert.equal(stop('Finished.'), null, 'Still being read: the agent gets the message itself');
  reader.kill('SIGKILL');
  await once(reader, 'exit');
  assert.match(stop('Finished.').reason, /Q: Dude!\nA: <your answer>/);
  assert.equal(stop('Q: Dude!\nA: Sorry.'), null);

  // The user answered and waits: the agent's next command is its answer, and nothing else runs before it.
  const pre = (command, more = {}) => { const out = run(process.execPath, ['scripts/hooks/answer-first.ts'], JSON.stringify({ ...hook, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...more })); return out && JSON.parse(out).hookSpecificOutput; };
  writeFileSync(join(decision, 'held'), '');
  assert.equal(pre('git status').permissionDecision, 'deny');
  assert.match(pre('git status').permissionDecisionReason, /^Not run: the user waits for you first\. .*`let-user-know-it-needs-time`/);
  assert.equal(pre('sleep 60; node /x/scripts/report answer-question "Yes"').permissionDecision, 'deny', 'Nothing slow before the answer');
  for (const answer of ['node /x/scripts/report answer-question "Yes"', 'cd /x && node ~/.claude/x/scripts/report let-user-know-it-needs-time "Tests"; npm test', 'node "/x/scripts/report" show-next-decision']) assert.equal(pre(answer), '', answer);
  assert.equal(pre('git status', { agent_id: 'sub' }), '', 'A subagent goes on');
  writeFileSync(join(decision, 'held'), 'Taking screenshots');
  assert.equal(pre('git status'), '', 'The user knows it works on it');
  // An answer told to a subagent counted as told, and the agent that asked never got it.
  const afterTool = (more = {}) => run(process.execPath, ['scripts/hooks/notices.ts'], JSON.stringify({ ...hook, hook_event_name: 'PostToolUse', ...more }));
  rmSync(join(decision, 'answer.told'), { force: true });
  afterTool({ agent_id: 'sub' });
  assert.ok(!existsSync(join(decision, 'answer.told')), 'A subagent does not take the answer');
  afterTool();
  assert.ok(existsSync(join(decision, 'answer.told')), 'The agent that asked does');
  rmSync(join(decision, 'held'));
  assert.equal(pre('git status'), '', 'Nobody waits');

  // The agent said it needs time: its turn ends while something of it still runs, and not once it forgot.
  writeFileSync(join(decision, 'held'), 'Taking screenshots');
  const end = () => run(process.execPath, ['scripts/hooks/stop-hook.ts'], JSON.stringify({ ...hook, last_assistant_message: 'Working on it.', stop_hook_active: true }));
  const uses = (id, name, input) => ({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id, name, input }] } });
  const answers = (id, content) => ({ type: 'user', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
  for (const said of ['Command running in background with ID: abc1. Output is being written to: /x', 'Command was moved to the background (ID: abc1) so that a message can reach you',
    'Command did not complete within its 120s timeout and was moved to the background (ID: abc1). Output', 'Async agent launched successfully. (Internal.)\nagentId: abc1 (internal ID)']) {
    const works = [uses('t1', 'Bash', { command: 'shoot', description: 'Take screenshots' }), answers('t1', said)];
    writeTranscript(...works, assistant('Working on it.'));
    assert.equal(end(), '', said);
    writeTranscript(...works, { type: 'queue-operation', content: '<task-id>abc1</task-id>' }, assistant('Working on it.'));
    assert.match(end(), /let-user-know-it-needs-time/, 'It ended');
  }
  writeTranscript(assistant('Working on it.'));
  assert.match(end(), /let-user-know-it-needs-time/, 'Nothing runs, and the user still waits');
  // Words typed: the decision is open again with "On it", and the agent owes its next version.
  for (const mark of ['held', 'answer', 'stopped']) rmSync(join(decision, mark), { force: true });
  writeFileSync(join(decision, 'promised'), 'Taking screenshots');
  assert.match(JSON.parse(end()).reason, /it will take a while: "Taking screenshots"\. Nothing of yours still runs\. Finish it, then run `node .*report answer-question "<your answer>"`, `show-next-decision "<your answer>"` when nothing is left to decide there, or `ask --report /);
  writeTranscript(uses('t1', 'Bash', { command: 'shoot' }), answers('t1', 'Command running in background with ID: abc1. Output is being written to: /x'), assistant('Working on it.'));
  assert.equal(end(), '');
});
