#!/usr/bin/env node
// How many `claude` calls, and how big a prompt, each thing the dashboard does
// costs: a cold start, a page open, a second sweep, a restart, a prompt save,
// and the hooks at a typed prompt and at a turn end. Nothing reaches Anthropic.
//
//   node bin/ai-bench.mjs [--port 7821] [--quiet 30] [--json out.json] [--gh-cache dir] [--ignore a,b] [--hooks-only] <checkout> [checkout ...]
//
// Each checkout is a copy of the dashboard on some branch,
// so one run can compare two branches on the same data. Its data/ folder is
// deleted first: use a checkout made for this, not the one you run. --ignore
// fills the Settings field "ignored checkouts" (path pieces, comma-separated),
// for a checkout whose broken git stops the page from loading.
//
// What it puts first in PATH, in a folder of its own:
//   claude  records the call (model, prompt characters, call shape) and
//           answers with a canned reply, or with an error in the "fail" events.
//           The prompt itself is not kept.
//   gh      the real gh, read-only and cached on disk: both branches see the
//           same GitHub data, and GitHub is asked each thing once per cache.
//           Writes (a comment, a merge, a gist) are refused.
//   ssh     twin-servers/fake-ssh: no host answers.
//   sh      /bin/sh, but a script that writes the dashboard's own state
//           (~/.local/state/github-ai-dashboard: TODO lists, ports) gets a
//           scratch HOME: a canned verdict must not land in your real one.
// The server runs with TWIN_SERVERS=true (no skill install into ~/.claude, no
// plugins, no settings gist) and TWIN_DEEP_JUDGE=true (the in-depth judge on).
// It reads your real checkouts and GitHub account, as the dashboard does, and
// writes only under this checkout's data/ and the run's scratch folder.
//
// Tokens are estimated as characters / 4. The count excludes what the CLI adds
// around each prompt (its system prompt, tool definitions).
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : fallback; };
const PORT = Number(flag('--port', '7821'));
const QUIET_S = Number(flag('--quiet', '30'));
const jsonOut = flag('--json', null);
const HOOKS_ONLY = args.includes('--hooks-only') && !!args.splice(args.indexOf('--hooks-only'), 1);
const IGNORE = flag('--ignore', '').split(',').map((piece) => piece.trim()).filter(Boolean);
const HERE = resolve(dirname(new URL(import.meta.url).pathname), '..');
const WORK = mkdtempSync(join(tmpdir(), 'ai-bench-'));
const GH_CACHE = resolve(flag('--gh-cache', join(WORK, 'gh-cache')));
if (!args.length) throw new Error('Name the checkout(s) to measure. Their data/ is deleted: never the dashboard you use.');
const roots = args.map((root) => resolve(root));
const BIN = join(WORK, 'bin');
const CALLS = join(WORK, 'calls.jsonl');
mkdirSync(BIN, { recursive: true });
mkdirSync(GH_CACHE, { recursive: true });

const realGh = spawnSync('sh', ['-c', 'command -v gh'], { encoding: 'utf8' }).stdout.trim();
if (!realGh) throw new Error('gh is not on PATH.');

// --- the stand-ins -----------------------------------------------------------

/** A value that passes `schema`: the smallest one. */
const FAKE_CLAUDE = `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
const argv = process.argv.slice(2);
if (argv[0] === '--version') { console.log('0.0.0 (ai-bench stand-in)'); process.exit(0); }
const W = ${JSON.stringify(WORK)};
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const stdin = readFileSync(0, 'utf8');
const system = opt('--system-prompt') ?? '';
const schema = opt('--json-schema') ? JSON.parse(opt('--json-schema')) : null;
const props = Object.keys(schema?.properties ?? {});
const kind = props.includes('todo') ? 'in-depth judge' : props.includes('stalled') ? 'stall check' : schema ? 'json question' : 'text question';
const read = (name, fallback) => { try { return readFileSync(W + '/' + name, 'utf8').trim(); } catch { return fallback; } };
const mode = read('mode', 'fail');
appendFileSync(W + '/calls.jsonl', JSON.stringify({ event: read('event', '?'), model: opt('--model') ?? '?', kind, tools: opt('--tools') ?? '', system: !!system, chars: stdin.length + system.length, mode }) + '\\n');
if (mode === 'fail') { console.log(JSON.stringify({ is_error: true, result: 'ai-bench: claude is a stand-in here' })); process.exit(1); }
const smallest = (s) => {
  if (!s || typeof s !== 'object') return null;
  if ('const' in s) return s.const;
  if (s.enum) return s.enum[0];
  const one = s.anyOf?.[0] ?? s.oneOf?.[0];
  if (one) return smallest(one);
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  if (type === 'object' || s.properties) return Object.fromEntries((s.required ?? []).map((k) => [k, smallest(s.properties?.[k])]));
  if (type === 'array') return Array.from({ length: s.minItems ?? 0 }, () => smallest(s.items));
  if (type === 'boolean') return false;
  if (type === 'number' || type === 'integer') return s.minimum ?? 0;
  if (type === 'null') return null;
  return 'ok'.padEnd(s.minLength ?? 0, '.');
};
const answer = schema ? smallest(schema) : { statusText: 'ok', statusClass: 'good' };
console.log(JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(answer), structured_output: schema ? answer : undefined, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 } }));
`;

