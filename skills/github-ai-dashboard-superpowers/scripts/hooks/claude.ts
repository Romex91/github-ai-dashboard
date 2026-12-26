// claude.ts — the one way a hook asks a model: one prompt in, one JSON object out.
// Async, so the stop hook's checks all ask at once.
import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every call a hook makes, one JSON line each: when, where, which check, the model and what it cost, as claude
 * reports it. On each machine, next to the dashboard's other state; nothing else records them (2026-12-16).
 */
/** Every hook check, stop and report alike, on one model (the user, 2026-12-16: keep it simple). */
const MODEL = 'sonnet';

const CALLS = join(process.env.HOME ?? '', '.local/state/github-ai-dashboard/ai-calls.jsonl');

/** What claude -p --output-format json answers. */
interface Answer { result: string; structured_output?: Record<string, unknown>; is_error?: boolean; total_cost_usd: number; usage: Record<string, number> }

/** One run of claude -p: its answer, with what it cost. With a `schema`, the CLI holds the answer to it; without one, the system prompt asks for JSON. */
function run(prompt: string, system: string, what: string, schema?: object): Promise<string> {
  const shape = schema ? ['--system-prompt', system, '--json-schema', JSON.stringify(schema)] : ['--system-prompt', `${system} You answer with one JSON object and nothing else.`];
  return new Promise((resolve, reject) => {
    // --setting-sources '': no CLAUDE.md, memory or skills of this machine. They added ~31,000 tokens to every check
    // the judge never reads: $0.26 a check on opus, $0.04 without (2026-12-16).
    const child = execFile('claude', ['-p', '--model', MODEL, '--no-session-persistence', '--tools', '', '--setting-sources', '', '--output-format', 'json', ...shape], {
      encoding: 'utf8',
      // Where the claude installer puts it: a PATH Claude Code hands its hooks may lack it.
      // GHD_STOP_HOOK: the claude run here reads the same settings, and must not judge itself. Its value names the check, for the prompt snapshot.
      env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH ?? ''}`, GHD_STOP_HOOK: what, DISABLE_AUTOUPDATER: '1' },
      timeout: 200_000,
    }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    // claude gone before it read all of a long prompt: its exit, above, says why. Unheard, this error ends the hook.
    child.stdin!.on('error', () => {});
    child.stdin!.end(prompt);
  });
}

/** A call that hangs (now and then one does) is tried once more. A slow call is not cut off: 200 s, twice, fits the stop hook's 900 s (skill-install.ts). */
export async function askJson(prompt: string, system: string, what: string, { retryTimeout = true, schema }: { retryTimeout?: boolean; schema?: object } = {}): Promise<Record<string, unknown>> {
  const out = await run(prompt, system, what, schema).catch((error: { killed?: boolean }) => {
    if (!retryTimeout || !error.killed) throw error;
    return run(prompt, system, what, schema);
  });
  const answer = JSON.parse(out) as Answer;
  const u = answer.usage;
  mkdirSync(join(CALLS, '..'), { recursive: true });
  appendFileSync(CALLS, `${JSON.stringify({ at: new Date().toISOString(), cwd: process.cwd(), what, model: MODEL, cost: answer.total_cost_usd, in: u.input_tokens, cacheWrite: u.cache_creation_input_tokens, cacheRead: u.cache_read_input_tokens, out: u.output_tokens })}\n`);
  if (answer.is_error) throw new Error(`claude -p failed for ${what}: ${answer.result}`);
  if (schema) {
    if (!answer.structured_output) throw new Error(`claude -p gave no answer in the schema for ${what}: ${answer.result}`);
    return answer.structured_output;
  }
  const raw = answer.result;
  return JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
}
