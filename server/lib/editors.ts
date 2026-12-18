// The app a checkout opens in: whichever editor the user has, not one we
// picked for them. Each machine finds the ones installed on it, and the
// user's choice is kept on that machine (data/editor.json, never synced: one
// machine has Cursor, another Zed). A command of their own, any app at any
// path, stands in for the list.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { runCmd, shq } from './helpers.ts';
import { readJson, writeJson } from './json-file.ts';
import { parseCloneAddr } from '../../shared/types.ts';
import { machineName } from '../data/machine-name.ts';

/**
 * How an editor's command line names a folder on an ssh host, if it can:
 * - `vscode`: VS Code and its forks, through their Remote-SSH extension: `code --remote ssh-remote+host /path`
 * - `zed`: `zed ssh://host/path`, the clone address as it is
 */
type Remote = 'vscode' | 'zed';

interface Known {
  id: string;
  name: string;
  /** Its command, as found on PATH. */
  cli: string[];
  /** macOS: the app's file name, in /Applications or ~/Applications. */
  app?: string;
  /** macOS: its command inside the app, for an app installed without the shim on PATH. */
  appCli?: string;
  /** Other places its installer puts the command, off PATH. */
  paths?: string[];
  /** Before the folder. */
  args?: string[];
  remote?: Remote;
}

const HOME = homedir();

/**
 * In the order a machine with several picks its first: the editors first,
 * T3 Code (an app around agents) after them. T3 Code's own launcher table
 * is where Cursor's `--classic` comes from: without it a recent Cursor opens
 * its Agents window instead of the folder.
 */
const KNOWN: Known[] = [
  { id: 'vscode', name: 'VS Code', cli: ['code'], app: 'Visual Studio Code.app', appCli: 'Contents/Resources/app/bin/code', remote: 'vscode' },
  { id: 'cursor', name: 'Cursor', cli: ['cursor'], app: 'Cursor.app', appCli: 'Contents/Resources/app/bin/cursor', args: ['--classic'], remote: 'vscode' },
  { id: 'windsurf', name: 'Windsurf', cli: ['windsurf'], app: 'Windsurf.app', appCli: 'Contents/Resources/app/bin/windsurf', remote: 'vscode' },
  { id: 'vscodium', name: 'VSCodium', cli: ['codium'], app: 'VSCodium.app', appCli: 'Contents/Resources/app/bin/codium', remote: 'vscode' },
  { id: 'zed', name: 'Zed', cli: ['zed', 'zeditor'], app: 'Zed.app', appCli: 'Contents/MacOS/cli', remote: 'zed' },
  { id: 'sublime', name: 'Sublime Text', cli: ['subl'], app: 'Sublime Text.app', appCli: 'Contents/SharedSupport/bin/subl' },
  { id: 'idea', name: 'IntelliJ IDEA', cli: ['idea'], app: 'IntelliJ IDEA.app' },
  { id: 'webstorm', name: 'WebStorm', cli: ['webstorm'], app: 'WebStorm.app' },
  { id: 'pycharm', name: 'PyCharm', cli: ['pycharm'], app: 'PyCharm.app' },
  { id: 'goland', name: 'GoLand', cli: ['goland'], app: 'GoLand.app' },
  { id: 'rubymine', name: 'RubyMine', cli: ['rubymine'], app: 'RubyMine.app' },
  // `t3 app <path>` asks the running T3 Code desktop app to open the folder as a project.
  { id: 't3code', name: 'T3 Code', cli: ['t3'], paths: [join(HOME, '.local', 'bin', 't3'), join(HOME, '.t3', 'bin', 't3')], args: ['app'] },
];

/** An editor found on this machine. */
export interface Editor {
  id: string;
  name: string;
  /** What runs: a command, or (macOS, an app with no command) `open -a <app>`. */
  command: string[];
  /** Where it was found, as the chooser shows it. */
  where: string;
  remote: Remote | null;
  /** macOS: the app to bring to the front after a command handed it the folder. */
  app: string | null;
}

/** The user's pick for this machine: one of the found, or a command of their own. */
export type EditorChoice = { id: string } | { id: 'custom'; command: string };

/** What the row button opens: a found editor, or the user's command. */
export type ChosenEditor = { kind: 'found'; editor: Editor } | { kind: 'custom'; command: string };

const CHOICE = new URL('../../data/editor.json', import.meta.url).pathname;

async function onPath(name: string): Promise<string | null> {
  return runCmd(process.platform === 'win32' ? 'where' : 'which', [name]).then((out) => out.trim().split('\n')[0] || null, () => null);
}

function macApp(file: string): string | null {
  if (process.platform !== 'darwin') return null;
  for (const dir of ['/Applications', join(HOME, 'Applications')]) {
    if (existsSync(dir) && readdirSync(dir).includes(file)) return join(dir, file);
  }
  return null;
}

/** Every known editor installed here, found on PATH, in its installer's place, or (macOS) as an app. */
export async function findEditors(): Promise<Editor[]> {
  const found: Editor[] = [];
  for (const known of KNOWN) {
    const app = known.app ? macApp(known.app) : null;
    let cli: string | null = null;
    for (const name of known.cli) cli ??= await onPath(name);
    cli ??= known.paths?.find((path) => existsSync(path)) ?? null;
    if (!cli && app && known.appCli && existsSync(join(app, known.appCli))) cli = join(app, known.appCli);
    const base = { id: known.id, name: known.name, remote: known.remote ?? null, app };
    if (cli) found.push({ ...base, command: [cli, ...known.args ?? []], where: cli });
    else if (app) found.push({ ...base, command: ['open', '-a', app], where: app, remote: null });
  }
  return found;
}

