// Entry-point shim. The server itself is server.ts, which Node runs natively.
//
// It exists so `node server.js` keeps working from the Procfile, the Dockerfile
// and pm2 — and, importantly, so the SAME Procfile line drives both A/B
// containers while the control side still ships a JavaScript server.
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

// Install the runtime packages if any is missing. HERE and not in update.sh:
// someone updating from a version that had no packages is still running THAT
// version's update.sh, which pulls and starts the server with no install step.
// --omit=dev because a devDependency points at a folder only a developer has.
const root = new URL('.', import.meta.url);
const { dependencies } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
if (Object.keys(dependencies).some((name) => !existsSync(new URL(`node_modules/${name}`, root)))) {
  console.log('Installing packages (first start after an update)...');
  execFileSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit' });
}

await import('./server/server.ts');
