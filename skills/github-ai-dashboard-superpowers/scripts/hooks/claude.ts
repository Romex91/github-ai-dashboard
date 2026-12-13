// claude.ts — the one way a hook asks Opus: one prompt in, one JSON object out.
import { execFileSync } from 'node:child_process';

/** A call that hangs (now and then one does) is tried once more: two of 25 s fit a hook's 60 s. */
export function askJson(prompt: string, system: string): Record<string, unknown> {
  const ask = (): string => execFileSync('claude', ['-p', '--model', 'opus', '--no-session-persistence', '--tools', '', '--system-prompt', `${system} You answer with one JSON object and nothing else.`], {
    input: prompt,
    encoding: 'utf8',
    // Where the claude installer puts it: a PATH Claude Code hands its hooks may lack it.
    // GHD_STOP_HOOK: the claude run here reads the same settings, and must not judge itself.
    env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH ?? ''}`, GHD_STOP_HOOK: '1', DISABLE_AUTOUPDATER: '1' },
    timeout: 25_000,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let raw: string;
  try {
    raw = ask();
  } catch (error) {
    if ((error as { code?: string }).code !== 'ETIMEDOUT') throw error;
    raw = ask();
  }
  return JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
}
