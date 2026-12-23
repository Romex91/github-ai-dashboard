import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { renderTrace } from './fixtures/dashboard-ai-markdown.mjs';
import { frames, startDashboard, until } from './fixtures/dashboard-ai-http.mjs';

const here = fileURLToPath(import.meta.url);
const fixture = new URL('./fixtures/dashboard-ai-claude.mjs', import.meta.url);
const snapshot = new URL('./snapshots/dashboard-ai.md', import.meta.url);
const skillName = 'github-ai-dashboard-superpowers';
const fixtureMachine = 'fixture';
const bashTerminal = 'second-terminal-with-bash';
const exampleHome = '/Users/alex';
const exampleCheckout = `${exampleHome}/Projects/release-dashboard`;
const exampleStart = Date.parse('2026-01-02T12:00:00Z');

if (process.argv[2] === '--conversation') await conversation(process.argv[3], process.argv[4] === 'smoke');
else {
  test('dashboard routes terminal input through tmux and the installed tool hook', { timeout: 60_000 }, t => {
    const { root, events, artifacts, secrets } = runConversation(t, true);
    const output = process.env.DASHBOARD_AI_SMOKE_OUTPUT;
    if (output) writeFileSync(output, renderTrace(events, [], snapshotValues(root, artifacts, secrets)));
  });
  test('record the live dashboard conversation and helper-model calls', {
    timeout: 600_000, skip: process.env.DASHBOARD_AI_RECORD !== '1' && 'Set DASHBOARD_AI_RECORD=1 with an authenticated Claude CLI',
  }, t => {
    const { root, events, artifacts, secrets, calls } = runConversation(t, false);
    const display = snapshotValues(root, artifacts, secrets);
    const reportAsks = new Set(events.filter(event => event.source === 'report-ask').map(event => event.id));
    assert.equal(calls.filter(call => reportAsks.has(call.operation)).length, 1, 'Revising a report in the same session must reuse the verdict');
    for (const call of calls) {
      assert.ok(events.some(event => event.id === call.operation), 'Every model call must belong to a recorded operation');
      assert.equal(call.status, 0, call.stderr);
      assert.ok(!JSON.parse(call.stdout).is_error, call.stdout);
    }
    const report = renderTrace(events, calls, display);
    writeFileSync(snapshot, report);
  });
}

function runConversation(t, smoke) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ghd-e2e.')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const claude = process.env.DASHBOARD_AI_CLAUDE;
  if (!smoke) assert.ok(claude?.startsWith('/') && existsSync(claude), 'Set DASHBOARD_AI_CLAUDE to the real Claude CLI executable');
  const tmux = spawnSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout.trim();
  assert.ok(tmux, 'tmux is required for the dashboard end-to-end test');
  const env = {
    PATH: `${root}/home/.local/bin:${process.env.PATH}`, HOME: join(root, 'home'), SHELL: '/bin/sh', TZ: 'UTC',
    GIT_CONFIG_NOSYSTEM: '1', DASHBOARD_AI_CLAUDE: smoke ? '' : claude,
    DASHBOARD_AI_CAPTURE: join(root, 'calls.jsonl'), DASHBOARD_AI_FAILURE: join(root, 'helper-error.txt'), DASHBOARD_E2E_TMUX: tmux,
    CLAUDE_CODE_SESSION_ID: 'demo-session',
  };
  if (!smoke) {
    env.DASHBOARD_AI_AUTH_ENV = join(root, 'provider-environment.json');
    writeFileSync(env.DASHBOARD_AI_AUTH_ENV, JSON.stringify(process.env), { mode: 0o600 });
    if (process.env.CHROME) env.CHROME = process.env.CHROME;
  }
  const result = spawnSync(process.execPath, [here, '--conversation', root, smoke ? 'smoke' : 'live'],
    { env, encoding: 'utf8', timeout: smoke ? 55_000 : 590_000 });
  assert.equal(result.status, 0, [result.stderr, String(result.error),
    existsSync(join(root, 'dashboard.log')) ? readFileSync(join(root, 'dashboard.log'), 'utf8').slice(-3500) : ''].join('\n'));
  const capture = JSON.parse(readFileSync(join(root, 'conversation.json'), 'utf8'));
  if (smoke) {
    assert.ok(!existsSync(env.DASHBOARD_AI_CAPTURE), 'The transport smoke test must not call a model');
    return { root, ...capture, calls: [] };
  }
  const calls = readFileSync(env.DASHBOARD_AI_CAPTURE, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { root, ...capture, calls };
}

