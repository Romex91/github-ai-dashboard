// VS Code: the one editor the dashboard opens a checkout in. A checkout on an
// ssh host opens through the Remote-SSH extension.
import { existsSync } from 'node:fs';
import { runCmd } from './helpers.ts';
import { parseCloneAddr } from '../../shared/types.ts';
import { machineName } from '../data/machine-name.ts';

/** VS Code is installed: its `code` command is on PATH, or (macOS) its app is in /Applications — a GUI-only install has no shim. */
export async function hasVsCode(): Promise<boolean> {
  if (process.platform === 'darwin' && existsSync('/Applications/Visual Studio Code.app')) return true;
  return runCmd(process.platform === 'win32' ? 'where' : 'which', ['code']).then(() => true, () => false);
}

/**
 * The environment VS Code is started with: this server's, minus what says "you
 * are inside tmux" or "you are an AI agent's shell". The server is often
 * restarted from an agent's terminal, which is a tmux session, and VS Code
 * hands its environment on to every terminal it opens: each would believe it
 * runs inside tmux, or inside an agent. The agent names are AGENT_ENV's, plus
 * Claude Code's family.
 */
const AGENT_VARS = ['AGENT', 'AI_AGENT', 'CLAUDECODE', 'CODEX', 'CODEX_CLI', 'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'CURSOR_AGENT',
  'GEMINI_CLI', 'CLINE_ACTIVE', 'OPENCODE', 'OPENCODE_CLIENT', 'AMP_CURRENT_THREAD_ID', 'AUGMENT_AGENT', 'KIRO_AGENT_PATH', 'TRAE_AI_SHELL_ID'];
export function vscodeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) =>
    !AGENT_VARS.includes(name) && !/^(CLAUDE_|TMUX|TERM_PROGRAM)/.test(name)));
}

/**
 * The variables a desktop app needs from the session it runs in: which screen
 * its windows go to, and which desktop it is — without XDG_CURRENT_DESKTOP and
 * the session's D-Bus, VS Code finds no keyring and asks to store its secrets
 * with "weaker encryption". The ssh agent is the desktop's too (Remote-SSH).
 */
const DESKTOP_VARS = ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_CURRENT_DESKTOP', 'XDG_SESSION_DESKTOP', 'XDG_SESSION_TYPE',
  'DESKTOP_SESSION', 'DBUS_SESSION_BUS_ADDRESS', 'SSH_AUTH_SOCK'];

/**
 * Where a window of this machine's desktop opens, when this server's own
 * environment does not say: on Linux a server started by pm2 (at boot, or over
 * ssh) has no DISPLAY nor WAYLAND_DISPLAY, and `code` then opens nothing. The
 * desktop session hands them to the user's systemd manager, so they are read
 * from there. Neither there either: no desktop to open a window on, and saying
 * so is the answer.
 */
export async function desktopEnv(env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  if (process.platform !== 'linux' || env.DISPLAY || env.WAYLAND_DISPLAY) return {};
  const session = Object.fromEntries((await runCmd('systemctl', ['--user', 'show-environment'], { reason: 'the desktop to open VS Code on' }))
    .split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)] as const)
    .filter(([name]) => DESKTOP_VARS.includes(name)));
  if (!session.DISPLAY && !session.WAYLAND_DISPLAY) {
    throw new Error(`No desktop to open VS Code on: neither this server nor the user's session (systemctl --user show-environment) has DISPLAY or WAYLAND_DISPLAY. Log in to ${machineName()}'s desktop first.`);
  }
  return session;
}

/**
 * macOS: puts VS Code in front. A `code` that finds VS Code running hands it the
 * folder and exits, and VS Code focuses that folder's window — but macOS lets no
 * app started in the background (this server) bring another app forward, so the
 * window stays behind whatever was in front. LaunchServices may: `open -a`.
 */
export async function bringVsCodeForward(): Promise<void> {
  if (process.platform !== 'darwin') return;
  await runCmd('open', ['-a', 'Visual Studio Code'], { reason: 'VS Code to the front' });
}

/** The `code` arguments that open the clone at `addr` — a path here, or a folder on an ssh host. */
export function vscodeArgs(addr: string): string[] {
  const { host, path } = parseCloneAddr(addr);
  return host ? ['--remote', `ssh-remote+${host}`, path] : [path];
}
