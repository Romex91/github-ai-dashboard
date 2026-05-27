#!/usr/bin/env node
// In-container shim for `gh` and `claude`. Baked into the image at
// /usr/local/lib and invoked by tiny wrappers in /usr/local/bin. An ephemeral
// twin-servers container has no GitHub/Claude credentials, so instead of
// running these CLIs locally we forward each invocation (argv + stdin) to the
// host-cmd-proxy running on the host, which executes the real, already
// logged-in binary and returns stdout/stderr/exit code. Output is transparent,
// so the app's runCmd() can't tell the difference.
import http from 'node:http';

const HOST = process.env.TWIN_CMD_PROXY_HOST || 'host.docker.internal';
const PORT = process.env.TWIN_CMD_PROXY_PORT || 7799;
const [bin, ...args] = process.argv.slice(2);

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  const payload = JSON.stringify({ bin, args, stdin: Buffer.concat(chunks).toString('base64') });
  const req = http.request(
    { host: HOST, port: PORT, path: '/run', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
    (res) => {
      const out = [];
      res.on('data', (d) => out.push(d));
      res.on('end', () => {
        const body = JSON.parse(Buffer.concat(out).toString());
        if (body.error) { process.stderr.write(`cmd-proxy: ${body.error}\n`); process.exit(127); }
        if (body.stdout) process.stdout.write(Buffer.from(body.stdout, 'base64'));
        if (body.stderr) process.stderr.write(Buffer.from(body.stderr, 'base64'));
        process.exit(body.code ?? 0);
      });
    },
  );
  req.on('error', (e) => { process.stderr.write(`cmd-proxy-client: cannot reach host proxy at ${HOST}:${PORT} — ${e.message}\n`); process.exit(127); });
  req.write(payload);
  req.end();
});
