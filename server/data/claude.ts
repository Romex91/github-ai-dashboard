// The one place that starts `claude`. Every agent the dashboard runs — the
// haiku judge of a row, the opus judge of a checkout, the namer of a terminal —
// asks through askClaude(): callers bring a model, a prompt and what to do with
// the answer; the environment, the time budget and where the process runs are
// decided here.
import { runCmd, runIn, shq, ssh, logTime, CMD_TIMEOUT } from '../lib/helpers.ts';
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

/** What `claude -p --output-format json` prints: the answer, and what it cost. */
export interface Reply {
  session_id?: string;
  result?: string;
  structured_output?: unknown;
  /** The SESSION's cost so far: a resumed session counts every call before this one too. */
  total_cost_usd?: number;
  usage?: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number };
}

/** What each session kept for resuming (`--session-id`, `--resume`) has cost so far: a call costs its total minus this. */
const sessionCosts = new Map<string, number>();

/**
 * What every question the dashboard asks runs without: the user's CLAUDE.md,
 * skills, plugins, hooks and MCP servers (`--safe-mode`) — they cost about
 * 120k tokens a call and the answer needs none of them; a hook even turned a
 * row's verdict into an agent writing reports. At low effort. And with no
 * tools, unless the caller names the ones it reads with (the in-depth judge).
 */
const PLAIN = ['--safe-mode', '--effort', 'low'];

/**
 * The system prompt of a question with no tools: everything it needs is in the
 * prompt. Claude Code's own (an agent's rules for editing files and running
 * commands, plus the git status of the folder it runs in) was ~8,100 of the
 * ~10,100 characters a call sent besides its prompt, on every row the sweep
 * judges (2026-12-17, the request recorded at a local stand-in for the API).
 * The hooks' checks ask the same way (scripts/hooks/claude.ts).
 */
const ANSWER_ONLY = ['--system-prompt', 'You answer one question the GitHub AI Dashboard asks, from what the prompt gives you.'];

/** A failed run in claude's own words: they stand near the end of the JSON it prints, and the page showed 500 characters of counters around them. */
function inItsWords(err: Error): never {
  const words = /"result":("(?:[^"\\]|\\.)+")/.exec(err.message)?.[1];
  throw words ? Object.assign(new Error(`claude: ${JSON.parse(words) as string}`, { cause: err }), { said: JSON.parse(words) as string }) : err;
}

/**
 * Ask claude one question and hand back its reply. Every call asks for JSON,
 * which carries the call's cost, and logs one `claude $` line: the date, the
 * dollars, the tokens and the reason, so the log can rank the AI calls by cost.
 */
export async function askClaude({ model, prompt, reason = '', timeout = CLAUDE_TIMEOUT, checkout, flags = [] }: Question): Promise<Reply> {
  if (!flags.includes('--tools')) flags = [...ANSWER_ONLY, ...flags];
  const args = ['-p', '--model', model, '--output-format', 'json', ...PLAIN, ...(flags.includes('--tools') ? [] : ['--tools', '']), ...flags];
  const options = { stdin: prompt, timeout, reason };
  const raw = await (() => {
    if (!checkout) return runCmd('claude', args, { ...options, env: claudeEnv() });
    const { host, path } = parseCloneAddr(checkout);
    if (!host) return runIn(checkout, 'claude', args, { ...options, env: claudeEnv() });
    // A login shell: the remote user's PATH is where their claude is, and a bare ssh command line does not load it.
    return ssh(host, `exec "$SHELL" -lc ${shq(`cd ${shq(path)} && DISABLE_AUTOUPDATER=1 ${['claude', ...args].map(shq).join(' ')}`)}`, options);
  })().catch(inItsWords);
  const reply = JSON.parse(raw) as Reply & { is_error?: boolean };
  const used = reply.usage ?? {};
  const total = reply.total_cost_usd ?? 0;
  // Only a session the judge resumes counts on: any other call is its whole session.
  const kept = reply.session_id && (flags.includes('--session-id') || flags.includes('--resume')) ? reply.session_id : null;
  const cost = total - (kept ? sessionCosts.get(kept) ?? 0 : 0);
  if (kept) sessionCosts.set(kept, total);
  console.log(`${new Date().toISOString().slice(0, 10)} ${logTime()} claude $${cost.toFixed(4)} ${model}`
    + ` in=${used.input_tokens ?? 0} cache-write=${used.cache_creation_input_tokens ?? 0} cache-read=${used.cache_read_input_tokens ?? 0} out=${used.output_tokens ?? 0} ${reason}`);
  if (reply.is_error) throw new Error(`${reason}: ${model} answered with an error: ${String(reply.result ?? raw).slice(0, 500)}`);
  return reply;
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
  sessionCosts.delete(id);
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
 *
 * By default the next prompt is the first one with what went wrong added at its
 * end: the whole question again. With `shorten`, it is only the answer just
 * given and what went wrong, to be said again in fewer words: a judgement that
 * read a whole PR, or ran opus through a checkout with its tools, is not made
 * again from the start because one text was a few characters too long.
 */
export async function askWithin<T>(prompt: string, ask: (prompt: string) => Promise<T>, tooLong: (answer: T) => string[], what: string, { shorten = false }: { shorten?: boolean } = {}): Promise<T> {
  let answer = await ask(prompt);
  for (let attempt = 0; attempt < LENGTH_RETRIES; attempt++) {
    const broken = tooLong(answer);
    if (!broken.length) return answer;
    answer = await ask(shorten ? shorterPrompt(answer, broken) : `${prompt}

# Your previous answer broke the length limit

${broken.map((line) => `- ${line}`).join('\n')}

The limit is a hard rule: nothing is cut to fit, an answer over it is thrown away. Answer again, in the same shape, and keep every text within its limit.`);
  }
  const broken = tooLong(answer);
  if (broken.length) throw new Error(`${what}: still over the length limit after ${LENGTH_RETRIES} retries — ${broken.join('; ')}`);
  return answer;
}

/** The whole of a `shorten` retry: the answer as it was given, and which of its texts to say again in fewer words. */
export function shorterPrompt(answer: unknown, broken: string[]): string {
  return `You gave the answer below. These texts in it break their length limit:

${broken.map((line) => `- ${line}`).join('\n')}

The limit is a hard rule: nothing is cut to fit, an answer over it is thrown away.
Give the same answer again, in the same shape: every other field exactly as it is,
and each text named above said in fewer words, with the same meaning, within its
limit. Everything you need is here: read no file. Answer with the JSON only.

${JSON.stringify(answer, null, 2)}
`;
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
  const reply = await askClaude({
    model, prompt, reason, timeout,
    flags: ['--no-session-persistence', '--json-schema', JSON.stringify(schema)],
  });
  if (reply.structured_output === undefined) throw new Error(`${reason}: ${model} gave no usable answer: ${String(reply.result).slice(0, 500)}`);
  return reply.structured_output as T;
}
