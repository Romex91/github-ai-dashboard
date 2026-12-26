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
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser';
import { readJson, writeJson, writeText } from '../lib/json-file.ts';

const KEY = 'terminal.integrated.tabs.title';
const VALUE = '${sequence}';


/** "No thanks" is remembered here, so the dialog asks once. */
const ANSWER = join(import.meta.dirname, '../../data/vscode-tab-title.json');

/** VS Code's user settings. */
const SETTINGS = join(process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support') : join(homedir(), '.config'), 'Code', 'User', 'settings.json');

/** VS Code is installed, and its settings lack the key. Settings that do not parse (empty, or in the middle of an edit) are left alone: nothing is offered, the terminals open, and `settingsMistake` tells the user. */
function missing(vscode: boolean): boolean {
  if (!vscode) return false;
  if (!existsSync(SETTINGS)) return true;
  const settings = read(SETTINGS);
  return settings !== null && !(KEY in settings);
}

/** The settings, comments and all. Null for a file that does not parse: writing into it could only make it worse. */
function read(file: string): object | null {
  const errors: ParseError[] = [];
  const data = parse(readFileSync(file, 'utf8'), errors, { allowTrailingComma: true });
  return errors.length ? null : (data as object | undefined) ?? {};
}

/** What is wrong with VS Code's settings file, in words for the user; null when it can be read, or need not be. */
export function settingsMistake(vscode: boolean): string | null {
  if (!vscode || !existsSync(SETTINGS) || readJson<{ declined?: boolean }>(ANSWER, {}).declined) return null;
  const text = readFileSync(SETTINGS, 'utf8');
  const errors: ParseError[] = [];
  parse(text, errors, { allowTrailingComma: true });
  return errors.length ? `VS Code's settings file has a mistake near line ${text.slice(0, errors[0]!.offset).split('\n').length}: ${SETTINGS}` : null;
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
  // Through its real path: a settings file is often a link into a dotfiles repository.
  writeText(existsSync(SETTINGS) ? realpathSync(SETTINGS) : SETTINGS, applyEdits(text, edits));
}

/** The user said no thanks. */
export function declineTabTitle(): void {
  writeJson(ANSWER, { declined: true });
}
