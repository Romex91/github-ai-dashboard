// Record at the CLI boundary, after the dashboard has assembled the real request.
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const input = readFileSync(0, 'utf8');
const { DASHBOARD_AI_STEP: step, DASHBOARD_AI_CAPTURE: capture, DASHBOARD_AI_CASSETTE: cassette,
  DASHBOARD_AI_CLAUDE: live, DASHBOARD_AI_AUTH_HOME: authHome } = process.env;
const system = args[args.indexOf('--system-prompt') + 1];
const kind = args.includes('--json-schema') ? 'Write a feedback rule'
  : system.startsWith('Identify verbatim') ? 'Extract questions'
  : system.startsWith('Review one dashboard') ? 'Validate decision'
  : input.includes('<unlogged-actions>') ? 'Check cooperation log'
  : input.includes('<artifacts>') ? 'Check artifact references'
  : input.includes('<pending-decisions>') ? 'Check stalling'
  : input.includes('<last-message>') ? 'Check unsolicited questions' : null;
if (!kind || !step || !capture) throw new Error('Unexpected dashboard model invocation');

let reply;
if (live) {
  const env = { ...process.env, HOME: authHome };
  delete env.CLAUDECODE;
  const result = spawnSync(live, args, { input, env, encoding: 'utf8', timeout: 190_000 });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || String(result.error));
  const { result: text, structured_output, usage, total_cost_usd, is_error } = JSON.parse(result.stdout);
  reply = { result: text, structured_output, usage, total_cost_usd, is_error };
} else {
  reply = JSON.parse(readFileSync(cassette, 'utf8'))[step]?.[kind];
  if (!reply) throw new Error(`No recorded helper response for ${step} / ${kind}`);
}
appendFileSync(capture, JSON.stringify({ step, kind, args, input, reply }) + '\n');
process.stdout.write(JSON.stringify(reply));
