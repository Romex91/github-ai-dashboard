// The one place that starts `claude`. Every agent the dashboard runs — the
// haiku judge of a row, the opus judge of a checkout, the namer of a terminal —
// asks through askClaude(): callers bring a model, a prompt and what to do with
// the answer; the environment, the time budget and where the process runs are
// decided here.
import { runCmd, runIn, shq, ssh, CMD_TIMEOUT } from '../lib/helpers.ts';
import { parseCloneAddr } from '../../shared/types.ts';

// Under twin-servers a claude call can sit in the host proxy's queue before it
// even starts, so it needs a longer wall budget than local.
const CLAUDE_TIMEOUT = process.env.TWIN_SERVERS === 'true' ? 180_000 : CMD_TIMEOUT;

/**
 * CLAUDECODE would make the child think it is running inside Claude Code. And
 * a child that decides to self-update REPLACES THE BINARY under every sibling
 * still starting: with eight in flight, the losers die with `spawn claude
 * EACCES` — observed three times in one sweep, and the host proxy then cached
 * those failures for good. Updating is the user's business, not a sweep's.
 */
function claudeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, DISABLE_AUTOUPDATER: '1' };
  delete env.CLAUDECODE;
  return env;
}

export interface Question {
  model: 'haiku' | 'opus';
  prompt: string;
  /** For the syscall log. */
  reason?: string;
  timeout?: number;
  /** A clone address: the agent runs INSIDE that checkout, on whichever machine holds it. */
  checkout?: string;
  /** CLI flags after the model: tools, output format, a schema. */
  flags?: string[];
}

/** Ask claude one question and hand back what it printed. */
export function askClaude({ model, prompt, reason, timeout = CLAUDE_TIMEOUT, checkout, flags = [] }: Question): Promise<string> {
  const args = ['-p', '--model', model, ...flags];
  const options = { stdin: prompt, timeout, reason };
  if (!checkout) return runCmd('claude', args, { ...options, env: claudeEnv() });
  const { host, path } = parseCloneAddr(checkout);
  if (!host) return runIn(checkout, 'claude', args, { ...options, env: claudeEnv() });
  // A login shell: the remote user's PATH is where their claude is, and a bare ssh command line does not load it.
  return ssh(host, `exec "$SHELL" -lc ${shq(`cd ${shq(path)} && DISABLE_AUTOUPDATER=1 ${['claude', ...args].map(shq).join(' ')}`)}`, options);
}

export async function claudeVersion(): Promise<string> {
  return (await runCmd('claude', ['--version'])).trim();
}
