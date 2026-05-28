#!/usr/bin/env node
// Host-side proxy for the twin-servers containers. Started as a host process by
// the Procfile (a bare line, so Overmind runs it on the host rather than in a
// container). It listens on a local port that both containers reach via
// host.docker.internal, executes the real `gh`/`claude` with the host user's
// credentials, and returns the result. This is why neither container needs to
// authenticate. Both sides hit the same proxy, so the A/B comparison stays
// apples-to-apples.
//
// The proxy also multiplexes + caches. Both A/B containers issue largely
// identical gh/claude calls, often at the same moment. We:
//   - cache completed results in memory keyed by (bin, args, stdin), so the
//     second container's call (and any later identical one) is served without
//     re-executing on the host; and
//   - dedupe in-flight calls — if a second identical request arrives while the
//     first is still running, it attaches to the same child instead of
//     spawning a duplicate. The cache and the multiplexer compose: the first
//     N simultaneous identical calls share one execution, then later calls
//     hit the cache.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

const PORT = process.env.TWIN_CMD_PROXY_PORT || 7799;
const ALLOWED = new Set(['gh', 'claude']);

// Counter of currently-executing host child processes. Tests poll
// GET /inflight (added below) to know when both A/B containers' app
// servers have drained all their gh/claude work, so a screenshot
// can be taken with no pending CLI in either side. With multiplexing,
// N simultaneous identical calls still count as 1 child — which is the
// right signal (the host is doing one piece of CLI work).
let inFlight = 0;
let totalServed = 0;
let dedupedCalls = 0;
let cacheHits = 0;

const cache = new Map();   // key -> { code, stdout, stderr }
const pending = new Map(); // key -> Promise<{ code, stdout, stderr }>

function cacheKey(bin, args, stdinB64) {
  return createHash('sha256')
    .update(bin).update('\0')
    .update(JSON.stringify(args || [])).update('\0')
    .update(stdinB64 || '')
    .digest('hex');
}

function runHost(bin, args, stdinB64) {
  return new Promise((resolve) => {
    // Run the real binary with the host's own env so credentials/HOME resolve
    // correctly. Drop CLAUDECODE so a nested `claude` behaves like a normal CLI
    // call (the proxy itself may have been launched from within Claude Code).
    // Neutralize colour forcing: if the host has CLICOLOR_FORCE/GH_FORCE_TTY set
    // (Overmind runs us under a tmux PTY), `gh api` emits ANSI codes that break
    // the app's JSON.parse. NO_COLOR + dropping the forcing vars keeps output plain.
    const env = { ...process.env, NO_COLOR: '1' };
    delete env.CLAUDECODE;
    delete env.CLICOLOR_FORCE;
    delete env.GH_FORCE_TTY;
    delete env.FORCE_COLOR;
    const child = spawn(bin, args || [], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    inFlight++;
    const out = [], err = [];
    let settled = false;
    // Safety net: strip any SGR colour codes that slip through, so callers
    // always get parseable text regardless of how the host was launched.
    const stripAnsi = (buf) => Buffer.from(buf.toString('utf8').replace(/\x1b\[[0-9;]*m/g, ''));
    const settle = (obj) => {
      if (settled) return;
      settled = true;
      inFlight--;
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

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/inflight') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ inFlight, totalServed, cacheHits, dedupedCalls, cached: cache.size }));
    return;
  }
  if (req.method !== 'POST' || req.url !== '/run') { res.writeHead(404); res.end(); return; }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', async () => {
    const { bin, args, stdin } = JSON.parse(body);
    if (!ALLOWED.has(bin)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `bin not allowed: ${bin}` }));
      return;
    }
    const key = cacheKey(bin, args, stdin);
    let result;
    if (cache.has(key)) {
      cacheHits++;
      result = cache.get(key);
    } else if (pending.has(key)) {
      dedupedCalls++;
      result = await pending.get(key);
    } else {
      const p = runHost(bin, args, stdin);
      pending.set(key, p);
      result = await p;
      pending.delete(key);
      cache.set(key, result);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  });
});

server.listen(PORT, '0.0.0.0', () => console.log(`twin-servers cmd proxy listening on :${PORT} (proxying gh, claude to host, multiplexed + cached)`));
