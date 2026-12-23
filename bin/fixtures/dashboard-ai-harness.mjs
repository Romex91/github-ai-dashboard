// One harness for the prompt snapshots: a real dashboard, tmux and installed hooks around a scripted day.
// A scenario brings its setup, its script (`session`) and its fake GitHub; the recorder and the renderer are shared.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { keepReplies, PORT } from './dashboard-ai-cache.mjs';
import { renderTrace } from './dashboard-ai-markdown.mjs';
import { frames, startDashboard, until } from './dashboard-ai-http.mjs';

const fixture = new URL('./dashboard-ai-claude.mjs', import.meta.url);
const fakeGithub = new URL('./dashboard-ai-gh.mjs', import.meta.url);
const skillName = 'github-ai-dashboard-superpowers';
const skillSource = fileURLToPath(new URL(`../../skills/${skillName}/`, import.meta.url));
const fixtureMachine = 'fixture';
export const bashTerminal = 'second-terminal-with-bash';
const exampleHome = '/Users/alex';
const exampleCheckout = `${exampleHome}/Projects/release-dashboard`;
const exampleStart = Date.parse('2026-01-02T12:00:00Z');

/**
 * Register the scenario of the test file at `url`: a smoke test without models, and the live run that rewrites
 * bin/snapshots/<name>.md. The file runs itself again as the conversation, in an environment of its own.
 *
 * - `setup(tools)`: more checkouts, and what GitHub answers (dashboard-ai-gh.mjs) and the agent's terminal shows.
 * - `session(tools)`: the script. Under `smoke` it returns before the first model call.
 * - `check({ events, calls })`: what must hold for the recorded calls.
 */
export async function scenario({ url, name, title, intro, smoke, live, env = {}, setup, session, check }) {
  const here = fileURLToPath(url);
  if (process.argv[2] === '--conversation') { await conversation(process.argv[3], process.argv[4] === 'smoke', { setup, session }); return; }
  const snapshot = new URL(`../snapshots/${name}.md`, import.meta.url);
  const heading = { title, intro, file: `bin/${name}.test.mjs` };
  test(smoke, { timeout: 60_000 }, t => {
    const { root, events, artifacts, secrets } = runConversation(t, here, true, env);
    const output = process.env.DASHBOARD_AI_SMOKE_OUTPUT;
    if (output) writeFileSync(output, renderTrace(events, [], snapshotValues(root, artifacts, secrets), heading));
  });
  test(live, {
    timeout: 900_000, skip: process.env.DASHBOARD_AI_RECORD !== '1' && 'Set DASHBOARD_AI_RECORD=1 with an authenticated Claude CLI',
  }, t => {
    const { root, events, artifacts, secrets, calls } = runConversation(t, here, false, env);
    check({ events, calls });
    for (const call of calls) {
      assert.ok(events.some(event => event.id === call.operation), 'Every model call must belong to a recorded operation');
      assert.equal(call.status, 0, call.stderr);
      assert.ok(!JSON.parse(call.stdout).is_error, call.stdout);
    }
    const report = renderTrace(events, calls, snapshotValues(root, artifacts, secrets), heading);
    // The built-in rules quote real paths in their examples: those lines are the project's own text.
    // Read from this run's copy: the checkout's files may have been edited since it started.
    const installed = join(root, 'home/.claude/skills', skillName);
    const rules = new Set(readdirSync(installed, { recursive: true }).filter(file => file.endsWith('.md'))
      .flatMap(file => readFileSync(join(installed, file), 'utf8').split('\n')));
    const written = report.split('\n').filter(line => !rules.has(line)).join('\n');
    for (const real of [homedir(), hostname(), userInfo().username]) {
      const named = written.split('\n').find(line => new RegExp(`(?<![\\w-])${RegExp.escape(real)}(?![\\w-])`).test(line));
      assert.equal(named, undefined, `The snapshot names this machine or its user (${real})`);
    }
    keepReplies(root);
    t.diagnostic(`${calls.filter(call => call.cached).length} of ${calls.length} replies came from an earlier recording`);
    writeFileSync(snapshot, report);
  });
}

