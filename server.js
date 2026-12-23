// Entry-point shim. The server itself is server.ts, which Node runs natively.
//
// It exists so `node server.js` keeps working from the Procfile, the Dockerfile
// and pm2 — and, importantly, so the SAME Procfile line drives both A/B
// containers while the control side still ships a JavaScript server.
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';

const root = new URL('.', import.meta.url);

if (process.features.typescript) {
  // Install the runtime packages if any is missing. HERE and not in update.sh:
  // someone updating from a version that had no packages is still running THAT
  // version's update.sh, which pulls and starts the server with no install step.
  // --omit=dev because a devDependency points at a folder only a developer has.
  const { dependencies } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  if (Object.keys(dependencies).some((name) => !existsSync(new URL(`node_modules/${name}`, root)))) {
    console.log('Installing packages (first start after an update)...');
    execFileSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit' });
  }

  await import('./server/server.ts');
} else {
  // A Node that cannot run server.ts. The page says so: an old version's
  // update.sh reports success whatever happens here.
  const port = process.env.PORT || 7777;
  const message = `GitHub AI Dashboard needs Node 22.18 or later. This is Node ${process.versions.node}.\n\n`
    + `Install a newer Node (https://nodejs.org), then run:\n\n    cd "${import.meta.dirname ?? root.pathname}" && PORT=${port} ./enable.sh\n`;
  console.error(message);
  createServer((req, res) => {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(message);
  }).listen(port);
}
