#!/usr/bin/env node
// In-container shim for `gh` and `claude`. Baked into the image at
// /usr/local/lib and invoked by tiny wrappers in /usr/local/bin. An ephemeral
// twin-servers container has no GitHub/Claude credentials, so instead of
// running these CLIs locally we forward each invocation (argv + stdin) to the
// host-cmd-proxy running on the host, which executes the real, already
// logged-in binary and returns stdout/stderr/exit code. Output is transparent,
// so the app's runCmd() can't tell the difference.
//
// Caching/multiplexing lives on the host proxy — it already serves repeat
// (bin, args, stdin) tuples from memory and collapses concurrent duplicates
// onto a single child, so a per-container disk cache would only duplicate
// that work and hide reuse from the host's /inflight counters.
import http from 'node:http';

const HOST = process.env.TWIN_CMD_PROXY_HOST || 'host.docker.internal';
const PORT = process.env.TWIN_CMD_PROXY_PORT || 7799;

const [bin, ...args] = process.argv.slice(2);

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  const stdinB64 = Buffer.concat(chunks).toString('base64');
  // The directory it runs in: the in-depth judge reads a checkout, and the host runs it in that checkout's staged copy.
  const payload = JSON.stringify({ bin, args, stdin: stdinB64, cwd: process.cwd() });
  const req = http.request(
    { host: HOST, port: PORT, path: '/run', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
    (res) => {
      const out = [];
      res.on('data', (d) => out.push(d));
      res.on('end', () => replay(JSON.parse(Buffer.concat(out).toString())));
    },
  );
  req.on('error', (e) => { process.stderr.write(`cmd-proxy-client: cannot reach host proxy at ${HOST}:${PORT} — ${e.message}\n`); process.exit(127); });
  req.write(payload);
  req.end();
});

function replay(body) {
  if (body.error) { process.stderr.write(`cmd-proxy: ${body.error}\n`); process.exit(127); }
  const code = body.code ?? 0;
  // Flush stdout/stderr BEFORE exiting. process.exit() does not wait for pipe
  // writes to drain, so a payload larger than the OS pipe buffer (64 KB on
  // Linux) would be silently truncated mid-write — corrupting large gh outputs
  // (big PR JSON, diffs, review threads) and breaking the app's JSON.parse.
  // Exit only once every write's drain callback has fired.
  const outBuf = body.stdout ? Buffer.from(body.stdout, 'base64') : null;
  const errBuf = body.stderr ? Buffer.from(body.stderr, 'base64') : null;
  let pending = (outBuf ? 1 : 0) + (errBuf ? 1 : 0);
  if (pending === 0) { process.exit(code); return; }
  const done = () => { if (--pending === 0) process.exit(code); };
  if (outBuf) process.stdout.write(outBuf, done);
  if (errBuf) process.stderr.write(errBuf, done);
}
