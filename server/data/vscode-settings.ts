// VS Code's tab titles, for terminals that are tmux sessions.
//
// A VS Code tab shows the title a program sets only when it believes the
// terminal runs an AI agent CLI; otherwise it shows the process name. In a tmux
// terminal that is "tmux", whatever Claude Code is doing in it. One setting
// fixes it: `terminal.integrated.tabs.title: ${sequence}`, the title tmux
// passes on (tmux.ts sets set-titles on every session).
//
// That is the user's editor's settings file, so the terminals dialog ASKS once:
// this module says whether to ask, and does what the answer says. Only for the
// VS Code family this machine has, and only where the user has not set the key
// themselves — their own value is never replaced.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser';
import { readJson, writeJson } from '../lib/json-file.ts';
import type { DetectedIde } from '../lib/ide-detect.ts';

const KEY = 'terminal.integrated.tabs.title';
const VALUE = '${sequence}';

/** Each VS Code-family editor's folder under the per-user application data. */
const FOLDERS: Record<string, string> = { code: 'Code', cursor: 'Cursor', windsurf: 'Windsurf' };

/** "No thanks" is remembered here, so the dialog asks once. */
const ANSWER = new URL('../../data/vscode-tab-title.json', import.meta.url).pathname;

function settingsFile(folder: string): string {
  const base = process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support') : join(homedir(), '.config');
  return join(base, folder, 'User', 'settings.json');
}

/** The editors to ask about, with their settings files: installed, and without the key. */
function missing(ides: DetectedIde[]): { name: string; file: string }[] {
  return ides
    .filter((ide) => FOLDERS[ide.id])
    .map((ide) => ({ name: ide.name, file: settingsFile(FOLDERS[ide.id]!) }))
    .filter(({ file }) => !existsSync(file) || !(KEY in (read(file) as object)));
}

/** The settings, comments and all. A file that does not parse throws: writing into it could only make it worse. */
function read(file: string): unknown {
  const errors: ParseError[] = [];
  const data = parse(readFileSync(file, 'utf8'), errors, { allowTrailingComma: true });
  if (errors.length) throw new Error(`${file} does not parse (error ${errors[0]!.error} at offset ${errors[0]!.offset}); not touching it.`);
  return data ?? {};
}

/** The editors the dialog offers to set the tab title for; empty once answered either way. */
export function tabTitleOffer(ides: DetectedIde[]): string[] {
  if (readJson<{ declined?: boolean }>(ANSWER, {}).declined) return [];
  return missing(ides).map(({ name }) => name);
}

/** The user said yes: add the key, and only the key, to every file that lacks it. */
export function setTabTitle(ides: DetectedIde[]): void {
  for (const { file } of missing(ides)) {
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '{}';
    // First in the object: appended last, the formatter reflows the value before it.
    const edits = modify(text, [KEY], VALUE, { getInsertionIndex: () => 0, formattingOptions: { insertSpaces: true, tabSize: 4 } });
    // In place, not renamed over: a settings file is often a link into a dotfiles repository.
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, applyEdits(text, edits));
  }
}

/** The user said no thanks. */
export function declineTabTitle(): void {
  writeJson(ANSWER, { declined: true });
}
