#!/usr/bin/env node
// Host-side proxy for the twin-servers containers. Run it yourself and leave it
// running — it is deliberately NOT in the Procfile, so its cache outlives server
// restarts.
//
// It executes the real `gh`/`claude` with the host user's credentials, which is
// why neither container needs to authenticate. Both sides hit the same proxy, so
// the A/B comparison stays apples-to-apples.
//
// The proxy also multiplexes + caches. Both A/B containers issue largely
// identical gh/claude calls, often at the same moment. We:
//   - cache completed results in memory keyed by (bin, args, stdin), so the
//     second container's call (and any later identical one) is served without
//     re-executing on the host; and
//   - dedupe in-flight calls — if a second identical request arrives while the
//     first is still running, it attaches to the same child instead of
//     spawning a duplicate.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// Colour only when attached to a terminal, so a redirected log stays clean.
const COLOR = process.stdout.isTTY;
const green = (t) => (COLOR ? `\x1b[32m${t}\x1b[0m` : t);
const red = (t) => (COLOR ? `\x1b[31m${t}\x1b[0m` : t);
const dim = (t) => (COLOR ? `\x1b[2m${t}\x1b[0m` : t);

const PORT = process.env.TWIN_CMD_PROXY_PORT || 7799;
const ALLOWED = new Set(['gh', 'claude']);

// Read-only guard.
// This proxy runs the host user's REAL, logged-in `gh`. An A/B run drives the
// dashboard hundreds of times with nobody watching, so a single mutating
// command that slips through writes to a real GitHub account — closes a PR,
// posts a comment, deletes a release. Every call is therefore checked against
// an ALLOWLIST before anything is spawned, and refused calls never reach the
// cache: a refusal must be loud every single time, not memoised into silence.
//
// Allowlist, not blocklist, on purpose. `gh` grows new subcommands with every
// release; a blocklist is a promise to keep up with them and we would lose.
// Anything not named here is refused, which fails closed — a read the app
// legitimately needs will break loudly and get added, rather than a write
// slipping by quietly.
//
// There is deliberately NO off switch. An env-var disarm would be inherited:
// twin-servers spreads `...process.env` into the compose/Overmind environment,
// so one stale export in a shell profile would silently unarm this for every
// future run — the exact failure this exists to prevent. To let a write
// through, edit the allowlist below and mean it.

// `gh <group> <verb>` pairs that only ever print. Anything that creates, edits,
// closes, merges, deletes, comments or clones is absent on purpose — including
// `gh repo clone`, which writes to the host disk.
const READ_ONLY_VERBS = {
  pr: new Set(['view', 'diff', 'list', 'status', 'checks']),
  issue: new Set(['view', 'list', 'status']),
  repo: new Set(['view', 'list']),
  release: new Set(['view', 'list']),
  run: new Set(['view', 'list']),
  search: new Set(['prs', 'issues', 'repos', 'commits', 'code']),
  label: new Set(['list']),
};

// Flags that make `gh api` write. `-X/--method` sets the verb outright;
// `--input` sends a request body; the field flags make gh default to POST.
const API_METHOD_FLAGS = new Set(['-X', '--method']);
const API_FIELD_FLAGS = new Set(['-f', '-F', '--field', '--raw-field']);
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Flags that would let `claude` act instead of answer. The app only ever asks
// it to summarise text on stdin (`claude -p --model haiku`), and a claude with
// tools could reach GitHub on its own — right past every check above.
const CLAUDE_BANNED_FLAGS = new Set([
  '--dangerously-skip-permissions',
  '--allowedTools', '--allowed-tools',
  '--tools',
  '--permission-mode',
  '--mcp-config',
  '--add-dir',
]);