function snapshotValues(root, artifacts, secrets) {
  const ids = new Map();
  const dates = new Map();
  // Use the observed publication order so an answer and a report created in
  // the same second cannot swap their sample timestamps across replays.
  for (const [index, { id, created, question }] of artifacts.entries()) {
    const time = new Date(exampleStart + (index + 1) * 12_000 + (question ? 247 : 0)).toISOString();
    const date = question ? time : time.replace('.000Z', 'Z');
    const [day, clock] = time.slice(0, 19).split('T');
    const prefix = `${day.replaceAll('-', '')}-${clock.replaceAll(':', '')}`;
    const suffix = `${question ? time.slice(20, 23) : ''}${42160 + index * 13}`;
    ids.set(id, `${prefix}-${suffix}`);
    dates.set(created, date);
  }
  const checkout = join(root, 'home', 'Projects', 'release-dashboard');
  const checkoutKey = Buffer.from(`${fixtureMachine}:${checkout}`).toString('base64url');
  const exampleKey = Buffer.from(`macbook-pro:${exampleCheckout}`).toString('base64url');
  return text => secrets.reduce((value, [secret, sample]) => value.replaceAll(secret, sample), text)
    .replaceAll(process.execPath, '/opt/homebrew/bin/node')
    .replaceAll(encodeURIComponent(checkout), encodeURIComponent(exampleCheckout))
    .replaceAll(`http://localhost:7778/${checkoutKey}/`, `http://localhost:7778/${exampleKey}/`)
    .replaceAll(checkout, exampleCheckout)
    .replaceAll(join(root, 'home'), exampleHome)
    .replaceAll(root, '/private/tmp/dashboard-ai-review')
    .replace(/\b20\d{6}-\d{6}-\d+(?:-\d+)?\b/g, id => ids.get(id) ?? id)
    .replace(/\b20\d{2}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\b/g, date => dates.get(date) ?? date);
}

