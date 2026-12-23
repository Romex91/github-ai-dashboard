// Record at the CLI boundary, after the dashboard has assembled the real request.
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { askOnce } from './dashboard-ai-cache.mjs';

const args = process.argv.slice(2);
const { DASHBOARD_AI_OPERATION: operation, DASHBOARD_AI_CAPTURE: capture,
  DASHBOARD_AI_CLAUDE: live, DASHBOARD_AI_AUTH_ENV: authEnv, DASHBOARD_AI_FAILURE: failure, DASHBOARD_AI_FRESH: fresh } = process.env;
const env = authEnv ? { ...JSON.parse(readFileSync(authEnv, 'utf8')), GHD_STOP_HOOK: '1', DISABLE_AUTOUPDATER: '1' } : undefined;
if (env) {
  delete env.CLAUDECODE;
  delete env.TMUX;
  delete env.TMUX_PANE;
}
if (args.length === 1 && args[0] === '--version') {
  if (live) {
    const version = spawnSync(live, args, { env, stdio: 'inherit', timeout: 10_000 });
    process.exit(version.status ?? 1);
  }
  process.stdout.write('Claude Code (test CLI boundary)\n');
  process.exit(0);
}
const input = readFileSync(0, 'utf8');
if (!operation || !capture) throw new Error('Model request is missing its trace operation');

if (!live) throw new Error('A real Claude CLI is required for helper requests');
const response = await askOnce({ live, args, input, env, root: dirname(capture), fresh: fresh === '1' });
appendFileSync(capture, JSON.stringify({
  operation: Number(operation), args, input, stdout: response.stdout, stderr: response.stderr, status: response.status, cached: response.cached,
}) + '\n');
if (response.status !== 0) {
  let reason = response.stderr || 'Claude exited without a reply';
  try { reason = JSON.parse(response.stdout).result ?? reason; } catch {}
  if (failure) writeFileSync(failure, reason);
  throw new Error(reason);
}
const { result, is_error } = JSON.parse(response.stdout);
if (is_error) {
  if (failure) writeFileSync(failure, result);
  throw new Error(result);
}
process.stdout.write(response.stdout);
process.stderr.write(response.stderr);
