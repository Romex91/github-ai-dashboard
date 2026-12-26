#!/usr/bin/env node
// Profile the running dashboard the way a person meets it: a page load in a
// real (headless) Chrome, then what a click would have to wait for.
//
//   node bin/profile.mjs [url] [--seconds N] [--json file]
//
// url defaults to http://localhost:7777/. Nothing to install: it starts the
// Chrome that is already on the machine (CHROME=<path> to pick another) and
// talks to it over the DevTools protocol with Node's own WebSocket.
//
// It reports four things, the ones that hid the 37-second terminals:
//   1. every request of the page: how long it WAITED in the browser before it
//      was sent (a browser opens at most six connections to one host, and an
//      open stream or a slow request holds one), and how long the server took;
//   2. how many requests were open at once, and for how long all six were taken;
//   3. a probe: a tiny request sent every half second, timed — what a click on
//      a button would have waited at that moment;
//   4. the server's commands during the run (gh, git, ssh, tmux, claude), from
//      the `runCmd <` lines runCmd writes to the pm2 log: count, total, slowest.
//
// It only loads the page and watches. What the page does on its own (judging
// rows, scanning for clones, here and on connected ssh hosts) is what gets
// measured; the profiler sends no command of its own.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : fallback; };
const seconds = Number(flag('--seconds', '20'));
const jsonOut = flag('--json', null);
const url = args[0] ?? 'http://localhost:7777/';
const origin = new URL(url).origin;

const CHROMES = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
const chromePath = CHROMES.find((path) => path && existsSync(path));
if (!chromePath) throw new Error(`No Chrome found (looked in ${CHROMES.filter(Boolean).join(', ')}). Set CHROME=<path>.`);

// Where pm2 writes the server's stdout; the run reads only what is appended during it.
const LOG = join(homedir(), '.pm2/logs/github-ai-dashboard-out.log');
const logStart = existsSync(LOG) ? statSync(LOG).size : 0;

