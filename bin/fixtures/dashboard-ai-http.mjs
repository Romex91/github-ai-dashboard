import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const project = new URL('../../', import.meta.url);

async function ports() {
  for (let i = 0; i < 12; i++) {
    const dashboard = createServer();
    dashboard.listen(0, '127.0.0.1');
    await once(dashboard, 'listening');
    const port = dashboard.address().port;
    const artifacts = createServer();
    try {
      artifacts.listen(port + 1, '127.0.0.1');
      await once(artifacts, 'listening');
      return port;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    } finally {
      if (artifacts.listening) artifacts.close();
      dashboard.close();
    }
  }
  throw new Error('Could not reserve adjacent local dashboard ports');
}

export async function startDashboard(root, machine, operation) {
  const serverPath = join(root, 'dashboard');
  mkdirSync(serverPath);
  for (const name of ['server', 'shared', 'skills', 'public', 'package.json']) {
    cpSync(new URL(name, project), join(serverPath, name), { recursive: true });
  }
  symlinkSync(fileURLToPath(new URL('node_modules', project)), join(serverPath, 'node_modules'), 'dir');
  mkdirSync(join(serverPath, 'data'));
  // The A/B servers start every in-depth check afresh, for their cache. Here it goes on with its session, as on a user's machine.
  const judge = join(serverPath, 'server/data/deep-judge.ts');
  const source = readFileSync(judge, 'utf8');
  const fresh = "const SESSIONS = process.env.TWIN_SERVERS !== 'true';";
  assert.ok(source.includes(fresh), 'deep-judge.ts no longer turns sessions off with this line');
  writeFileSync(judge, source.replace(fresh, 'const SESSIONS = true;'));
  // Keep both listeners on loopback. Shorten the fallback poll on hosts without
  // recursive file watching. The real discovery, watchers and routes still run.
  const preload = join(serverPath, 'test-listeners.mjs');
  writeFileSync(preload, `const net = (await import('node:net')).default;
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, ...rest) {
  return (typeof port === 'number' || /^\\d+$/.test(port)) ? listen.call(this, Number(port), '127.0.0.1', ...rest)
    : listen.call(this, port, ...rest);
};
const interval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...args) => interval(fn, ms === 60000 ? 250 : ms, ...args);
`);
  const port = await ports();
  const origin = `http://127.0.0.1:${port}`;
  const log = join(root, 'dashboard.log');
  let child;
  let logs = '';
  const logChunk = chunk => { logs += chunk; writeFileSync(log, logs); };
  async function start() {
    const from = logs.length;
    child = spawn(process.execPath, ['--import', preload, 'server/server.ts'], {
      cwd: serverPath, env: {
        ...process.env, GHD_MACHINE_NAME: machine, PORT: String(port), TWIN_SERVERS: 'true',
        DASHBOARD_AI_OPERATION: String(operation),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', logChunk);
    child.stderr.on('data', logChunk);
    await until(() => {
      if (child.exitCode !== null) throw new Error(`Dashboard exited:\n${logs}`);
      return logs.includes('GitHub AI Dashboard server running', from);
    }, 'dashboard listener');
  }
  async function close() {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
  try {
    await start();
    return { origin, log, close, restart: async () => { await close(); await start(); } };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function until(check, what, timeout = 12_000) {
  const end = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await sleep(30);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${typeof what === 'function' ? what() : what}`);
}

export async function frames(url, consume, timeout = 12_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timed out reading ${new URL(url).pathname}`)), timeout);
  try {
    const response = await fetch(url, { headers: { Connection: 'close' }, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${new URL(url).pathname}: ${await response.text()}`);
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const bytes of response.body) {
      buffer += decoder.decode(bytes, { stream: true });
      const messages = buffer.split('\n\n');
      buffer = messages.pop();
      for (const message of messages) {
        const event = /^event: (.+)$/m.exec(message)?.[1];
        const data = [...message.matchAll(/^data: ?(.*)$/gm)].map(match => match[1]).join('\n');
        const result = consume(event, data);
        if (result !== undefined) return result;
      }
    }
    throw new Error(`Stream ended before the expected event from ${new URL(url).pathname}`);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