// gh, read-only: what the twin-servers host proxy allows, cached on disk by (args, stdin).
const FAKE_GH = `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
const argv = process.argv.slice(2);
const stdin = process.stdin.isTTY ? '' : readFileSync(0, 'utf8');
const READS = { pr: ['view', 'diff', 'list', 'status', 'checks'], issue: ['view', 'list', 'status'], repo: ['view', 'list'], run: ['view', 'list'], search: ['prs', 'issues', 'repos', 'commits', 'code'], auth: ['status'], release: ['view', 'list'] };
const method = (() => { const i = argv.findIndex((a) => a === '-X' || a === '--method'); return i >= 0 ? argv[i + 1].toUpperCase() : null; })();
const graphql = argv[0] === 'api' && argv[1] === 'graphql';
const read = argv[0] === '--version'
  || (argv[0] === 'api' && !argv.includes('--input') && (graphql ? !/\\bmutation\\b/.test(argv.join(' ') + stdin) : (method ?? 'GET') === 'GET' && !argv.some((a) => /^-[fF]$|^--(raw-)?field$/.test(a))))
  || (READS[argv[0]] ?? []).includes(argv[1]);
if (!read) { appendFileSync(${JSON.stringify(join(WORK, 'gh-refused.log'))}, argv.join(' ') + '\\n'); process.stderr.write('ai-bench: gh write refused\\n'); process.exit(1); }
const file = ${JSON.stringify(GH_CACHE)} + '/' + createHash('sha256').update(JSON.stringify([argv, stdin])).digest('hex') + '.json';
let hit = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
if (!hit) {
  const run = spawnSync(${JSON.stringify(realGh)}, argv, { input: stdin, maxBuffer: 1 << 30 });
  hit = { code: run.status ?? 1, stdout: run.stdout.toString('base64'), stderr: run.stderr.toString('base64') };
  writeFileSync(file, JSON.stringify(hit));
}
process.stderr.write(Buffer.from(hit.stderr, 'base64'));
process.stdout.write(Buffer.from(hit.stdout, 'base64'), () => process.exit(hit.code));
`;

const FAKE_SH = `#!/bin/sh
case "$*" in *local/state/github-ai-dashboard*) HOME=${JSON.stringify(join(WORK, 'state-home'))}; export HOME ;; esac
exec /bin/sh "$@"
`;

writeFileSync(join(BIN, 'sh'), FAKE_SH);
writeFileSync(join(BIN, 'claude'), FAKE_CLAUDE);
writeFileSync(join(BIN, 'gh'), FAKE_GH);
copyFileSync(join(HERE, 'twin-servers/fake-ssh/ssh'), join(BIN, 'ssh'));
for (const name of ['claude', 'gh', 'ssh', 'sh']) chmodSync(join(BIN, name), 0o755);
const PATH = `${BIN}:${process.env.PATH}`;

// --- driving the server ----------------------------------------------------------

const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
const setEvent = (event) => writeFileSync(join(WORK, 'event'), event);
const setMode = (mode) => writeFileSync(join(WORK, 'mode'), mode);
const callCount = () => (existsSync(CALLS) ? readFileSync(CALLS, 'utf8').split('\n').filter(Boolean).length : 0);
const base = `http://127.0.0.1:${PORT}`;
let server = null;
let log = '';

function start(root, tag) {
  if (IGNORE.length) { mkdirSync(join(root, 'data'), { recursive: true }); writeFileSync(join(root, 'data/ignored-checkouts.json'), JSON.stringify({ pieces: IGNORE })); }
  log = join(WORK, `server-${tag}.log`);
  const env = { ...process.env, PATH, PORT: String(PORT), TWIN_SERVERS: 'true', TWIN_DEEP_JUDGE: 'true' };
  delete env.CLAUDECODE;
  const out = openSync(log, 'a');
  server = spawn(process.execPath, ['server.js'], { cwd: root, env, stdio: ['ignore', out, out] });
}

