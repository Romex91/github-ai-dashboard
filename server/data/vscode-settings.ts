// VS Code's tab titles, for terminals that are tmux sessions.
//
// A VS Code tab shows the title a program sets only when it believes the
// terminal runs an AI agent CLI; otherwise it shows the process name. In a tmux
// terminal that is "tmux", whatever Claude Code is doing in it. One setting
// fixes it: `terminal.integrated.tabs.title: ${sequence}`, the title tmux
// passes on (tmux.ts sets set-titles on every session).
//
// That is the user's VS Code settings file, so the terminals page ASKS once:
// this module says whether to ask, and does what the answer says. Only when VS
// Code is installed, and only where the user has not set the key themselves —
// their own value is never replaced.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser';
import { readJson, writeJson } from '../lib/json-file.ts';

const KEY = 'terminal.integrated.tabs.title';
const VALUE = '${sequence}';


/** "No thanks" is remembered here, so the dialog asks once. */
const ANSWER = new URL('../../data/vscode-tab-title.json', import.meta.url).pathname;

/** VS Code's user settings. */
const SETTINGS = join(process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support') : join(homedir(), '.config'), 'Code', 'User', 'settings.json');

/** VS Code is installed, and its settings lack the key. */
function missing(vscode: boolean): boolean {
  return vscode && (!existsSync(SETTINGS) || !(KEY in (read(SETTINGS) as object)));
}

/** The settings, comments and all. A file that does not parse throws: writing into it could only make it worse. */
function read(file: string): unknown {
  const errors: ParseError[] = [];
  const data = parse(readFileSync(file, 'utf8'), errors, { allowTrailingComma: true });
  if (errors.length) throw new Error(`${file} does not parse (error ${errors[0]!.error} at offset ${errors[0]!.offset}); not touching it.`);
  return data ?? {};
}

/** Whether the dialog offers to set the tab title; false once answered either way. */
export function tabTitleOffer(vscode: boolean): boolean {
  return !readJson<{ declined?: boolean }>(ANSWER, {}).declined && missing(vscode);
}

/** The user said yes: add the key, and only the key, to VS Code's settings. */
export function setTabTitle(vscode: boolean): void {
  if (!missing(vscode)) return;
  const text = existsSync(SETTINGS) ? readFileSync(SETTINGS, 'utf8') : '{}';
  // First in the object: appended last, the formatter reflows the value before it.
  const edits = modify(text, [KEY], VALUE, { getInsertionIndex: () => 0, formattingOptions: { insertSpaces: true, tabSize: 4 } });
  // In place, not renamed over: a settings file is often a link into a dotfiles repository.
  mkdirSync(dirname(SETTINGS), { recursive: true });
  writeFileSync(SETTINGS, applyEdits(text, edits));
}

/** The user said no thanks. */
export function declineTabTitle(): void {
  writeJson(ANSWER, { declined: true });
}