// `gh api graphql` is ALWAYS an HTTP POST, and the app depends on it for issue
// and PR detail reads, so it cannot be refused wholesale. Read the query
// instead. GraphQL cannot express a write without the `mutation` keyword — the
// anonymous `{ … }` shorthand is query-only per spec — so that keyword is the
// bomb. A query merely containing the word in a string is refused too; that is
// the failure direction we want.
function guardGraphql(args) {
  const fields = [];
  for (let i = 0; i < args.length; i++) {
    if (API_FIELD_FLAGS.has(args[i])) fields.push(args[i + 1] || '');
  }
  // The other fields are the query's variables (`-f q=…` for a search): a
  // variable is a value, and cannot turn a query into a mutation.
  const queries = fields.filter((f) => f.startsWith('query='));
  if (queries.length !== 1) return '`gh api graphql` without exactly one `query=` field';
  if (/\bmutation\b/i.test(queries[0])) return '`gh api graphql` query contains a mutation';
  return null;
}

function guardGhApi(args) {
  const endpoint = args.find((a) => !a.startsWith('-'));
  if (!endpoint) return '`gh api` with no endpoint';
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--input') return '`gh api --input` sends a request body';
    // Both `-X POST` and `--method=POST` spellings.
    if (API_METHOD_FLAGS.has(a) && WRITE_METHODS.has((args[i + 1] || '').toUpperCase())) {
      return `\`gh api ${a} ${args[i + 1]}\` is a write`;
    }
    const eq = a.indexOf('=');
    if (eq > 0 && API_METHOD_FLAGS.has(a.slice(0, eq)) && WRITE_METHODS.has(a.slice(eq + 1).toUpperCase())) {
      return `\`gh api ${a}\` is a write`;
    }
  }
  if (endpoint === 'graphql') return guardGraphql(args);
  // On a REST endpoint the field flags alone flip gh to POST.
  if (args.some((a) => API_FIELD_FLAGS.has(a))) return '`gh api` with -f/-F fields defaults to POST';
  return null;
}

function guardGh(args) {
  if (!args.length) return '`gh` with no subcommand';
  // Flags-only invocations (`gh --version`) never dispatch a subcommand.
  if (args[0].startsWith('-')) {
    const informational = args.every((a) => a === '--version' || a === '--help');
    return informational ? null : `\`gh ${args.join(' ')}\` is not an allowed flag-only call`;
  }
  const [group, ...rest] = args;
  if (group === 'api') return guardGhApi(rest);
  const verbs = READ_ONLY_VERBS[group];
  if (!verbs) return `\`gh ${group}\` is not on the read-only allowlist`;
  const verb = rest.find((a) => !a.startsWith('-'));
  if (!verb || !verbs.has(verb)) return `\`gh ${group} ${verb || '<none>'}\` is not a read-only verb`;
  return null;
}

// The in-depth judge (server/data/deep-judge.ts), let in only when this proxy
// was started with TWIN_DEEP_JUDGE=true: opus reading one staged checkout,
// with no tool but Read, Grep and Glob. It runs in the HOST copy of that
// checkout (stage-checkouts.mjs), the folder the container mounts read-only.
const DEEP_JUDGE = process.env.TWIN_DEEP_JUDGE === 'true';
const STAGED = join(homedir(), '.cache', 'github-ai-dashboard-twin-checkouts');
const DEEP_FLAGS = ['--restricted', '--tools', 'Read,Grep,Glob'];

/** The host folder a container's working directory stands for: only one inside its staged checkouts, else null. */
function stagedDir(cwd) {
  const match = /^\/home\/[^/]+\/checkouts\/(.+)$/.exec(cwd || '');
  if (!match) return null;
  const dir = resolve(STAGED, match[1]);
  return dir.startsWith(`${STAGED}/`) && existsSync(dir) ? dir : null;
}

/** `--tools ""` takes every tool away: it is the one use of a banned flag that makes claude do less. */
const noTools = (args, at) => args[at] === '--tools' && args[at + 1] === '';