async function stop() {
  if (!server) return;
  const gone = new Promise((done) => { server.once('exit', done); });
  server.kill('SIGTERM');
  await Promise.race([gone, sleep(10_000)]);
  if (server.exitCode === null) server.kill('SIGKILL');
  server = null;
  await sleep(1000);
}

const get = async (path) => { const answer = await fetch(base + path, { signal: AbortSignal.timeout(300_000) }); return answer.text(); };
const post = (path, body = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(900_000) }).then((answer) => answer.text());

async function up() {
  for (let i = 0; i < 600; i++) {
    if (server.exitCode !== null) throw new Error(`the server exited: see ${log}`);
    if (await fetch(base + '/', { signal: AbortSignal.timeout(300_000) }).then((answer) => answer.ok, () => false)) return;
    const broken = /^\/ failed: .*\n.*not a git repository: (.*)$/m.exec(readFileSync(log, 'utf8'));
    if (broken) throw new Error(`the page fails on a broken checkout (${broken[1]}): pass its path in --ignore`);
    await sleep(1000);
  }
  throw new Error('the server did not answer / in 10 minutes');
}

/** Wait until the server has started no gh, git or claude for QUIET_S seconds: the sweep is over. */
async function settle(maxMinutes = 30) {
  const busy = () => (readFileSync(log, 'utf8').match(/runCmd > (gh|git|claude) /g) ?? []).length + callCount();
  let last = busy();
  let still = 0;
  for (const end = Date.now() + maxMinutes * 60_000; Date.now() < end && still < QUIET_S; still += 2) {
    await sleep(2000);
    const now = busy();
    if (now !== last) { last = now; still = 0; }
  }
}

/** A page opened and scrolled to the end: each row without a verdict in the HTML asks /api/ai-row for its own. */
async function openPage() {
  const html = await get('/');
  const rows = [...html.matchAll(/@get\('(\/api\/ai-row\?[^']+)'\)/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  for (const row of rows) await get(row).catch(() => {});
  return rows.length;
}

const PROMPT_IDS = ['deepJudge', 'nextSteps', 'reviewSteps'];
/** Save a prompt with one line added at its end, as an edit in the prompt editor would. */
async function savePrompt(root, id) {
  const text = execFileSync(process.execPath, ['--input-type=module', '-e', `const { prompts } = await import('./server/data/prompts.ts'); process.stdout.write(prompts.text(${JSON.stringify(id)}));`], { cwd: root, encoding: 'utf8' });
  await post(`/api/prompt?id=${id}`, { _prompt: { [id]: `${text}\n\nBe brief.` } });
}

// --- the hooks ---------------------------------------------------------------------

/**
 * One typed prompt and one turn end, through the hooks the skill installs:
 * prompt-questions.ts on UserPromptSubmit, stop-hook.ts on Stop. They act only in
 * a tmux terminal the dashboard opened, so a stand-in tmux (first in PATH) says
 * this is one, in a throwaway git checkout and HOME.
 */
async function hooks(root, name) {
  const H = join(root, 'skills/github-ai-dashboard-superpowers/scripts/hooks');
  const home = join(WORK, 'hook-home');
  const repo = join(home, 'checkout');
  const hookBin = join(WORK, 'hook-bin');
  rmSync(home, { recursive: true, force: true });
  mkdirSync(repo, { recursive: true });
  mkdirSync(hookBin, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo });
  writeFileSync(join(hookBin, 'tmux'), `#!/bin/sh
while [ "$1" = -u ]; do shift; done
case "$*" in
  *'#{@ghs_checkout}'*) echo ${JSON.stringify(repo)} ;;
  *'#{session_id}'*) printf '$1\\t1700000000\\tbench\\n' ;;
  list-sessions*) echo 'bench: 1 windows' ;;
esac
`);
  chmodSync(join(hookBin, 'tmux'), 0o755);
  const transcript = join(home, 'transcript.jsonl');
  const at = (s) => new Date(Date.now() - s * 1000).toISOString();
  const prompt = 'The login page throws on submit. Fix it, and tell me what you changed.';
  writeFileSync(transcript, [
    { type: 'user', timestamp: at(60), message: { role: 'user', content: prompt } },
    { type: 'assistant', timestamp: at(30), message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: `${repo}/login.ts` } }] } },
    { type: 'assistant', timestamp: at(1), message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed: login.ts read the form before it existed. It now waits for it.' }] } },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n');
  const env = { ...process.env, PATH: `${hookBin}:${PATH}`, HOME: home, TMUX: '/tmp/ai-bench-tmux,1,0', TMUX_PANE: '%0' };
  delete env.CLAUDECODE;
  const input = { session_id: '00000000-0000-0000-0000-000000000000', transcript_path: transcript, cwd: repo };
  const result = {};
  for (const [event, script, extra] of [['hook: typed prompt', 'prompt-questions.ts', { prompt }], ['hook: turn end', 'stop-hook.ts', {}]]) {
    const before = callCount();
    setEvent(`${name} | ${event}`);
    spawnSync(process.execPath, [join(H, script)], { cwd: repo, env, input: JSON.stringify({ ...input, ...extra }), timeout: 300_000 });
    // prompt-questions hands the listing to a detached child: give it time to ask.
    for (let i = 0; i < 30 && callCount() === before; i++) await sleep(500);
    await sleep(3000);
    result[event] = callCount() - before;
  }
  return result;
}

