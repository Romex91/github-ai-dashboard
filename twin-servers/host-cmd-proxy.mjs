#!/usr/bin/env node
// Host-side proxy for the twin-servers containers. Started as a host process by
// the Procfile (a bare line, so Overmind runs it on the host rather than in a
// container). It listens on a local port that both containers reach via
// host.docker.internal, executes the real `gh`/`claude` with the host user's
// credentials, and returns the result. This is why neither container needs to
// authenticate. Both sides hit the same proxy, so the A/B comparison stays
// apples-to-apples.
import http from 'node:http';
import { spawn } from 'node:child_process';

const PORT = process.env.TWIN_CMD_PROXY_PORT || 7799;
const ALLOWED = new Set(['gh', 'claude']);

const server = http.createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/run') { res.writeHead(404); res.end(); return; }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const { bin, args, stdin } = JSON.parse(body);
    if (!ALLOWED.has(bin)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `bin not allowed: ${bin}` }));
      return;
    }
    // Run the real binary with the host's own env so credentials/HOME resolve
    // correctly. Drop CLAUDECODE so a nested `claude` behaves like a normal CLI
    // call (the proxy itself may have been launched from within Claude Code).
    const env = { ...process.env };
    delete env.CLAUDECODE;
    const child = spawn(bin, args || [], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    let replied = false;
    const reply = (obj) => { if (replied) return; replied = true; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => reply({ code: 127, stdout: '', stderr: Buffer.from(`${bin}: ${e.message}`).toString('base64') }));
    child.on('close', (code) => reply({ code: code ?? 1, stdout: Buffer.concat(out).toString('base64'), stderr: Buffer.concat(err).toString('base64') }));
    if (stdin) child.stdin.write(Buffer.from(stdin, 'base64'));
    child.stdin.end();
  });
});

server.listen(PORT, '0.0.0.0', () => console.log(`twin-servers cmd proxy listening on :${PORT} (proxying gh, claude to host)`));
