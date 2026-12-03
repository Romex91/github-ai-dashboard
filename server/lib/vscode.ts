// VS Code: the one editor the dashboard opens a checkout in. A checkout on an
// ssh host opens through the Remote-SSH extension.
import { existsSync } from 'node:fs';
import { runCmd } from './helpers.ts';
import { parseCloneAddr } from '../../shared/types.ts';

/** VS Code is installed: its `code` command is on PATH, or (macOS) its app is in /Applications — a GUI-only install has no shim. */
export async function hasVsCode(): Promise<boolean> {
  if (process.platform === 'darwin' && existsSync('/Applications/Visual Studio Code.app')) return true;
  return runCmd(process.platform === 'win32' ? 'where' : 'which', ['code']).then(() => true, () => false);
}

/**
 * The environment VS Code is started with: this server's, minus what says "you
 * are inside tmux" or "you are an AI agent's shell". The server is often
 * restarted from an agent's terminal, which is a tmux session, and VS Code
 * hands its environment on to every terminal it opens: there the tmux picker
 * (tmux-picker.sh) sees $TMUX or $CLAUDECODE and leaves the terminal a plain
 * shell. The agent names are the picker's own list, plus Claude Code's family.
 */
const AGENT_VARS = ['AGENT', 'AI_AGENT', 'CLAUDECODE', 'CODEX', 'CODEX_CLI', 'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'CURSOR_AGENT',
  'GEMINI_CLI', 'CLINE_ACTIVE', 'OPENCODE', 'OPENCODE_CLIENT', 'AMP_CURRENT_THREAD_ID', 'AUGMENT_AGENT', 'KIRO_AGENT_PATH', 'TRAE_AI_SHELL_ID'];
export function vscodeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) =>
    !AGENT_VARS.includes(name) && !/^(CLAUDE_|TMUX|TERM_PROGRAM)/.test(name)));
}

/** The `code` arguments that open the clone at `addr` — a path here, or a folder on an ssh host. */
export function vscodeArgs(addr: string): string[] {
  const { host, path } = parseCloneAddr(addr);
  return host ? ['--remote', `ssh-remote+${host}`, path] : [path];
}