// --- the run ------------------------------------------------------------------------

const git = (root, ...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' }).stdout?.trim() ?? '';
const branchOf = (root) => git(root, 'branch', '--show-current') || root;
const shortSha = (root) => git(root, 'rev-parse', '--short', 'HEAD');

/** The events, in order. Each is [name, mode, action]: everything `claude` is asked between its start and its end counts for it. */
const EVENTS = (root) => [
  ['cold start', 'ok', async () => { rmSync(join(root, 'data'), { recursive: true, force: true }); start(root, 'a'); await up(); await settle(); }],
  ['page open, all cached', 'ok', async () => { await openPage(); await settle(); }],
  ['second sweep (refresh)', 'ok', async () => { await post('/api/refresh'); await settle(); }],
  ...PROMPT_IDS.map((id) => [`save prompt ${id}`, 'ok', async () => { await savePrompt(root, id); await settle(); }]),
  ['restart, warm cache', 'ok', async () => { await stop(); start(root, 'b'); await up(); await settle(); }],
  ['cold start, every call fails', 'fail', async () => { await stop(); rmSync(join(root, 'data'), { recursive: true, force: true }); start(root, 'c'); await up(); await settle(); }],
  ['page open after failures', 'fail', async () => { await openPage(); await settle(); }],
  ['second sweep after failures', 'fail', async () => { await post('/api/refresh'); await settle(); await stop(); }],
];

const report = [];
// A run that throws leaves no server behind.
process.on('exit', () => { server?.kill('SIGKILL'); });
for (const root of roots) {
  const name = `${branchOf(root)} ${shortSha(root)}`;
  for (const [event, mode, action] of HOOKS_ONLY ? [] : EVENTS(root)) {
    setEvent(`${name} | ${event}`);
    setMode(mode);
    const t = Date.now();
    process.stderr.write(`${name}: ${event}...`);
    await action();
    process.stderr.write(` ${Math.round((Date.now() - t) / 1000)} s\n`);
  }
  setMode('ok');
  const hookCalls = await hooks(root, name);
  process.stderr.write(`${name}: hooks ${JSON.stringify(hookCalls)}\n`);
  const calls = readFileSync(CALLS, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  for (const [event] of [...(HOOKS_ONLY ? [] : EVENTS(root)), ['hook: typed prompt'], ['hook: turn end']]) {
    const mine = calls.filter((call) => call.event === `${name} | ${event}`);
    const by = {};
    for (const call of mine) {
      const key = `${call.model} ${call.kind}${call.system ? ' +system prompt' : ''}`;
      by[key] ??= { calls: 0, chars: 0 };
      by[key].calls++;
      by[key].chars += call.chars;
    }
    report.push({ branch: name, event, calls: mine.length, chars: mine.reduce((sum, call) => sum + call.chars, 0), by });
  }
}
await stop();

// --- the table ------------------------------------------------------------------------

const k = (n) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : String(n));
const lines = ['| event | ' + [...new Set(report.map((r) => r.branch))].join(' | ') + ' |', '|---|' + [...new Set(report.map((r) => r.branch))].map(() => '---|').join('')];
for (const event of [...new Set(report.map((r) => r.event))]) {
  const cells = [...new Set(report.map((r) => r.branch))].map((branch) => {
    const r = report.find((one) => one.branch === branch && one.event === event);
    if (!r || !r.calls) return '0';
    const parts = Object.entries(r.by).sort((a, b) => b[1].calls - a[1].calls).map(([key, v]) => `${v.calls} ${key}`);
    return `${r.calls} calls, ~${k(Math.round(r.chars / 4))} tok (${parts.join(', ')})`;
  });
  lines.push(`| ${event} | ${cells.join(' | ')} |`);
}
console.log(lines.join('\n'));
const refused = existsSync(join(WORK, 'gh-refused.log')) ? readFileSync(join(WORK, 'gh-refused.log'), 'utf8').split('\n').filter(Boolean).length : 0;
console.log(`\ngh writes refused: ${refused}. Logs and call records: ${WORK}`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2));