const profileDir = mkdtempSync(join(tmpdir(), 'ghd-profile-'));
const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`, '--no-first-run', '--window-size=1600,1000', 'about:blank'], { stdio: 'ignore' });
const portFile = join(profileDir, 'DevToolsActivePort');
for (let i = 0; !existsSync(portFile) || !readFileSync(portFile, 'utf8').includes('\n'); i++) {
  if (i > 100) throw new Error('Chrome did not open its DevTools port in 10 s.');
  await new Promise((resolve) => { setTimeout(resolve, 100); });
}
const port = readFileSync(portFile, 'utf8').split('\n')[0];
const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();

// The DevTools protocol: numbered calls, and events by name.
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let nextId = 0;
const pending = new Map();
const listeners = new Map();
ws.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id !== undefined) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(`${message.error.message}`)); else resolve(message.result);
  } else (listeners.get(message.method) ?? []).forEach((listener) => listener(message.params));
};
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
const on = (method, listener) => listeners.set(method, [...(listeners.get(method) ?? []), listener]);

// --- 1 and 2: every request, and how many were open at once ------------------
const requests = new Map();
let t0 = 0; // monotonic seconds of the navigation, the protocol's clock
const open = new Set();
const openOverTime = []; // [ms since navigation, open count]
const ms = (seconds) => Math.round((seconds - t0) * 1000);
const mark = (at) => openOverTime.push([ms(at), open.size]);
on('Network.requestWillBeSent', ({ requestId, request, timestamp }) => {
  if (!request.url.startsWith(origin)) return;
  requests.set(requestId, { url: request.url.slice(origin.length), method: request.method, issued: timestamp });
  open.add(requestId); mark(timestamp);
});
on('Network.responseReceived', ({ requestId, response, timestamp }) => {
  const entry = requests.get(requestId);
  if (!entry || !response.timing) return;
  const sent = response.timing.requestTime + response.timing.sendStart / 1000;
  Object.assign(entry, { status: response.status, waited: Math.max(0, Math.round((sent - entry.issued) * 1000)), headers: Math.round((timestamp - sent) * 1000) });
});
const settle = ({ requestId, timestamp }, failed) => {
  const entry = requests.get(requestId);
  if (!entry) return;
  entry.total = Math.round((timestamp - entry.issued) * 1000);
  if (failed) entry.failed = true;
  open.delete(requestId); mark(timestamp);
};
on('Network.loadingFinished', (params) => settle(params, false));
on('Network.loadingFailed', (params) => settle(params, true));

await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Runtime.enable');
const navigated = new Promise((resolve) => on('Page.loadEventFired', resolve));
await send('Page.enable');
const started = Date.now();
on('Network.requestWillBeSent', ({ timestamp }) => { if (!t0) t0 = timestamp; });
const { errorText } = await send('Page.navigate', { url });
if (errorText) { chrome.kill(); throw new Error(`${url} did not open: ${errorText}`); }
await navigated;
const loadMs = Date.now() - started;

// --- 3: the probe -------------------------------------------------------------
// A small static file, fetched fresh: it costs the server nothing, so its time
// is the time a request waits for a free connection.
const probes = [];
const probeScript = `(async () => { const t = performance.now(); await fetch('/public/error-banner.ts?probe=' + Math.random(), { cache: 'no-store' }); return Math.round(performance.now() - t); })()`;
const until = Date.now() + seconds * 1000;
while (Date.now() < until) {
  const at = Date.now() - started;
  const probe = send('Runtime.evaluate', { expression: probeScript, awaitPromise: true, returnByValue: true }).then(({ result }) => probes.push([at, result.value]));
  await Promise.race([probe, new Promise((resolve) => { setTimeout(resolve, 500); })]);
  await new Promise((resolve) => { setTimeout(resolve, 500); });
}
// A probe still waiting when the run ends is the worst kind: give it a moment, then count it as the run's length.
await new Promise((resolve) => { setTimeout(resolve, 1000); });

ws.close();
chrome.kill();
await new Promise((resolve) => { chrome.on('exit', resolve); });
rmSync(profileDir, { recursive: true, force: true });

// --- 4: the server's commands ----------------------------------------------------
const commands = [];
if (existsSync(LOG)) {
  const size = statSync(LOG).size;
  const length = Math.max(0, size - logStart);
  const buffer = Buffer.alloc(length);
  const fd = openSync(LOG, 'r');
  readSync(fd, buffer, 0, length, logStart);
  for (const line of buffer.toString('utf8').split('\n')) {
    const match = line.match(/runCmd < (\d+)ms (ok|failed) (.*)/);
    if (match) commands.push({ ms: Number(match[1]), ok: match[2] === 'ok', cmd: match[3] });
  }
}
// What a command is, for grouping: the program, and the host for ssh.
const kindOf = (cmd) => { const [bin, host] = cmd.split(' '); return bin === 'ssh' ? `ssh ${host}` : bin; };

// --- the report -----------------------------------------------------------------
const all = [...requests.values()];
const pct = (values, p) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0; };
const short = (text, width) => (text.length > width ? `${text.slice(0, width - 1)}…` : text);
const row = (cells, widths) => cells.map((cell, i) => (i ? String(cell).padStart(widths[i]) : String(cell).padEnd(widths[i]))).join('  ');

let full = 0;
for (let i = 1; i < openOverTime.length; i++) if (openOverTime[i - 1][1] >= 6) full += openOverTime[i][0] - openOverTime[i - 1][0];
const groups = new Map();
for (const command of commands) {
  const group = groups.get(kindOf(command.cmd)) ?? { count: 0, total: 0, max: 0, failed: 0 };
  Object.assign(group, { count: group.count + 1, total: group.total + command.ms, max: Math.max(group.max, command.ms), failed: group.failed + (command.ok ? 0 : 1) });
  groups.set(kindOf(command.cmd), group);
}
const probeTimes = probes.map(([, value]) => value);

console.log(`\nProfile of ${url}: page load ${loadMs} ms, then ${seconds} s watched\n`);
console.log('Requests that waited for a connection or for the server (over 300 ms), slowest first:');
const slow = all.filter((entry) => (entry.waited ?? 0) > 300 || (entry.total ?? Infinity) > 300).sort((a, b) => (b.total ?? 1e9) - (a.total ?? 1e9)).slice(0, 15);
console.log(row(['  request', 'waited', 'server', 'total'], [70, 8, 8, 8]));
for (const entry of slow) {
  console.log(row([`  ${short(`${entry.method} ${entry.url}`, 68)}`, `${entry.waited ?? '?'}ms`, `${entry.headers ?? '?'}ms`, entry.total === undefined ? 'open' : `${entry.total}ms`], [70, 8, 8, 8]));
}
if (!slow.length) console.log('  none');
console.log(`\nConnections: ${all.length} requests, at most ${Math.max(0, ...openOverTime.map(([, n]) => n))} open at once; all six taken for ${full} ms.`);
console.log(`  A browser opens 6 at a time to one host. While all six are taken, every click waits.`);
console.log(`\nProbe (what a click waited, every ~1 s): median ${pct(probeTimes, 0.5)} ms, p90 ${pct(probeTimes, 0.9)} ms, worst ${Math.max(0, ...probeTimes)} ms`);
console.log(`  ${probes.map(([at, value]) => `${(at / 1000).toFixed(0)}s:${value}`).join(' ')}`);
console.log(`\nServer commands during the run (${commands.length}), by kind:`);
console.log(row(['  kind', 'count', 'total', 'max', 'failed'], [24, 6, 9, 8, 7]));
for (const [kind, group] of [...groups].sort((a, b) => b[1].total - a[1].total)) {
  console.log(row([`  ${kind}`, group.count, `${group.total}ms`, `${group.max}ms`, group.failed], [24, 6, 9, 8, 7]));
}
if (!existsSync(LOG)) console.log(`  (no pm2 log at ${LOG}: start the server with restart.sh to see its commands)`);
console.log('\nSlowest commands:');
for (const command of [...commands].sort((a, b) => b.ms - a.ms).slice(0, 8)) console.log(`  ${String(command.ms).padStart(6)}ms  ${short(command.cmd, 110)}`);
console.log('');

if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ url, loadMs, seconds, requests: all, openOverTime, probes, commands }, null, 2));