async function conversation(root, smoke) {
  const work = join(root, 'home', 'Projects', 'release-dashboard');
  const home = join(root, 'home');
  const skill = join(home, '.claude/skills', skillName);
  const state = join(home, '.local/state/github-ai-dashboard/checkouts', work.replaceAll('/', '%'));
  const artifactStore = join(state, 'artifacts');
  const artifactOrder = new Set();
  const scripts = join(skill, 'scripts');
  const transcript = join(root, 'session.jsonl');
  const hookInput = { cwd: work, session_id: 'demo-session', transcript_path: transcript };
  const socket = `ghd-e2e-${process.pid}`;
  const secrets = [];
  const callsFile = join(root, 'terminal-input.jsonl');
  const events = [];
  let parent;
  let tool = 0;
  let taskNumber = 0;

  function write(path, value, mode) {
    mkdirSync(resolve(path, '..'), { recursive: true });
    writeFileSync(path, value, { mode });
  }
  function runResult(command, args, input = '', status = 0) {
    const result = spawnSync(command, args, { cwd: work, input, encoding: 'utf8', timeout: 235_000 });
    assert.ok([status].flat().includes(result.status), result.stdout + result.stderr || String(result.error));
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.status };
  }
  function run(command, args, input = '', status = 0) {
    const { stdout, stderr } = runResult(command, args, input, status);
    return stdout + stderr;
  }
  mkdirSync(work, { recursive: true });
  cpSync(new URL(`../skills/${skillName}/`, import.meta.url), skill, { recursive: true });
  const { hooksScript } = await import('../server/data/skill-install.ts');
  run('sh', ['-c', hooksScript()]);
  const settings = JSON.parse(readFileSync(join(home, '.claude/settings.json'), 'utf8'));
  const tmux = join(home, '.local/bin/tmux');
  write(tmux, `#!/bin/sh\nexec "${process.env.DASHBOARD_E2E_TMUX}" -L "${socket}" -f /dev/null "$@"\n`, 0o755);
  write(join(home, '.local/bin/claude'), `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(fixture)}" "$@"\n`, 0o755);
  write(join(home, '.local/bin/gh'), `#!/bin/sh
case "$1:$2" in
  --version:) echo 'gh version 2.75.0';;
  api:user) echo alex;;
  api:user/teams) :;;
  api:graphql) echo '{"data":{"viewer":{"login":"alex"},"search":{"nodes":[]}}}';;
  api:search/issues*) echo '{"items":[]}';;
  *) echo "Unexpected external GitHub call: $*" >&2; exit 1;;
esac
`, 0o755);
  run('git', ['init', '-q', '-b', 'main']);
  const readme = join(work, 'README.md');
  write(readme, '# Release dashboard\n\nOpen saved reports from the checkout’s Artifacts column.\n');
  run('git', ['add', 'README.md']);
  run('git', ['-c', 'user.name=Alex', '-c', 'user.email=alex@example.test', 'commit', '-qm', 'Add release dashboard notes']);
  const pane = join(root, 'pane.mjs');
  // This process is the fake Claude terminal. It records the lines that actually
  // reach its stdin through the browser → dashboard → tmux path.
  write(pane, `import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
for await (const line of createInterface({ input: process.stdin })) appendFileSync(process.argv[2], JSON.stringify(line) + '\\n');
`);
  const tmuxCommand = args => run(tmux, args).trim();
  function terminal(name, command) {
    const paneId = tmuxCommand(['new-session', '-d', '-s', name, '-c', work, '-P', '-F', '#{pane_id}', command]);
    tmuxCommand(['set-option', '-t', paneId, '@ghs_checkout', work]);
    return paneId;
  }
  const agentPane = terminal('first-terminal-with-fake-agent', `exec "${process.execPath}" "${pane}" "${callsFile}"`);
  const bashPane = terminal(bashTerminal, 'exec bash');
  process.env.TMUX = tmuxCommand(['display-message', '-t', agentPane, '-p', '#{socket_path}']);
  process.env.TMUX_PANE = agentPane;
  let server;
  let terminalStream;
  try {
    begin('Dashboard startup');
    const startup = record('startup', { source: 'dashboard-startup' });
    server = await startDashboard(root, fixtureMachine, startup.id);
    write(join(home, '.local/state/github-ai-dashboard/dashboard.json'), JSON.stringify({
      machine: fixtureMachine, artifactsPort: Number(new URL(server.artifacts).port),
    }));
    secrets.push([server.origin, 'http://localhost:7777'], [server.artifacts, 'http://localhost:7778']);
    const checkoutId = `${fixtureMachine}:${work}`;
    secrets.push([Buffer.from(checkoutId).toString('base64url'), Buffer.from(`macbook-pro:${exampleCheckout}`).toString('base64url')]);
    const checkoutPath = Buffer.from(checkoutId).toString('base64url');
    const query = (route, params) => `${server.origin}${route}?${new URLSearchParams(params)}`;
    const terminalsUrl = query('/api/terminals', { clonePath: work });
    const opened = record('dashboard', { name: 'Open terminals', stream: true, request: { method: 'GET', url: terminalsUrl } });
    const terminalId = await frames(terminalsUrl, (_event, data) => /<tmux-term[^>]* session="([^"]+)"/.exec(data)?.[1]);
    opened.response = { session: terminalId };
    const url = query('/api/terminals/stream', { clonePath: work, id: terminalId, cols: '100', rows: '26' });
    terminalStream = new AbortController();
    const streamResponse = await fetch(url, { signal: terminalStream.signal });
    assert.ok(streamResponse.ok && streamResponse.body);
    const termReader = streamResponse.body.getReader();
    const decoder = new TextDecoder();
    let received = '';
    while (!/event: sid\ndata: \S+ (\S+)\n/.test(received)) {
      const { value, done } = await termReader.read();
      assert.ok(!done, 'The dashboard terminal stream closed before attaching');
      received += decoder.decode(value, { stream: true });
    }
    const sid = /event: sid\ndata: \S+ (\S+)\n/.exec(received)[1];
    secrets.push([sid, 'terminal-session']);
    record('dashboard', { name: 'Attach terminal stream', stream: true, request: { method: 'GET', url }, response: { session: terminalId, sid } });
    const questions = new Map();
    const decisions = new Map();
    await session({ server, query, sid, terminalId, checkoutId, checkoutPath, questions, decisions, bashPane, smoke, startupId: startup.id });
  } finally {
    terminalStream?.abort();
    await server?.close();
    spawnSync(tmux, ['kill-server'], { cwd: work, encoding: 'utf8' });
  }

  function record(kind, fields) {
    const event = { id: events.length + 1, parent, kind, ...fields };
    events.push(event);
    return event;
  }
  function withOperation(event, execute) {
    const previous = parent;
    const previousOperation = process.env.DASHBOARD_AI_OPERATION;
    parent = event.id;
    process.env.DASHBOARD_AI_OPERATION = String(event.id);
    try { return execute(); }
    finally {
      parent = previous;
      if (previousOperation === undefined) delete process.env.DASHBOARD_AI_OPERATION;
      else process.env.DASHBOARD_AI_OPERATION = previousOperation;
    }
  }
  function begin(title) {
    record('scene', { title });
  }
  function rememberArtifacts() {
    if (!existsSync(artifactStore)) return;
    for (const id of readdirSync(artifactStore)) {
      if (existsSync(join(artifactStore, id, 'meta'))) artifactOrder.add(id);
    }
  }
  function entry(type, content) {
    appendFileSync(transcript, JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content } }) + '\n');
  }
  function event(name, data = {}) {
    const output = [];
    const input = { ...hookInput, hook_event_name: name, ...data };
    for (const group of settings.hooks[name] ?? []) {
      if (group.matcher && group.matcher !== data.tool_name) continue;
      for (const hook of group.hooks) {
        const reply = invokeHook(hook.command, input);
        if (reply) output.push(reply);
      }
    }
    return output;
  }
  function invokeHook(command, input) {
    const script = command.match(/([^/]+)\.ts"/)?.[1] ?? command;
    const stdin = JSON.stringify(input);
    const hook = record('hook', { name: input.hook_event_name, source: script, stdin });
    const result = withOperation(hook, () => spawnSync('sh', ['-c', command], {
      cwd: work, input: stdin, encoding: 'utf8', timeout: 235_000,
    }));
    Object.assign(hook, { stdout: result.stdout, stderr: result.stderr, status: result.status });
    if (existsSync(process.env.DASHBOARD_AI_FAILURE)) throw new Error(readFileSync(process.env.DASHBOARD_AI_FAILURE, 'utf8'));
    assert.equal(result.status, 0, result.stderr || String(result.error));
    return result.stdout.trim() ? JSON.parse(result.stdout) : null;
  }
  function assistant(text) {
    entry('assistant', [{ type: 'text', text }]);
    return record('message', { role: 'assistant', text });
  }
  function stop(text, retry = false) {
    const output = withOperation(assistant(text), () => event('Stop', { last_assistant_message: text, stop_hook_active: retry }));
    rememberArtifacts();
    return output;
  }
  function toolUse(name, input, execute, source = name.toLowerCase()) {
    const id = `tool-${++tool}`;
    entry('assistant', [{ type: 'tool_use', id, name, input }]);
    return withOperation(record('tool', { name, input }), () => {
      const hookData = { tool_name: name, tool_input: input };
      const pre = event('PreToolUse', hookData);
      const denied = pre.find(result => result.hookSpecificOutput?.permissionDecision === 'deny');
      if (denied) {
        entry('user', [{ type: 'tool_result', tool_use_id: id, is_error: true, content: denied.hookSpecificOutput.permissionDecisionReason }]);
        record('tool-denied', {});
        return denied;
      }
      const result = withOperation(record('tool-execution', { source }), execute);
      const output = typeof result === 'string' ? result : result.stdout + result.stderr;
      const failed = typeof result !== 'string' && result.exitCode !== 0;
      entry('user', [{ type: 'tool_result', tool_use_id: id, content: output, is_error: failed }]);
      record('tool-result', { output });
      const toolResponse = typeof result === 'string' ? { content: result } : result;
      event('PostToolUse', { ...hookData, tool_response: toolResponse });
      return output;
    });
  }
  function bash(command, execute, source) {
    return toolUse('Bash', { command }, execute, source);
  }
  function report(action, slug, args = [], status = 0) {
    const reportArgs = [action, '--report', slug, ...args];
    const command = ['report', ...reportArgs.map(arg => /[^\w.-]/.test(arg) ? JSON.stringify(arg) : arg)].join(' ');
    return bash(command, () => {
      const output = runResult(process.execPath, [join(scripts, 'report'), ...reportArgs], '', status);
      rememberArtifacts();
      return output;
    }, `report-${action}`);
  }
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
  async function readUpdates(whileWaiting) {
    const task = `wait${++taskNumber}`;
    const toolId = `tool-${++tool}`;
    const input = { command: 'sh scripts/updates wait', run_in_background: true };
    const hookData = { tool_name: 'Bash', tool_input: input };
    entry('assistant', [{ type: 'tool_use', id: toolId, name: 'Bash', input }]);
    const waiting = withOperation(record('tool', { name: 'Bash', input }), () => {
      event('PreToolUse', hookData);
      const child = newWait();
      const output = `Command running in background with ID: ${task}`;
      entry('user', [{ type: 'tool_result', tool_use_id: toolId, content: output }]);
      record('tool-result', { output });
      event('PostToolUse', { ...hookData, tool_response: { stdout: output } });
      return child;
    });
    let timer;
    try {
      await whileWaiting();
      const update = await Promise.race([waiting.complete, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('The updates listener did not deliver a notice')), 5000);
      })]);
      const text = `<task-notification>\n<task-id>${task}</task-id>\n<output>\n${update}\n</output>\n</task-notification>`;
      entry('user', text);
      const wake = withOperation(record('message', { role: 'background', text }), () => event('UserPromptSubmit', { prompt: text }));
      assert.deepEqual(wake, [], 'The wake-up must not be extracted as another user question');
      return update;
    } finally {
      clearTimeout(timer);
      waiting.child.kill();
    }
  }


  async function session({ server, query, sid, terminalId, checkoutId, checkoutPath, questions, decisions, bashPane, smoke, startupId }) {
    let typed = 0;
    const checkoutQuery = { clonePath: work };
    async function request(method, url, body, type = 'application/json') {
      const input = { method, url, ...(body !== undefined ? { body } : {}) };
      const called = record('dashboard', { name: new URL(url).pathname, request: input });
      const headers = { Connection: 'close', ...(body === undefined ? {} : { 'Content-Type': type, Origin: server.origin }) };
      const response = await fetch(url, { method, headers,
        ...(body === undefined ? {} : { body: type === 'application/json' ? JSON.stringify(body) : body }), signal: AbortSignal.timeout(12000) });
      const payload = await response.text();
      called.response = { status: response.status, body: payload };
      assert.ok(response.ok, `${method} ${url}: ${response.status} ${payload}`);
      return payload;
    }
    async function prompt(text, hooks = true) {
      await request('POST', query('/api/terminals/input', { sid }), text + '\r', 'text/plain');
      const line = await until(() => existsSync(callsFile) && readFileSync(callsFile, 'utf8').trimEnd().split('\n')[typed], 'terminal input');
      typed++;
      const received = JSON.parse(line);
      assert.equal(received, text);
      entry('user', received);
      return withOperation(record('message', { role: 'user', text: received }), () => hooks ? event('UserPromptSubmit', { prompt: received }) : []);
    }

    // The simulated browser discovers artifact IDs from the server-rendered
    // terminal bar. It reads the decision key on the artifacts origin as the page does.
    async function terminalBar(match) {
      const url = query('/api/terminals/row', checkoutQuery);
      const observed = record('dashboard', { name: 'Terminal bar stream', stream: true, request: { method: 'GET', url } });
      const response = await frames(url, (_event, data) => {
        if (!data.includes(`id="term-arts-${terminalId.replace(/\W/g, '')}"`)) return;
        const questionLinks = [...data.matchAll(/\/api\/question\?checkout=[^'&]+(?:&amp;|&)id=([\w-]+)/g)];
        const reportLinks = [...data.matchAll(/href="([^"]+\/dir\/report\.html)"/g)];
        const visible = { questions: [], decisions: [] };
        for (const [, id] of questionLinks) {
          questions.set(id, query('/api/question', { checkout: checkoutId, id }));
          visible.questions.push(id);
        }
        for (const [, link] of reportLinks) {
          const page = new URL(link.replace(/&amp;/g, '&'), server.artifacts);
          const id = page.pathname.split('/')[2];
          decisions.set(id, page.href);
          visible.decisions.push(id);
        }
        if (match(visible, data)) return { ...visible, patch: data };
      });
      observed.response = response.patch;
      return response;
    }

    async function decisionState(id, choice, note) {
      const link = decisions.get(id);
      assert.ok(link, 'The rendered terminal bar did not expose a decision link');
      const keyResponse = await fetch(new URL('key', link), { headers: { Connection: 'close' }, signal: AbortSignal.timeout(5000) });
      assert.equal(keyResponse.status, 200);
      const key = (await keyResponse.text()).trim();
      assert.match(key, /^[a-f0-9]{48}$/);
      if (!secrets.some(([secret]) => secret === key)) secrets.push([key, '[report key]']);
      const params = { checkout: checkoutPath, id, key };
      if (choice !== undefined) {
        if (choice) await request('POST', `${server.origin}/api/pick`, JSON.stringify({ ...params, pick: choice, note }), 'text/plain');
        else await request('POST', query('/api/report-chat', params), { _chatWords: note });
      }
      const url = query('/api/pick-state', params);
      const observed = record('dashboard', { name: 'Decision state', stream: true, request: { method: 'GET', url } });
      observed.response = await frames(url, (_event, data) => data ? JSON.parse(data) : undefined);
      return observed.response;
    }

    begin('A question in the terminal');
    assert.deepEqual(event('SessionStart'), []);
    const firstQuestion = 'ChatGBT, do saved report links still open?';
    const start = await prompt(firstQuestion, !smoke);
    if (smoke) {
      const result = toolUse('AskUserQuestion', { questions: [{ question: 'Which link?' }] },
        () => assert.fail('A denied tool must not run'));
      assert.equal(result?.hookSpecificOutput.permissionDecision, 'deny');
      writeFileSync(join(root, 'conversation.json'), JSON.stringify({ events, artifacts: [], secrets }));
      return;
    }
    assert.match(start.map(result => result.hookSpecificOutput?.additionalContext ?? '').join(''), /Q: ChatGBT, do saved report links still open\?/);
    toolUse('Read', { file_path: readme }, () => {
      const earlier = process.env.TMUX_PANE;
      const action = record('coop-entry', { terminal: bashTerminal, text: `sh scripts/coop log ${bashTerminal} "Checked that saved report links still work."` });
      process.env.TMUX_PANE = bashPane;
      try { withOperation(action, () => run('sh', [join(scripts, 'coop'), 'log', bashTerminal, 'Checked that saved report links still work.'])); }
      finally { process.env.TMUX_PANE = earlier; }
      return readFileSync(readme, 'utf8');
    });
    const coop = bash('sh scripts/coop new', () => run('sh', [join(scripts, 'coop'), 'new']));
    const logTime = new RegExp(`^(\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d) \\[${bashTerminal}\\] Checked that saved report links still work`, 'm').exec(coop)?.[1];
    assert.ok(logTime, 'The cooperation log did not show the other terminal’s entry');
    secrets.push([logTime, '2026-01-02 12:00']);

    begin('The dashboard requires the question verbatim');
    const wrong = stop('Q: ChatGPT, do saved report links still open?\nA: Yes.');
    assert.match(wrong[0]?.reason, /Q: ChatGBT, do saved report links still open\?/);
    assert.equal((await terminalBar(() => true)).questions.length, 0);
    assistant(`Q: ${firstQuestion}\nA: Yes. A saved link opens the attached report.`);
    toolUse('Read', { file_path: readme }, () => {
      rememberArtifacts();
      assert.equal(artifactOrder.size, 1, 'The dashboard published the answer before the next tool ran');
      return readFileSync(readme, 'utf8');
    });
    const answered = await terminalBar(({ questions }) => questions.length === 1);
    const questionId = answered.questions[0];
    assert.match(await request('GET', questions.get(questionId)), /A saved link opens the attached report/);
    stop('I finished checking the saved links.', true);

    begin('The agent asks for a decision');
    assistant('I’ll open a dashboard decision about when to run the smoke tests.');
    prepare('smoke', 'When should smoke tests run?');
    const asked = report('ask', 'smoke', [], [0, 1]);
    if (asked.includes('NOT asked')) {
      assert.match(asked, /Retry: report ask/);
      assert.match(report('ask', 'smoke'), /^asked /);
    } else assert.match(asked, /^asked /);
    const decision = await terminalBar(({ decisions }) => decisions.length === 1);
    const askedId = decision.decisions[0];
    assert.equal((await decisionState(askedId)).state, 'pending');

    begin('Another question arrives while the decision is pending');
    const pendingQuestion = 'How long does the smoke check take?';
    assert.match((await prompt(pendingQuestion)).map(result => result.hookSpecificOutput?.additionalContext ?? '').join('\n'), /still hasn't decided/);
    const denied = toolUse('AskUserQuestion', {
      questions: [{
        header: 'Smoke check', question: 'Which smoke check do you want timed?', multiSelect: false,
        options: [
          { label: 'Startup check', description: 'Time the dashboard startup check.' },
          { label: 'Browser check', description: 'Time the browser smoke test.' },
        ],
      }],
    }, () => assert.fail('A denied tool must not run'));
    assert.equal(denied?.hookSpecificOutput.permissionDecision, 'deny');
    prepare('second', 'Which smoke check should we open first?');
    assert.match(report('ask', 'second', [], 1), /one pending decision/);
    stop(`Q: ${pendingQuestion}\nA: About eight seconds.\n\n${decisions.get(askedId)}`);
    assert.ok((await terminalBar(({ questions }) => questions.length === 2)).questions.includes(questionId));

    begin('The user picks an option and replies in Questions');
    const picked = await readUpdates(async () => assert.equal((await decisionState(askedId, 'B', '')).state, 'answered'));
    assert.match(picked, /B: Review during smoke tests/);
    assert.doesNotMatch(picked, /^Q:/m);
    const followup = 'Shoud I reopen\nthe same report link?';
    const url = new URL(questions.get(questionId));
    url.pathname = '/api/question-reply';
    const update = await readUpdates(async () => {
      assert.match(await request('POST', url.href, { _qReply: followup }), /waiting for the agent/);
    });
    assert.ok(update.includes(`Q: ${followup}`));
    stop(`Q: ${followup}\nA: Yes, reopen the same link.`);
    await terminalBar((_visible, patch) => patch.includes('Yes, reopen the same link.'));
    const thread = await request('GET', questions.get(questionId));
    assert.match(thread, /Yes, reopen the same link/);
    assert.doesNotMatch(thread, /waiting for the agent/);

    begin('The user asks a question in decision chat');
    report('set', 'smoke', ['--summary', 'The baseline smoke check takes eight seconds.']);
    assert.match(report('ask', 'smoke'), /^asked /);
    const revision = await terminalBar(({ decisions }) => decisions.some(id => id !== askedId));
    const revisedId = revision.decisions.find(id => id !== askedId);
    const chat = 'Can the full suite run later?';
    const chatResult = await readUpdates(async () => assert.equal((await decisionState(revisedId, '', chat)).questionPending, true));
    assert.match(chatResult, /Q: Can the full suite run later\?/);
    stop(`Q: ${chat}\nA: Yes. The full suite can run after the smoke check.`);
    await terminalBar(({ questions }) => questions.length === 3);
    assert.equal((await decisionState(revisedId)).questionPending, false);

    const artifacts = [...artifactOrder].map(id => {
      const meta = readFileSync(join(artifactStore, id, 'meta'), 'utf8');
      return { id, created: /^created=(.*)$/m.exec(meta)[1], question: /^question=.+$/m.test(meta) };
    });
    await waitForStartupHelper(startupId);
    writeFileSync(join(root, 'conversation.json'), JSON.stringify({ events, artifacts, secrets }));
  }

  async function waitForStartupHelper(startupId) {
    await until(() => {
      if (existsSync(process.env.DASHBOARD_AI_FAILURE)) throw new Error(readFileSync(process.env.DASHBOARD_AI_FAILURE, 'utf8'));
      return existsSync(process.env.DASHBOARD_AI_CAPTURE) &&
        readFileSync(process.env.DASHBOARD_AI_CAPTURE, 'utf8').split('\n').filter(Boolean)
          .some(line => JSON.parse(line).operation === startupId);
    }, 'the dashboard checkout-naming helper');
  }
}