function runConversation(t, here, smoke, extra) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ghd-e2e.')));
  t.after(() => {
    rmSync(root, { force: true, recursive: true });
    // The real CLI keeps the sessions of these calls in the real home, in folders named after this run's own.
    const kept = join(homedir(), '.claude/projects');
    if (!existsSync(kept)) return;
    for (const name of readdirSync(kept)) if (name.includes(`-${basename(root).replace('.', '-')}-`)) rmSync(join(kept, name), { force: true, recursive: true });
  });
  const claude = process.env.DASHBOARD_AI_CLAUDE;
  if (!smoke) assert.ok(claude?.startsWith('/') && existsSync(claude), 'Set DASHBOARD_AI_CLAUDE to the real Claude CLI executable');
  const tmux = spawnSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout.trim();
  assert.ok(tmux, 'tmux is required for the dashboard end-to-end test');
  const env = {
    PATH: `${root}/home/.local/bin:${process.env.PATH}`, HOME: join(root, 'home'), SHELL: '/bin/sh', TZ: 'UTC',
    GIT_CONFIG_NOSYSTEM: '1', DASHBOARD_AI_CLAUDE: smoke ? '' : claude,
    DASHBOARD_AI_CAPTURE: join(root, 'calls.jsonl'), DASHBOARD_AI_FAILURE: join(root, 'helper-error.txt'), DASHBOARD_E2E_TMUX: tmux,
    CLAUDE_CODE_SESSION_ID: 'demo-session', ...extra,
  };
  if (!smoke) {
    env.DASHBOARD_AI_AUTH_ENV = join(root, 'provider-environment.json');
    writeFileSync(env.DASHBOARD_AI_AUTH_ENV, JSON.stringify(process.env), { mode: 0o600 });
    env.DASHBOARD_AI_FRESH = process.env.DASHBOARD_AI_FRESH ?? '';
    if (process.env.CHROME) env.CHROME = process.env.CHROME;
  }
  const result = spawnSync(process.execPath, [here, '--conversation', root, smoke ? 'smoke' : 'live'],
    { env, encoding: 'utf8', timeout: smoke ? 55_000 : 890_000 });
  // A changed follow-up of a kept session: the cache forgot that session, and asks for all of it now.
  if (result.status !== 0 && existsSync(join(root, 'ask-again'))) return runConversation(t, here, smoke, extra);
  assert.equal(result.status, 0, [result.stderr, String(result.error),
    existsSync(join(root, 'dashboard.log')) ? readFileSync(join(root, 'dashboard.log'), 'utf8').slice(-3500) : ''].join('\n'));
  const capture = JSON.parse(readFileSync(join(root, 'conversation.json'), 'utf8'));
  if (smoke) {
    assert.ok(!existsSync(env.DASHBOARD_AI_CAPTURE), 'The transport smoke test must not call a model');
    return { root, ...capture, calls: [] };
  }
  const calls = readFileSync(env.DASHBOARD_AI_CAPTURE, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  // A call the scenario named (helper) belongs to that event, not to the server that sent it.
  for (const [index, id] of Object.entries(capture.claims)) calls[index].operation = id;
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
  const ports = new Map(secrets.filter(([real]) => /^http:/.test(real)).map(([real, sample]) => [new URL(real).port, new URL(sample).port]));
  // The user's messages, 20 seconds apart in the order the trace shows them.
  const clocks = new Map();
  const clock = real => {
    if (!clocks.has(real)) clocks.set(real, `[${new Date(exampleStart + clocks.size * 20_000).toISOString().slice(11, 19)}]`);
    return clocks.get(real);
  };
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
    .replace(/\b20\d{2}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\b/g, date => dates.get(date) ?? date)
    .replace(new RegExp(PORT, 'g'), port => ports.get(port) ?? port)
    .replace(/^\[\d\d:\d\d:\d\d\](?= USER\b)/gm, clock);
}

