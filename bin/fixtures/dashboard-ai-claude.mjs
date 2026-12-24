// Record at the CLI boundary, after the dashboard has assembled the real request.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { askOnce } from './dashboard-ai-cache.mjs';

const args = process.argv.slice(2);
const { DASHBOARD_AI_OPERATION: operation, DASHBOARD_AI_CAPTURE: capture,
  DASHBOARD_AI_CLAUDE: live, DASHBOARD_AI_AUTH_ENV: authEnv, DASHBOARD_AI_FAILURE: failure, DASHBOARD_AI_STRETCH: stretch, DASHBOARD_AI_FRESH: fresh } = process.env;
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
// Every question as it starts, also one that gets no answer because the scenario took the models away (`models-down`).
appendFileSync(join(dirname(capture), 'asked.jsonl'), JSON.stringify(input) + '\n');
if (existsSync(join(dirname(capture), 'models-down'))) {
  console.error('The scenario took the models away');
  process.exit(1);
}
const response = await askOnce({ live, args, input, env, root: dirname(capture), fresh: fresh === '1' });
// Models rarely break a length limit, so the scenario names a prompt whose first real answer is made too long here.
const stretched = Boolean(stretch) && response.status === 0 && input.includes(stretch) && !input.includes('# Your previous answer broke the length limit');
if (stretched) {
  const reply = JSON.parse(response.stdout);
  const answer = reply.structured_output;
  answer.statusText = Array(4).fill(answer.statusText).join(' ');
  response.stdout = JSON.stringify({ ...reply, result: JSON.stringify(answer) });
}
appendFileSync(capture, JSON.stringify({
  operation: Number(operation), check: process.env.GHD_STOP_HOOK ?? '', args, input, stdout: response.stdout, stderr: response.stderr, status: response.status, stretched, cached: response.cached,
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