export function savedChoice(): EditorChoice | null {
  return readJson<EditorChoice | null>(CHOICE, null);
}

export function saveChoice(choice: EditorChoice): void {
  writeJson(CHOICE, choice);
}

/** The saved pick, while it is still installed; else the first editor found; else none. */
export function chosenEditor(found: Editor[], saved: EditorChoice | null = savedChoice()): ChosenEditor | null {
  if (saved && 'command' in saved && saved.command.trim()) return { kind: 'custom', command: saved.command };
  const editor = found.find((one) => one.id === saved?.id) ?? found[0];
  return editor ? { kind: 'found', editor } : null;
}

/** The button's word. */
export function editorLabel(chosen: ChosenEditor | null): string | null {
  if (!chosen) return null;
  if (chosen.kind === 'found') return chosen.editor.name;
  return customName(chosen.command);
}

/** A command's app, by the name of what it runs: `/Applications/Nova.app/…/nova {path}` is "Nova". */
function customName(command: string): string {
  const first = command.trim().match(/^(?:"([^"]+)"|'([^']+)'|(\S+))/);
  const bin = first?.[1] ?? first?.[2] ?? first?.[3] ?? command;
  const app = bin.match(/([^/]+)\.app(?:\/|$)/)?.[1];
  if (app) return app;
  if (bin === 'open') return command.match(/-a\s+(?:"([^"]+)"|'([^']+)'|(\S+))/)?.slice(1).find(Boolean)?.replace(/\.app$/, '').split('/').pop() ?? 'open';
  return bin.split('/').pop()!;
}

/**
 * The command line that opens the clone at `addr`, a path here or a folder on
 * an ssh host. A custom command runs in `sh`: {path} is the folder, {host}
 * the ssh host (empty here), each one quoted word.
 */
export function openCommand(chosen: ChosenEditor, addr: string): { bin: string; args: string[] } {
  const { host, path } = parseCloneAddr(addr);
  if (chosen.kind === 'custom') {
    if (host && !chosen.command.includes('{host}')) {
      throw new Error(`Your open command has no {host}, so it cannot open a checkout on ${host}: ${chosen.command}`);
    }
    const line = chosen.command.replaceAll('{path}', shq(path)).replaceAll('{host}', shq(host ?? ''));
    return { bin: 'sh', args: ['-c', chosen.command.includes('{path}') ? line : `${line} ${shq(path)}`] };
  }
  const { editor } = chosen;
  const [bin, ...args] = editor.command as [string, ...string[]];
  if (!host) return { bin, args: [...args, path] };
  if (editor.remote === 'vscode') return { bin, args: [...args, '--remote', `ssh-remote+${host}`, path] };
  if (editor.remote === 'zed') return { bin, args: [...args, addr] };
  throw new Error(`${editor.name} cannot open a folder on another machine (${host}). Pick an editor that can, or an open command with {host} in it.`);
}

/**
 * The environment an editor is started with: this server's, minus what says
 * "you are inside tmux", "you are an AI agent's shell" or "you are in an ssh
 * session". The server is often restarted from an agent's terminal, which is
 * a tmux session, and an editor hands its environment on to every terminal
 * it opens: each would believe it runs inside tmux, or inside an agent. The
 * agent names are AGENT_ENV's, plus Claude Code's family. `t3 app` refuses
 * to run in an ssh session, and a server restarted over ssh carries one.
 */
const AGENT_VARS = ['AGENT', 'AI_AGENT', 'CLAUDECODE', 'CODEX', 'CODEX_CLI', 'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'CURSOR_AGENT',
  'GEMINI_CLI', 'CLINE_ACTIVE', 'OPENCODE', 'OPENCODE_CLIENT', 'AMP_CURRENT_THREAD_ID', 'AUGMENT_AGENT', 'KIRO_AGENT_PATH', 'TRAE_AI_SHELL_ID'];
export function editorEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) =>
    !AGENT_VARS.includes(name) && !/^(CLAUDE_|TMUX|TERM_PROGRAM|SSH_CONNECTION$|SSH_CLIENT$|SSH_TTY$)/.test(name)));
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
 * ssh) has no DISPLAY nor WAYLAND_DISPLAY, and an editor then opens nothing.
 * The desktop session hands them to the user's systemd manager, so they are
 * read from there. Neither there either: no desktop to open a window on, and
 * saying so is the answer.
 */
export async function desktopEnv(env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  if (process.platform !== 'linux' || env.DISPLAY || env.WAYLAND_DISPLAY) return {};
  const session = Object.fromEntries((await runCmd('systemctl', ['--user', 'show-environment'], { reason: 'the desktop to open the editor on' }))
    .split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)] as const)
    .filter(([name]) => DESKTOP_VARS.includes(name)));
  if (!session.DISPLAY && !session.WAYLAND_DISPLAY) {
    throw new Error(`No desktop to open an editor on: neither this server nor the user's session (systemctl --user show-environment) has DISPLAY or WAYLAND_DISPLAY. Log in to ${machineName()}'s desktop first.`);
  }
  return session;
}

/**
 * macOS: puts the editor in front. A command that finds its app running hands
 * it the folder and exits, and the app focuses that folder's window — but
 * macOS lets no app started in the background (this server) bring another
 * app forward, so the window stays behind whatever was in front.
 * LaunchServices may: `open -a`.
 */
export async function bringForward(chosen: ChosenEditor): Promise<void> {
  if (process.platform !== 'darwin' || chosen.kind !== 'found' || !chosen.editor.app) return;
  await runCmd('open', ['-a', chosen.editor.app], { reason: `${chosen.editor.name} to the front` });
}
