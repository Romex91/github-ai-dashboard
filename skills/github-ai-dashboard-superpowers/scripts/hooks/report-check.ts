// A completed verdict consumes this session's review, including a refusal.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askJson } from './claude.ts';
import { judgePrompt } from './checks.ts';
import { readCheck, refusal } from './rules.ts';

const [dir, title] = process.argv.slice(2) as [string, string];
const env = process.env;
const session = env.CLAUDE_CODE_SESSION_ID || env.CODEX_THREAD_ID || env.TERM_SESSION_ID ||
  (env.TMUX ? `${env.TMUX}:${env.TMUX_PANE}` : 'standalone');
const done = join(dir, `.reviewed-${createHash('sha256').update(session).digest('hex')}`);
const lock = done + '.lock';
const history = process.argv[4] === 'stdin' ? readFileSync(0, 'utf8') : '[]';
if (existsSync(done)) process.exit(0);

// Recover after a killed hook. The model call times out after 200 seconds.
if (Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > 300_000) {
  rmSync(lock, { force: true });
}
// eslint-disable-next-line no-restricted-syntax -- Only EEXIST is expected when another review owns the lock.
try {
  writeFileSync(lock, '', { flag: 'wx' });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  process.stderr.write('Review already running for this report. Wait for it to finish.\n');
  process.exit(1);
}

await review().finally(() => rmSync(lock, { force: true }));

/** The ports the user can open from their own machine: the dashboard's two, and those asked for with scripts/ports. */
function openPorts(): string {
  const conf = join(env.HOME ?? '', '.local/state/github-ai-dashboard/dashboard.json');
  const artifacts: number[] = existsSync(conf) ? [JSON.parse(readFileSync(conf, 'utf8')).artifactsPort] : [];
  const asked = execFileSync('sh', [join(import.meta.dirname, '../ports'), 'list'], { encoding: 'utf8' }).matchAll(/^(\d+)\t/gm);
  return [...artifacts.flatMap((port) => [port - 1, port]), ...[...asked].map(([, port]) => port)].join(', ') || 'none';
}

async function review(): Promise<void> {
  if (existsSync(done)) return;
  const rule = readCheck('decision');
  const report = `### ${title}\n${readFileSync(join(dir, 'report.md'), 'utf8')}`;
  const data = history === '[]' ? report : `Previous versions and discussion:\n${history}\nCurrent decision:\n${report}`;
  const { found } = await askJson(judgePrompt('decision', rule.says, `Forwarded ports: ${openPorts()}\n\n${data}`), 'Review one dashboard decision.', 'report decision', { retryTimeout: false });
  if (!Array.isArray(found) || !found.every(item => typeof item === 'string')) throw new Error('Expected a list of report findings');
  const issues = found.map(item => item.trim()).filter(Boolean);
  writeFileSync(done, '');
  if (issues.length) {
    process.stdout.write(refusal(rule, { found: issues.join('\n') }) + '\n');
    process.exitCode = 1;
  }
}
