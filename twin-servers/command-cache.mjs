// Runs the host's real `gh` / `claude` and keeps what they answered, by what they were asked. Two users:
// the twin servers' proxy (host-cmd-proxy.mjs, in memory) and the prompt snapshot tests (bin/fixtures/dashboard-ai-claude.mjs, on disk).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

export function callKey(bin, args, stdinB64) {
  return createHash('sha256')
    .update(bin).update('\0')
    .update(JSON.stringify(args || [])).update('\0')
    .update(stdinB64 || '')
    .digest('hex');
}

/**
 * `answer(key, run)`: the kept result of `key`, or what `run` gives, kept in `store` (get, set) when `keep` says so.
 * A call that asks for a key still running gets that run's result. `source` says which: cached, deduped or ran.
 */
export function commandCache(store, keep) {
  const pending = new Map();
  return async function answer(key, run) {
    const kept = store.get(key);
    if (kept) return { result: kept, source: 'cached' };
    if (pending.has(key)) return { result: await pending.get(key), source: 'deduped' };
    // Pending from the first moment, so identical calls join it even while `run` waits for a free slot.
    const running = run();
    pending.set(key, running);
    const result = await running;
    pending.delete(key);
    if (keep(result)) store.set(key, result);
    return { result, source: 'ran' };
  };
}

/** Run the real binary: `{ code, stdout, stderr }`, both texts in base64. Code 127 when it could not start. */
export function runHost(bin, args, stdinB64, { cwd, timeout, env: base = process.env } = {}) {
  return new Promise((resolve) => {
    // Run the real binary with the host's own env so credentials/HOME resolve
    // correctly. Drop CLAUDECODE so a nested `claude` behaves like a normal CLI
    // call (the caller itself may have been launched from within Claude Code).
    // Neutralize colour forcing: if the host has CLICOLOR_FORCE/GH_FORCE_TTY set
    // (Overmind runs us under a tmux PTY), `gh api` emits ANSI codes that break
    // the app's JSON.parse. NO_COLOR + dropping the forcing vars keeps output plain.
    // DISABLE_AUTOUPDATER: a `claude` that self-updates replaces the binary
    // under every sibling still starting, and they die with `spawn claude
    // EACCES`. Sixteen may be starting at once here.
    const env = { ...base, NO_COLOR: '1', DISABLE_AUTOUPDATER: '1' };
    delete env.CLAUDECODE;
    delete env.CLICOLOR_FORCE;
    delete env.GH_FORCE_TTY;
    delete env.FORCE_COLOR;
    const child = spawn(bin, args || [], { env, cwd, timeout, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    // Safety net: strip any SGR colour codes that slip through, so callers
    // always get parseable text regardless of how the host was launched.
    const plain = (chunks) => Buffer.from(Buffer.concat(chunks).toString('utf8').replace(/\x1b\[[0-9;]*m/g, '')).toString('base64');
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    // Only the first of the two counts: a promise settles once.
    child.on('error', (e) => resolve({ code: 127, stdout: '', stderr: Buffer.from(`${bin}: ${e.message}`).toString('base64') }));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout: plain(out), stderr: plain(err) }));
    if (stdinB64) child.stdin.write(Buffer.from(stdinB64, 'base64'));
    child.stdin.end();
  });
}