function guardClaude(args, cwd) {
  const banned = args.find((a, at) => CLAUDE_BANNED_FLAGS.has(a.split('=')[0]) && !noTools(args, at));
  if (!banned) return null;
  const deep = DEEP_JUDGE && DEEP_FLAGS.every((flag, at) => args[args.indexOf('--restricted') + at] === flag)
    && args.filter((a) => CLAUDE_BANNED_FLAGS.has(a.split('=')[0])).length === 1;
  if (deep && stagedDir(cwd)) return null;
  return deep ? `the in-depth judge runs only in a staged checkout, not in ${cwd}` : `\`claude ${banned}\` can act on its own`;
}

// Returns a refusal reason, or null when the call may run.
function refuse(bin, args, cwd) {
  return bin === 'gh' ? guardGh(args) : guardClaude(args, cwd);
}

// Cap concurrent `claude` children only. Without this, an A/B visreg run with
// parallelism>1 — each side driving CONCURRENCY-many claude calls across
// several tabs at once — asks the host to spawn dozens of `claude` processes
// simultaneously. Each is a heavyweight node process; enough of them exhaust
// host RAM and wedge Docker Desktop. We run at most MAX_CLAUDE at a time and
// queue the rest; multiplexing still collapses identical calls onto one child,
// so the cap throttles only DISTINCT claude work.
//
// `gh` is deliberately NOT capped: it's a light, fast Go binary, and a cold
// service's first full pass fires a burst of gh calls. Queuing those behind
// long-running claude jobs (head-of-line blocking) starved the render and timed
// it out. gh runs immediately; only the heavy binary is throttled.
const MAX_CLAUDE = Number(process.env.TWIN_CMD_PROXY_MAX_CONCURRENCY || 16);
let claudeRunning = 0;
let claudeQueued = 0;
const waiters = [];     // resolve fns for queued claude calls, FIFO

function acquireClaudeSlot() {
  if (claudeRunning < MAX_CLAUDE) { claudeRunning++; return Promise.resolve(); }
  claudeQueued++;
  return new Promise((resolve) => waiters.push(resolve));
}
function releaseClaudeSlot() {
  claudeRunning--;
  if (waiters.length) { claudeQueued--; claudeRunning++; waiters.shift()(); }
}

// Backs GET /inflight, a curl-it-yourself view of whether either A/B side still
// has gh/claude work outstanding. Nothing polls it — the tests settle on the
// page instead (settleAi), so this is a debugging aid, not a test dependency.
// `childrenRunning` counts ALL host children (gh + claude) so a short gh call
// still registers; `claudeQueued` adds claude calls parked for a slot (a brief
// gap between waves must NOT read as idle). With multiplexing, N identical
// calls count as 1 — the right signal.
let childrenRunning = 0;
let totalServed = 0;
let dedupedCalls = 0;
let cacheHits = 0;
// How long a cache hit waits before it answers, in ms: none unless
// TWIN_CMD_PROXY_HIT_DELAY_MS asks for it. A/B runs ask for 1000 (CLAUDE.md,
// "AB tests"); without it a twin's first sweep, hundreds of cached calls,
// settles in about a minute instead of four.
const HIT_DELAY_MS = Number(process.env.TWIN_CMD_PROXY_HIT_DELAY_MS || 0);
let refusedCalls = 0;

// A completed call is cached whatever its exit code — success and failure get
// exactly the same treatment. The point of this proxy is that identical input
// yields identical output on BOTH A/B sides, and any rule that re-runs some
// results but not others makes the answer depend on WHEN a side asked: control
// gets the cached error, experiment re-executes later against moved state, and
// the two screenshots disagree. Caching everything also stops a deterministic
// failure — `gh pr diff` on a >300-file PR (HTTP 406), `gh api
// repos/<repo>/branches/<branch>` for a branch never pushed (404) — from
// spending real API quota on every page load of an A/B run.
// The cost: a transient failure (rate limit) sticks for the proxy's lifetime.
// The cache is in memory only, so clearing it means restarting this process by
// hand — Overmind does not manage it (see twin-servers/Procfile). The one
// exception is a TCP connect timeout (isConnectTimeout below): those happened
// several times per run and each one broke a row for good.
const cache = new Map();   // key -> { code, stdout, stderr }
const pending = new Map(); // key -> Promise<{ code, stdout, stderr }>