async function conversation(root, smoke, { setup, session }) {
  const work = join(root, 'home', 'Projects', 'release-dashboard');
  const home = join(root, 'home');
  const skill = join(home, '.claude/skills', skillName);
  const stateOf = checkout => join(home, '.local/state/github-ai-dashboard/checkouts', checkout.replaceAll('/', '%'));
  const state = stateOf(work);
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
  let typed = 0;
  const claims = {};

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
  cpSync(skillSource, skill, { recursive: true });
  const { hooksScript } = await import('../../server/data/skill-install.ts');
  run('sh', ['-c', hooksScript()]);
  const settings = JSON.parse(readFileSync(join(home, '.claude/settings.json'), 'utf8'));
  const tmux = join(home, '.local/bin/tmux');
  write(tmux, `#!/bin/sh\nexec "${process.env.DASHBOARD_E2E_TMUX}" -L "${socket}" -f /dev/null "$@"\n`, 0o755);
  write(join(home, '.local/bin/claude'), `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(fixture)}" "$@"\n`, 0o755);
  write(join(home, '.local/bin/gh'), `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(fakeGithub)}" "${join(root, 'github.json')}" "$@"\n`, 0o755);
  run('git', ['init', '-q', '-b', 'main']);
  const readme = join(work, 'README.md');
  write(readme, '# Release dashboard\n\nOpen saved reports from the checkout’s Artifacts column.\n');
  run('git', ['add', 'README.md']);
  run('git', ['-c', 'user.name=Alex', '-c', 'user.email=alex@example.test', 'commit', '-qm', 'Add release dashboard notes']);
  const pane = join(root, 'pane.mjs');
  // This process is the fake Claude terminal. It records the lines that actually
  // reach its stdin through the browser → dashboard → tmux path.
  write(pane, `import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
const { screen, background } = JSON.parse(readFileSync(process.argv[3], 'utf8'));
if (screen) console.log(screen);
if (background) spawn('/bin/sh', ['-c', background], { stdio: 'ignore' });
for await (const line of createInterface({ input: process.stdin })) appendFileSync(process.argv[2], JSON.stringify(line) + '\\n');
`);
  const { github = {}, terminal: shows = {} } = setup?.({ home, work, write, run, ago }) ?? {};
  write(join(root, 'github.json'), JSON.stringify({ prs: [], issues: [], teams: [], ...github }));
  write(join(root, 'pane.json'), JSON.stringify(shows));
  const tmuxCommand = args => run(tmux, args).trim();
  function terminal(name, command) {
    const paneId = tmuxCommand(['new-session', '-d', '-s', name, '-c', work, '-P', '-F', '#{pane_id}', command]);
    tmuxCommand(['set-option', '-t', paneId, '@ghs_checkout', work]);
    return paneId;
  }
  const agentPane = terminal('first-terminal-with-fake-agent', `"${process.execPath}" "${pane}" "${callsFile}" "${join(root, 'pane.json')}"; exit`);
  const bashPane = terminal(bashTerminal, 'exec bash');
  process.env.TMUX = tmuxCommand(['display-message', '-t', agentPane, '-p', '#{socket_path}']);
  process.env.TMUX_PANE = agentPane;
  let server;
  let terminalStream;
  try {
    begin('Dashboard startup');
    const startup = record('helper', { source: 'dashboard-startup' });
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
    await session({
      smoke, root, home, work, server, query, terminalId, checkoutId, checkoutPath, readme, scripts, secrets, artifactOrder,
      begin, record, note, helper, event, assistant, stop, toolUse, bash, report, prepare, readUpdates, rememberArtifacts, coopFrom,
      stateOf, tmuxCommand, run, bashPane, request, prompt: (text, hooks) => prompt(query('/api/terminals/input', { sid }), text, hooks),
    });
    if (!smoke) {
      await helperCalls(call => call.operation === startup.id, 'the dashboard checkout-naming helper');
      logTimes();
    }
    const artifacts = [...artifactOrder].map(id => {
      const meta = readFileSync(join(artifactStore, id, 'meta'), 'utf8');
      return { id, created: /^created=(.*)$/m.exec(meta)[1], question: /^question=.+$/m.test(meta) };
    });
    writeFileSync(join(root, 'conversation.json'), JSON.stringify({ events, artifacts, secrets, claims }));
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
    // Found in one look, their ids do not tell which came first: an answer goes before the decision asked again with it, then by file name.
    const place = id => {
      const meta = readFileSync(join(artifactStore, id, 'meta'), 'utf8');
      return `${/^question_id=/m.test(meta) ? 0 : 1} ${/^file=(.*)$/m.exec(meta)[1]} ${id}`;
    };
    const found = readdirSync(artifactStore).filter(id => !artifactOrder.has(id) && existsSync(join(artifactStore, id, 'meta')));
    for (const [, id] of found.map(id => [place(id), id]).sort()) artifactOrder.add(id);
  }
  function entry(type, content) {
    appendFileSync(transcript, JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content } }) + '\n');
  }
  function event(name, data = {}) {
    const output = [];
    const input = { ...hookInput, hook_event_name: name, ...data };
    for (const group of settings.hooks[name] ?? []) {
      if (group.matcher && group.matcher !== (data.tool_name ?? data.notification_type)) continue;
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
  async function request(method, url, body, type = 'application/json', timeout = 12_000) {
    const input = { method, url, ...(body !== undefined ? { body } : {}) };
    const called = record('dashboard', { name: new URL(url).pathname, request: input });
    const headers = { Connection: 'close', ...(body === undefined ? {} : { 'Content-Type': type, Origin: new URL(url).origin }) };
    const response = await fetch(url, { method, headers,
      ...(body === undefined ? {} : { body: type === 'application/json' ? JSON.stringify(body) : body }), signal: AbortSignal.timeout(timeout) });
    const payload = await response.text();
    called.response = { status: response.status, body: payload };
    assert.ok(response.ok, `${method} ${url}: ${response.status} ${payload}`);
    return payload;
  }
  async function prompt(url, text, hooks = true) {
    await request('POST', url, text + '\r', 'text/plain');
    const line = await until(() => existsSync(callsFile) && readFileSync(callsFile, 'utf8').trimEnd().split('\n')[typed], 'terminal input');
    typed++;
    const received = JSON.parse(line);
    assert.equal(received, text);
    entry('user', received);
    return withOperation(record('message', { role: 'user', text: received }), () => hooks ? event('UserPromptSubmit', { prompt: received }) : []);
  }
  /** Something said or shown outside the agent's own transcript: on GitHub, by the user on the page, by the dashboard. */
  function note(title, text) {
    return record('note', { title, text });
  }
  /** A time `minutes` before now, as GitHub gives it, shown in the snapshot as that long before its example start. */
  function ago(minutes) {
    const iso = start => `${new Date(Math.floor(start / 60_000) * 60_000 - minutes * 60_000).toISOString().slice(0, 19)}Z`;
    const spoken = time => time.slice(0, 16).replace('T', ' ');
    const [real, example] = [iso(Date.now()), iso(exampleStart)];
    secrets.push([real, example], [spoken(real), spoken(example)]);
    return real;
  }
  /** `text` in the cooperation log, from the terminal `paneId`. */
  function coopFrom(paneId, name, text) {
    const earlier = process.env.TMUX_PANE;
    const action = record('coop-entry', { terminal: name, text: `sh scripts/coop log ${name} ${JSON.stringify(text)}` });
    process.env.TMUX_PANE = paneId;
    try { withOperation(action, () => run('sh', [join(scripts, 'coop'), 'log', name, text])); }
    finally { process.env.TMUX_PANE = earlier; }
  }
  /** The clock of every checkout's log, shown as the example day's: a run may pass from one minute to the next. */
  function logTimes() {
    const checkouts = join(home, '.local/state/github-ai-dashboard/checkouts');
    const logs = readdirSync(checkouts).map(name => join(checkouts, name, 'cooperation.md')).filter(existsSync);
    const times = new Set(logs.flatMap(log => [...readFileSync(log, 'utf8').matchAll(/^(\d{4}-\d\d-\d\d \d\d:\d\d) \[/gm)].map(match => match[1])));
    assert.ok(times.size, 'The cooperation log has no line');
    for (const time of times) secrets.push([time, '2026-01-02 12:00']);
  }
  /** The recorded calls that match, each with its place in the capture, once there is one and `settled` holds. */
  function helperCalls(matches, what, settled = () => true) {
    const unclaimed = () => (existsSync(process.env.DASHBOARD_AI_CAPTURE)
      ? readFileSync(process.env.DASHBOARD_AI_CAPTURE, 'utf8').split('\n').filter(Boolean).map((line, index) => ({ ...JSON.parse(line), index })) : [])
      .filter(call => !(call.index in claims));
    // A retry inside a session is sent only what went wrong: it belongs to the call that opened the session.
    const session = ({ args }) => args[args.findIndex(arg => arg === '--session-id' || arg === '--resume') + 1];
    const recorded = () => {
      const calls = unclaimed();
      const found = calls.filter(matches);
      return calls.filter(call => found.includes(call) || (call.input.startsWith('# Your previous answer broke') && found.some(first => session(first) === session(call))));
    };
    return until(() => {
      if (existsSync(process.env.DASHBOARD_AI_FAILURE)) throw new Error(readFileSync(process.env.DASHBOARD_AI_FAILURE, 'utf8'));
      return settled() && recorded().length && recorded();
    }, () => `${what}. Calls nobody claimed:\n${unclaimed().map(call => call.input.slice(0, 200)).join('\n---\n')}`, 300_000);
  }
  /**
   * The calls the dashboard made on its own that match, its retries included, shown here as `source`. The server
   * sends them all from one process, so the scenario says which is which by what they ask.
   */
  async function helper(source, matches, settled) {
    const calls = await helperCalls(call => matches(call.input), source, settled);
    const { id } = record('helper', { source });
    for (const { index } of calls) claims[index] = id;
    return calls.map(call => JSON.parse(call.stdout));
  }
}
