import { readdirSync, existsSync } from 'node:fs';
import { runCmd } from './helpers.ts';

import type { Ide } from '../../shared/types.ts';
import { parseCloneAddr } from '../../shared/types.ts';

/** An installed IDE: what the row buttons list, plus how — if at all — it opens a folder over ssh. */
export interface DetectedIde extends Ide {
  id: string;
  remoteStyle: RemoteStyle | null;
}

/**
 * How an IDE's command line names a folder on another machine.
 * - `vscode`: VS Code and its forks, through the Remote-SSH extension — `code --remote ssh-remote+host /path`
 * - `zed`: `zed ssh://host/path`
 * The JetBrains IDEs, Sublime and Fleet have no such command, so a remote clone gets no button for them.
 */
type RemoteStyle = 'vscode' | 'zed';

const IDE_CANDIDATES: { id: string; name: string; cmd: string; mac: string; remoteStyle?: RemoteStyle }[] = [
  { id: 'cursor',   name: 'Cursor',   cmd: 'cursor',   mac: 'Cursor.app', remoteStyle: 'vscode' },
  { id: 'code',     name: 'VS Code',  cmd: 'code',     mac: 'Visual Studio Code.app', remoteStyle: 'vscode' },
  { id: 'windsurf', name: 'Windsurf', cmd: 'windsurf', mac: 'Windsurf.app', remoteStyle: 'vscode' },
  { id: 'zed',      name: 'Zed',      cmd: 'zed',      mac: 'Zed.app', remoteStyle: 'zed' },
  { id: 'idea',     name: 'IntelliJ', cmd: 'idea',     mac: 'IntelliJ IDEA.app' },
  { id: 'webstorm', name: 'WebStorm', cmd: 'webstorm', mac: 'WebStorm.app' },
  { id: 'rubymine', name: 'RubyMine', cmd: 'rubymine', mac: 'RubyMine.app' },
  { id: 'goland',   name: 'GoLand',   cmd: 'goland',   mac: 'GoLand.app' },
  { id: 'pycharm',  name: 'PyCharm',  cmd: 'pycharm',  mac: 'PyCharm.app' },
  { id: 'subl',     name: 'Sublime',  cmd: 'subl',     mac: 'Sublime Text.app' },
  { id: 'fleet',    name: 'Fleet',    cmd: 'fleet',    mac: 'Fleet.app' },
];

// An IDE counts as installed if EITHER its CLI is on PATH or its .app is in
// /Applications — a GUI-only install has no `cursor`/`code` shim.
export async function detectIDEs(): Promise<DetectedIde[]> {
  const macApps = new Set();
  if (process.platform === 'darwin' && existsSync('/Applications')) {
    for (const entry of readdirSync('/Applications')) macApps.add(entry);
  }

  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  const found: DetectedIde[] = [];
  for (const ide of IDE_CANDIDATES) {
    const hasCli = await runCmd(whichCmd, [ide.cmd]).then(() => true, () => false);
    const hasApp = ide.mac && macApps.has(ide.mac);
    if (hasCli || hasApp) {
      found.push({ id: ide.id, name: ide.name, cmd: ide.cmd, remote: !!ide.remoteStyle, remoteStyle: ide.remoteStyle ?? null });
    }
  }
  return found;
}

/**
 * The environment an IDE is started with: this server's, minus what says "you
 * are inside tmux" or "you are an AI agent's shell". The server is often
 * restarted from an agent's terminal, which is a tmux session, and the IDE
 * hands its environment on to every terminal it opens: there the tmux picker
 * (tmux-picker.sh) sees $TMUX or $CLAUDECODE and leaves the terminal a plain
 * shell. The agent names are the picker's own list, plus Claude Code's family.
 */
const AGENT_VARS = ['AGENT', 'AI_AGENT', 'CLAUDECODE', 'CODEX', 'CODEX_CLI', 'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'CURSOR_AGENT',
  'GEMINI_CLI', 'CLINE_ACTIVE', 'OPENCODE', 'OPENCODE_CLIENT', 'AMP_CURRENT_THREAD_ID', 'AUGMENT_AGENT', 'KIRO_AGENT_PATH', 'TRAE_AI_SHELL_ID'];
export function ideEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) =>
    !AGENT_VARS.includes(name) && !/^(CLAUDE_|TMUX|TERM_PROGRAM)/.test(name)));
}

/** The arguments that make `ide` open the clone at `addr` — a path here, or a folder on an ssh host. */
export function ideArgs(ide: DetectedIde, addr: string): string[] {
  const { host, path } = parseCloneAddr(addr);
  if (!host) return [path];
  if (ide.remoteStyle === 'vscode') return ['--remote', `ssh-remote+${host}`, path];
  if (ide.remoteStyle === 'zed') return [addr];
  throw new Error(`${ide.name} cannot open a folder over ssh.`);
}