function cacheKey(bin, args, stdinB64) {
  return createHash('sha256')
    .update(bin).update('\0')
    .update(JSON.stringify(args || [])).update('\0')
    .update(stdinB64 || '')
    .digest('hex');
}

/**
 * gh's message when the TCP connection to GitHub never opened. Go words it two
 * ways depending on which timer fires first, and both showed up in one run:
 *   dial tcp 140.82.121.6:443: connect: operation timed out
 *   dial tcp 140.82.121.5:443: i/o timeout
 * Two more ways the same blink shows once the socket IS open (seen 2026-11-30,
 * four rows broken for the proxy's lifetime):
 *   net/http: TLS handshake timeout
 *   read tcp ...: read: connection reset by peer
 */
function isConnectTimeout(result) {
  return result.code !== 0
    && /dial tcp [^\n]*(operation timed out|i\/o timeout)|TLS handshake timeout|read: connection reset by peer/.test(Buffer.from(result.stderr || '', 'base64').toString());
}

function runHost(bin, args, stdinB64, cwd = undefined) {
  return new Promise((resolve) => {
    // Run the real binary with the host's own env so credentials/HOME resolve
    // correctly. Drop CLAUDECODE so a nested `claude` behaves like a normal CLI
    // call (the proxy itself may have been launched from within Claude Code).
    // Neutralize colour forcing: if the host has CLICOLOR_FORCE/GH_FORCE_TTY set
    // (Overmind runs us under a tmux PTY), `gh api` emits ANSI codes that break
    // the app's JSON.parse. NO_COLOR + dropping the forcing vars keeps output plain.
    // DISABLE_AUTOUPDATER: a `claude` that self-updates replaces the binary
    // under every sibling still starting, and they die with `spawn claude
    // EACCES`. Sixteen may be starting at once here.
    const env = { ...process.env, NO_COLOR: '1', DISABLE_AUTOUPDATER: '1' };
    delete env.CLAUDECODE;
    delete env.CLICOLOR_FORCE;
    delete env.GH_FORCE_TTY;
    delete env.FORCE_COLOR;
    const child = spawn(bin, args || [], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    childrenRunning++;
    const out = [], err = [];
    let settled = false;
    // Safety net: strip any SGR colour codes that slip through, so callers
    // always get parseable text regardless of how the host was launched.
    const stripAnsi = (buf) => Buffer.from(buf.toString('utf8').replace(/\x1b\[[0-9;]*m/g, ''));
    const settle = (obj) => {
      if (settled) return;
      settled = true;
      childrenRunning--;
      totalServed++;
      resolve(obj);
    };
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => settle({ code: 127, stdout: '', stderr: Buffer.from(`${bin}: ${e.message}`).toString('base64') }));
    child.on('close', (code) => settle({
      code: code ?? 1,
      stdout: stripAnsi(Buffer.concat(out)).toString('base64'),
      stderr: stripAnsi(Buffer.concat(err)).toString('base64'),
    }));
    if (stdinB64) child.stdin.write(Buffer.from(stdinB64, 'base64'));
    child.stdin.end();
  });
}

// A failure logs the last line of its stderr, because a bare "Command failed:
// claude" in the container's log says nothing about why.
function logOutcome(source, bin, args, result) {
  const label = `${bin} ${(args || []).join(' ')}`.replace(/\s+/g, ' ').slice(0, 140);
  if (result.code === 0) {
    console.log(`${green('OK')} ${dim(source)} ${label}`);
    return;
  }
  const stderr = Buffer.from(result.stderr || '', 'base64').toString().trim();
  // stdout as well: `claude -p` reports an API error there, and its stderr may
  // hold nothing but an unrelated warning.
  const stdout = Buffer.from(result.stdout || '', 'base64').toString().trim();
  const why = [stderr.split('\n').filter(Boolean).pop(), stdout && `stdout: ${stdout.slice(-200)}`].filter(Boolean).join(' | ') || `exit ${result.code}`;
  console.error(`${red('FAIL')} ${dim(source)} ${label} ${red('->')} ${why.slice(0, 300)}`);
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/inflight') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ inFlight: childrenRunning + claudeQueued, running: childrenRunning, claudeRunning, queued: claudeQueued, totalServed, cacheHits, dedupedCalls, cached: cache.size, refusedCalls }));
    return;
  }
  if (req.method !== 'POST' || req.url !== '/run') { res.writeHead(404); res.end(); return; }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', async () => {
    const { bin, args, stdin, cwd } = JSON.parse(body);
    if (!ALLOWED.has(bin)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `bin not allowed: ${bin}` }));
      return;
    }
    // The bomb. Checked before the cache so a refusal is loud every time, and
    // before any spawn so a write never actually happens.
    const reason = refuse(bin, args, cwd);
    // Only the in-depth judge runs in a folder of its own: the one its checkout is staged in.
    const dir = bin === 'claude' && args.includes('--tools') ? stagedDir(cwd) : null;
    if (reason) {
      refusedCalls++;
      console.error(`${red(`REFUSED (${reason})`)}: ${bin} ${(args || []).join(' ')}`);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `refused, this proxy is read-only: ${reason}` }));
      return;
    }
    const key = cacheKey(bin, dir ? [...args, `cwd=${dir}`] : args, stdin);
    let result;
    let source = 'ran';
    if (cache.has(key)) {
      cacheHits++;
      source = 'cached';
      result = cache.get(key);
      // Deliberately delay cache hits before replying (see HIT_DELAY_MS).
      await new Promise((r) => setTimeout(r, HIT_DELAY_MS));
    } else if (pending.has(key)) {
      dedupedCalls++;
      source = 'deduped';
      result = await pending.get(key);
    } else {
      // Gate only claude through the concurrency cap (gh runs immediately). The
      // promise is parked in `pending` immediately so concurrent identical calls
      // still dedupe onto it while it waits for a slot — they don't each take one.
      const gated = bin === 'claude';
      const p = (async () => {
        if (gated) await acquireClaudeSlot();
        // try/FINALLY, no catch: errors propagate untouched. The finally only
        // returns the slot, which must happen on the failure path too or the
        // concurrency cap leaks a permit.
        // eslint-disable-next-line no-restricted-syntax -- try/finally has no catch; nothing is swallowed
        try { return await runHost(bin, args, stdin, dir); }
        finally { if (gated) releaseClaudeSlot(); }
      })();
      pending.set(key, p);
      result = await p;
      pending.delete(key);
      // Not cached: answers that say nothing about GitHub's data, only that the
      // host could not reach it for a moment. Cache one and every later
      // identical call on both A/B sides fails for the proxy's lifetime.
      // - Code 127 is a spawn failure on the HOST — the binary was missing or
      //   not executable for a moment (Claude Code replaces its own binary when
      //   it self-updates).
      // - A TCP connect timeout (`dial tcp …: connect: operation timed out` or
      //   `dial tcp …: i/o timeout`): the request never reached GitHub, so
      //   there is no answer to share.
      if (result.code !== 127 && !isConnectTimeout(result)) cache.set(key, result);
    }
    logOutcome(source, bin, args, result);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`twin-servers cmd proxy listening on :${PORT} (proxying gh, claude to host, multiplexed + cached)`);
  console.log(`write guard armed: read-only gh allowlist. ${green('OK')} = command succeeded, ${red('FAIL')} = non-zero exit, ${red('REFUSED')} = blocked by the guard`);
});
