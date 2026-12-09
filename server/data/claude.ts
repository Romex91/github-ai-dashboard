// The one place that starts `claude`. Every agent the dashboard runs — the
// haiku judge of a row, the opus judge of a checkout, the namer of a terminal —
// asks through askClaude(): callers bring a model, a prompt and what to do with
// the answer; the environment, the time budget and where the process runs are
// decided here.
import { runCmd, runIn, shq, ssh, CMD_TIMEOUT } from '../lib/helpers.ts';
import { parseCloneAddr, type ModelName } from '../../shared/types.ts';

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
  model: ModelName;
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

/**
 * Delete a judge's saved session `id` on the machine of `checkout`: claude
 * keeps each under ~/.claude/projects/<folder>/, where `claude --resume` in
 * that checkout would list it among the user's own.
 */
export function forgetSession(checkout: string, id: string): Promise<string> {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error(`not a session id: ${id}`);
  const script = `rm -rf "$HOME"/.claude/projects/*/${id}.jsonl "$HOME"/.claude/projects/*/${id}`;
  const { host } = parseCloneAddr(checkout);
  const reason = `forget judge session ${id}`;
  return host ? ssh(host, script, { reason }) : runCmd('sh', ['-c', script], { reason });
}

export async function claudeVersion(): Promise<string> {
  return (await runCmd('claude', ['--version'])).trim();
}

/** How often an answer that broke a length limit is asked for again before the judgement fails. */
const LENGTH_RETRIES = 2;

/**
 * Ask, and ask again while the answer breaks a length limit: nothing an AI
 * writes is cut to fit. `ask` sends a prompt and reads the answer; `tooLong`
 * lists each text over its limit, as "statusText: 243 characters, at most 200".
 * The next prompt is the first one with what went wrong added at its end.
 */
export async function askWithin<T>(prompt: string, ask: (prompt: string) => Promise<T>, tooLong: (answer: T) => string[], what: string): Promise<T> {
  let answer = await ask(prompt);
  for (let attempt = 0; attempt < LENGTH_RETRIES; attempt++) {
    const broken = tooLong(answer);
    if (!broken.length) return answer;
    answer = await ask(`${prompt}

# Your previous answer broke the length limit

${broken.map((line) => `- ${line}`).join('\n')}

The limit is a hard rule: nothing is cut to fit, an answer over it is thrown away. Answer again, in the same shape, and keep every text within its limit.`);
  }
  const broken = tooLong(answer);
  if (broken.length) throw new Error(`${what}: still over the length limit after ${LENGTH_RETRIES} retries — ${broken.join('; ')}`);
  return answer;
}

/** "statusText: 243 characters, at most 200" for each of `texts` longer than `limit`. */
export function overLimit(texts: [string, string | undefined][], limit: number): string[] {
  return texts.filter(([, text]) => (text ?? '').length > limit).map(([name, text]) => `${name}: ${text!.length} characters, at most ${limit}`);
}

/**
 * Ask claude for an answer in the shape of `schema`, with no tools: everything
 * it needs is in the prompt. The CLI checks the shape and rejects any other
 * reply; a reply with no answer at all is an error here.
 */
export async function askJson<T>({ model, prompt, schema, reason, timeout }: { model: ModelName; prompt: string; schema: object; reason: string; timeout?: number }): Promise<T> {
  const raw = await askClaude({
    model, prompt, reason, timeout,
    flags: ['--tools', '', '--no-session-persistence', '--output-format', 'json', '--json-schema', JSON.stringify(schema)],
  });
  const reply = JSON.parse(raw);
  if (reply.is_error || reply.structured_output === undefined) throw new Error(`${reason}: ${model} gave no usable answer: ${String(reply.result ?? raw).slice(0, 500)}`);
  return reply.structured_output as T;
}
