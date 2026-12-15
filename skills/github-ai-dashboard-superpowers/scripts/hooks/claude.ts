// claude.ts — the one way a hook asks a model: one prompt in, one JSON object out.
// Async, so the stop hook's checks all ask at once.
import { execFile } from 'node:child_process';

/** One run of claude -p: its stdout. */
function run(model: string, prompt: string, system: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('claude', ['-p', '--model', model, '--no-session-persistence', '--tools', '', '--system-prompt', `${system} You answer with one JSON object and nothing else.`], {
      encoding: 'utf8',
      // Where the claude installer puts it: a PATH Claude Code hands its hooks may lack it.
      // GHD_STOP_HOOK: the claude run here reads the same settings, and must not judge itself.
      env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH ?? ''}`, GHD_STOP_HOOK: '1', DISABLE_AUTOUPDATER: '1' },
      timeout: 200_000,
    }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    child.stdin!.end(prompt);
  });
}

/** A call that hangs (now and then one does) is tried once more. A slow call is not cut off: 200 s, twice, fits the stop hook's 900 s (skill-install.ts). */
export async function askJson(model: 'haiku' | 'opus', prompt: string, system: string): Promise<Record<string, unknown>> {
  const raw = await run(model, prompt, system).catch((error: { killed?: boolean }) => {
    if (!error.killed) throw error;
    return run(model, prompt, system);
  });
  return JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
}
