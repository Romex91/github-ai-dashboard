import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url);
const fixture = new URL('./fixtures/dashboard-ai-claude.mjs', import.meta.url);
const responses = new URL('./fixtures/dashboard-ai-responses.json', import.meta.url);
const snapshot = new URL('./snapshots/dashboard-ai.md', import.meta.url);
const skillName = 'github-ai-dashboard-superpowers';

if (process.argv[2] === '--conversation') await conversation(process.argv[3]);
else test('dashboard conversation and its helper-model prompts match the review snapshot', { timeout: 600_000 }, (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dashboard-ai-ignored-by-dashboard.')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const record = process.env.DASHBOARD_AI_RECORD === '1';
  const claude = process.env.DASHBOARD_AI_CLAUDE;
  if (record) assert.ok(claude?.startsWith('/') && existsSync(claude), 'Set DASHBOARD_AI_CLAUDE to the real Claude CLI executable');
  const env = {
    PATH: `${root}/home/.local/bin:${process.env.PATH}`, HOME: join(root, 'home'), SHELL: '/bin/sh', TZ: 'UTC',
    GIT_CONFIG_NOSYSTEM: '1', DASHBOARD_AI_AUTH_HOME: process.env.HOME, DASHBOARD_AI_CLAUDE: record ? claude : '',
    DASHBOARD_AI_CAPTURE: join(root, 'calls.jsonl'), DASHBOARD_AI_CASSETTE: fileURLToPath(responses),
    CLAUDE_CODE_SESSION_ID: 'demo-session', TMUX: 'fixture', TMUX_PANE: '%1',
  };
  // The real helper CLI may authenticate using the user's environment. The simulator sees only fixture settings.
  for (const [key, value] of Object.entries(process.env)) {
    if (record && /^(ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN$|HTTPS?_PROXY$|NO_PROXY$)/.test(key)) env[key] = value;
  }
  const result = spawnSync(process.execPath, [here, '--conversation', root], { env, encoding: 'utf8', timeout: 590_000 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const run = JSON.parse(readFileSync(join(root, 'conversation.json'), 'utf8'));
  const calls = readFileSync(env.DASHBOARD_AI_CAPTURE, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(calls.filter(call => call.kind === 'Validate decision').length, 1, 'Revising a report in the same session must reuse the verdict');
  const cassette = {};
  const counts = calls.reduce((total, { reply }) => {
    const usage = reply.usage;
    total.input += usage?.input_tokens ?? 0;
    total.cacheWrite += usage?.cache_creation_input_tokens ?? 0;
    total.cacheRead += usage?.cache_read_input_tokens ?? 0;
    total.output += usage?.output_tokens ?? 0;
    total.cost += reply.total_cost_usd ?? 0;
    return total;
  }, { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, cost: 0 });
  let report = '# Dashboard AI conversation\n\n'
    + 'Regenerate with `DASHBOARD_AI_RECORD=1 DASHBOARD_AI_CLAUDE="$(command -v claude)" node --test bin/dashboard-ai.test.mjs`. This makes real helper calls and records their responses and usage. The regular test replays those responses.\n\n'
    + 'A simulated Claude Code session drives the installed hook registrations, tool results and transcript. Dashboard actions use the production artifact handlers and feedback-rule JSON API. The local checkout, tmux and browser are fixtures. The snapshot includes dashboard-supplied context and CLI inputs. Provider-internal system prompts and a real main-agent context are outside this test.\n\n'
    + 'Temporary paths, artifact IDs and wall-clock timestamps use stable placeholders. Trailing whitespace is shown as ␠ or ⇥. Byte counts are taken before those whitespace marks are added. Helper usage is from the recorded CLI response.\n\n'
    + '| Helper calls | Uncached input | Cache write | Cache read | Output | Reported cost |\n'
    + '| ---: | ---: | ---: | ---: | ---: | ---: |\n'
    + `| ${calls.length} | ${counts.input} | ${counts.cacheWrite} | ${counts.cacheRead} | ${counts.output} | $${counts.cost.toFixed(4)} |\n`;
  // Separate hook requests are independent. Sort by name within each situation so scheduling cannot change the snapshot.
  for (const { name, notes, entries } of run) {
    report += `\n## ${name}\n\n${notes}\n`;
    for (const [label, value] of entries) report += block(label, value);
    for (const { kind, args, input, reply } of calls.filter(call => call.step === name).sort((a, b) => a.kind.localeCompare(b.kind, 'en'))) {
      const byKind = cassette[name] ??= {};
      assert.ok(!byKind[kind], `Repeated model call in ${name}: ${kind}`);
      byKind[kind] = reply;
      report += `\n### Helper model · ${kind}\n`
        + block('CLI arguments', args) + block('Prompt on stdin', input, true)
        + block('CLI response fields', reply);
    }
  }
  assert.equal(Object.values(cassette).flatMap(Object.keys).length, calls.length, 'Every model call must belong to a situation');
  if (record) writeFileSync(responses, JSON.stringify(cassette, null, 2) + '\n');
  if (record || process.env.DASHBOARD_AI_UPDATE === '1') writeFileSync(snapshot, report);
  const recorded = readFileSync(snapshot, 'utf8');
  if (report !== recorded) {
    const expected = recorded.split('\n');
    const first = report.split('\n').findIndex((line, i) => line !== expected[i]);
    assert.fail(`Snapshot changed at line ${first < 0 ? report.split('\n').length : first + 1}. Run DASHBOARD_AI_UPDATE=1 to review the diff using recorded responses.`);
  }
  function block(label, value, countBytes = false) {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    const normalized = text.replaceAll(root, '<fixture>')
      .replace(/(http:\/\/localhost:7778\/)[A-Za-z0-9_-]+\//g, '$1<checkout>/')
      .replace(/\b20\d{6}-\d{6}-\d+(?:-\d+)?\b/g, '<artifact-id>')
      .replace(/\b20\d{2}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\b/g, '<timestamp>');
    const visible = normalized.replace(/[ \t]+$/gm, whitespace => whitespace.replaceAll(' ', '␠').replaceAll('\t', '⇥'));
    const fence = '`'.repeat(Math.max(3, ...[...visible.matchAll(/`+/g)].map(match => match[0].length + 1)));
    // Count normalized bytes when an ephemeral path or id appears, so snapshots remain portable.
    const size = countBytes ? ` (${Buffer.byteLength(normalized)} bytes after normalization)` : '';
    return `\n**${label}${size}**\n\n${fence}${typeof value === 'string' ? 'text' : 'json'}\n${visible}\n${fence}\n`;
  }
});

async function conversation(root) {
  const work = join(root, 'checkout');
  const home = join(root, 'home');
  const skill = join(home, '.claude/skills', skillName);
  const state = join(home, '.local/state/github-ai-dashboard/checkouts', work.replaceAll('/', '%'));
  const scripts = join(skill, 'scripts');
  const transcript = join(root, 'session.jsonl');
  const hookInput = { cwd: work, session_id: 'demo-session', transcript_path: transcript };
  const rows = [];
  let situation;
  let tool = 0;

  function write(path, value, mode) {
    mkdirSync(resolve(path, '..'), { recursive: true });
    writeFileSync(path, value, { mode });
  }
  function run(command, args, input = '', status = 0) {
    const result = spawnSync(command, args, { cwd: work, input, encoding: 'utf8', timeout: 235_000 });
    assert.ok([status].flat().includes(result.status), result.stdout + result.stderr || String(result.error));
    return result.stdout || result.stderr;
  }
  mkdirSync(work);
  cpSync(new URL(`../skills/${skillName}/`, import.meta.url), skill, { recursive: true });
  const { hooksScript } = await import('../server/data/skill-install.ts');
  run('sh', ['-c', hooksScript()]);
  const settings = JSON.parse(readFileSync(join(home, '.claude/settings.json'), 'utf8'));
  write(join(scripts, 'dashboard-terminal'), 'echo %1\n');
  const tmux = `case "$*" in
  *session_id*"#S"*) printf '$1\\t1\\tdemo\\n';;
  *session_id*session_created*) printf '$1@1\\n';;
  *session_id*) printf '$1\\n';;
  *session_created*) printf '1\\n';;
  *'#S'*) printf 'demo\\n';;
esac\n`;
  write(join(scripts, 'tmux'), tmux);
  write(join(home, '.local/bin/tmux'), '#!/bin/sh\n' + tmux, 0o755);
  write(join(home, '.local/bin/claude'), `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(fixture)}" "$@"\n`, 0o755);
  write(join(root, 'chrome'), '#!/bin/sh\necho "<html></html>"\n', 0o755);
  process.env.CHROME = join(root, 'chrome');
  write(join(home, '.local/state/github-ai-dashboard/dashboard.json'), '{"machine":"fixture","artifactsPort":7778}');
  run('git', ['init', '-q']);
  run('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-qm', 'Fixture']);
  const { PromptStore } = await import('../server/data/prompts.ts');
  const prompts = new PromptStore(join(root, 'prompt-defaults'));
  const skillFile = join(skill, 'SKILL.md');
  write(skillFile, readFileSync(skillFile, 'utf8').replace('<!-- ARTIFACTS-PROMPT -->', () => prompts.text('artifacts').trim()));
  const { answer, reply, overview } = await import('../server/data/artifacts.ts');
  const { writeRule } = await import('../server/data/bad-output.ts');

  function begin(name, notes) {
    process.env.DASHBOARD_AI_STEP = name;
    situation = { name, notes, entries: [] };
    rows.push(situation);
  }
  function seen(label, value) { situation.entries.push([label, value]); }
  function entry(type, content) {
    appendFileSync(transcript, JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content } }) + '\n');
  }
  function event(name, data = {}) {
    const output = [];
    for (const group of settings.hooks[name] ?? []) {
      if (group.matcher && group.matcher !== data.tool_name) continue;
      for (const hook of group.hooks) {
        const raw = run('sh', ['-c', hook.command], JSON.stringify({ ...hookInput, hook_event_name: name, ...data })).trim();
        if (!raw) continue;
        const result = JSON.parse(raw);
        seen(`Main agent receives · ${name}`, result.hookSpecificOutput?.additionalContext ?? result);
        output.push(result);
      }
    }
    return output;
  }
  function prompt(text) {
    entry('user', text);
    seen('Main agent receives · user prompt', text);
    return event('UserPromptSubmit', { prompt: text });
  }
  function stop(text, retry = false) {
    entry('assistant', [{ type: 'text', text }]);
    seen('Main agent response', text);
    return event('Stop', { last_assistant_message: text, stop_hook_active: retry });
  }
  function bash(command, execute) {
    const id = `tool-${++tool}`;
    entry('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command } }]);
    event('PreToolUse', { tool_name: 'Bash', tool_input: { command } });
    const output = execute().trim();
    entry('user', [{ type: 'tool_result', tool_use_id: id, content: output }]);
    seen(`Main agent receives · ${command}`, output);
    event('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: output } });
    return output;
  }
  const report = (action, slug, args = [], status = 0) => run(process.execPath, [join(scripts, 'report'), action, '--report', slug, ...args], '', status);
  function prepare(slug, title) {
    report('new', slug, ['--kind', 'decision', '--title', title, '--what-problem', 'Reviewers need to see the test result without delaying the first look at a change.']);
    report('option', slug, ['--letter', 'A', '--name', 'Run smoke tests first', '--summary', 'An eight-second smoke check catches startup failures before the review opens.', '--recommended']);
    report('option', slug, ['--letter', 'B', '--name', 'Review during smoke tests', '--summary', 'Open the diff immediately. The smoke result appears about eight seconds later.']);
    report('steps', slug, ['--step', 'Open a change with a build ready for review', '--outcomes', 'Diff opens with the smoke result,Diff opens while tests run']);
  }

  function newWait() {
    const child = spawn('sh', [join(scripts, 'updates'), 'wait'], { cwd: work, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', text => { out += text; });
    child.stderr.setEncoding('utf8').on('data', text => { err += text; });
    const complete = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolve(out.trim()) : reject(new Error(err || `updates wait exited ${code}`)));
    });
    complete.catch(() => {});
    return { child, complete };
  }
  async function readUpdates() {
    const waiting = newWait();
    let timer;
    try {
      return await Promise.race([waiting.complete, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('The updates listener did not deliver a notice')), 5000);
      })]);
    } finally {
      clearTimeout(timer);
      waiting.child.kill();
    }
  }


  begin('Open a terminal and ask a question', 'The simulated session loads the dashboard skill and asks a question with a typo.');
  seen('Main agent receives · dashboard skill', readFileSync(skillFile, 'utf8'));
  assert.deepEqual(event('SessionStart'), []);
  assert.match(prompt('ChatGBT, do saved report links still open?').flatMap(output => output.hookSpecificOutput?.additionalContext ?? []).join(''),
    /Q: ChatGBT, do saved report links still open\?/);
  write(join(state, 'coop-seen/_1@1.told'), '0\n');
  write(join(state, 'cooperation.md'), '2026-01-02 12:00 [reviewer] Checked that saved report links still work.\n');
  assert.match(bash('sh scripts/coop new', () => {
    // Run a real read-only tool first so PostToolUse delivers the notice before the log is read.
    event('PostToolUse', { tool_name: 'Read', tool_input: { file_path: 'README.md' }, tool_response: { content: 'Checkout notes' } });
    return run('sh', [join(scripts, 'coop'), 'new']);
  }), /Checked that saved report links still work/);

  begin('Correct an answer rejected by Stop', 'The first response alters the spelling of the question. Stop asks for the exact original text. The next response publishes an answer.');
  const wrong = stop('Q: ChatGPT, do saved report links still open?\nA: Yes.');
  assert.match(wrong[0]?.reason, /Q: ChatGBT, do saved report links still open\?/);
  const firstAnswer = 'Q: ChatGBT, do saved report links still open?\nA: Yes. A saved link opens the attached report.';
  stop(firstAnswer, true);
  const question = (await overview(null, [work])).find(row => row.artifact.question === 'ChatGBT, do saved report links still open?');
  assert.ok(question, 'Stop did not publish the answer to the dashboard');

  begin('Ask a decision through the dashboard', 'The main agent tries the built-in question tool, then uses the report CLI. The first report review runs a real helper.');
  const denied = event('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'When should smoke tests run?', options: [{ label: 'Before' }, { label: 'During' }] }] } });
  assert.equal(denied[0]?.hookSpecificOutput.permissionDecision, 'deny');
  prepare('smoke', 'When should smoke tests run?');
  const asked = bash('report ask --report smoke', () => report('ask', 'smoke', [], [0, 1]));
  if (asked.includes('NOT asked')) {
    assert.match(asked, /Retry: report ask/);
    assert.match(bash('report ask --report smoke (same report after review feedback)', () => report('ask', 'smoke')), /^asked /);
  } else assert.match(asked, /^asked /);
  const askedId = readFileSync(join(state, 'reports/smoke/asking'), 'utf8');

  begin('Send another prompt while a decision is pending', 'The original decision stays open. The terminal answers a separate user question, and the CLI refuses a second decision.');
  const pendingQuestion = 'How long does the smoke check take?';
  assert.match(prompt(pendingQuestion).flatMap(output => output.hookSpecificOutput?.additionalContext ?? []).join('\n'), /still hasn't decided/);
  prepare('second', 'Which smoke check should we open first?');
  assert.match(bash('report ask --report second', () => report('ask', 'second', [], 1)), /only|one pending decision/);
  const url = run('sh', [join(scripts, 'artifact'), 'url', askedId]).trim();
  stop(`Q: ${pendingQuestion}\nA: About eight seconds.\n\n${url}`);

  begin('Pick an option and reply to the first answer', 'The dashboard stores a click on option B and a thread reply containing a typo and a line break. The real wait command delivers both in one background wake-up.');
  const followup = 'Shoud I reopen\nthe same report link?';
  await answer(work, askedId, 'B: Review during smoke tests');
  await reply(work, question.artifact.id, followup, Date.now());
  const update = await readUpdates();
  seen('User action · pick', 'B: Review during smoke tests');
  seen('User action · reply in the answer thread', followup);
  seen('Main agent receives · background wait result', update);
  assert.match(update, /B: Review during smoke tests/);
  assert.ok(update.includes(`Q: ${followup}`));
  assert.doesNotMatch(update, /^Q: B:/m);
  const task = `<task-notification>\n<task-id>wait1</task-id>\n<output>\n${update}\n</output>\n</task-notification>`;
  entry('user', task);
  const hookOutputs = event('UserPromptSubmit', { prompt: task });
  assert.deepEqual(hookOutputs, [], 'The wake-up must not be extracted as another user question');
  stop(`Q: ${followup}\nA: Yes, reopen the same link.`);
  const answered = await overview(null, [work]);
  assert.ok(answered.some(row => row.artifact.questionId?.startsWith('reply-')), 'Stop did not answer the dashboard reply');
  assert.ok(!answered.some(row => row.artifact.replied), 'The dashboard still shows a reply waiting for the agent');

  begin('Ask a question in decision chat', 'The agent revises the same decision in the same session. The user types into the report chat, and the wait listener delivers the exact answer template.');
  report('set', 'smoke', ['--summary', 'The baseline smoke check takes eight seconds.']);
  assert.match(bash('report ask --report smoke', () => report('ask', 'smoke')), /^asked /);
  const revisedId = readFileSync(join(state, 'reports/smoke/asking'), 'utf8');
  const chat = 'Can the full suite run later?';
  await answer(work, revisedId, chat, chat);
  seen('User action · type in the decision report', chat);
  const chatResult = await readUpdates();
  seen('Main agent receives · background wait result', chatResult);
  assert.match(chatResult, /Q: Can the full suite run later\?/);
  stop(`Q: ${chat}\nA: Yes. The full suite can run after the smoke check.`);
  assert.ok((await overview(null, [work])).some(row => row.artifact.questionId === `chat-${revisedId}`));

  begin('Generate a rule from dashboard feedback', 'The user flags a sample automated status. The server sends its real prompt and JSON schema to the helper.');
  const complaint = 'Tell me which result is missing so I can decide what to check.';
  seen('User action · mark a dashboard status bad', complaint);
  const rule = await writeRule({ title: 'Checkout status', label: 'status', prompt: 'Review this checkout. The smoke result is missing.', text: 'Waiting.' }, complaint, 'sonnet');
  seen('Dashboard response · suggested rule', rule);
  writeFileSync(join(root, 'conversation.json'), JSON.stringify(rows));
}
