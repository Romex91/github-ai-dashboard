// Development only: a prompt saved in its dialog also becomes its BUILT-IN
// text, written into prompts.ts itself (or the file BUILT_IN_FILES names) — so experimenting with a prompt on the
// page is editing the default the next release ships.
//
// Off unless this checkout's data/dev.json says `{"promptsAsDefaults": true}`.
// data/ is not in git and not synced to the settings gist, so the switch stays
// on the machine and in the checkout it was set in. Never under TWIN_SERVERS:
// an A/B container must not rewrite the code it is measuring.
//
// The change lands in the working tree like any other edit. Built-in prompt
// text needs the user's review before it is committed (CLAUDE.md).
import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { readJson } from '../lib/json-file.ts';
import type { PromptId } from '../../shared/types.ts';
import { CHECKS, checkFile, type CheckName } from '../../skills/github-ai-dashboard-superpowers/scripts/hooks/checks.ts';

const FLAG = join(import.meta.dirname, '../../data/dev.json');
const SOURCE = join(import.meta.dirname, './prompts.ts');

/**
 * The prompts whose built-in text is a file of its own, not a literal in
 * prompts.ts: the hooks' rules, which the hooks read from the skill on every
 * machine and the user reads as markdown.
 */
export const RULES_FILES: Partial<Record<PromptId, string>> = {
  askHook: 'rules/ask.md',
  ...Object.fromEntries(Object.entries(CHECKS).map(([name, check]) => [check.id, checkFile(name as CheckName)])),
};
const BUILT_IN_FILES = Object.fromEntries(Object.entries(RULES_FILES).map(([id, file]) => [id, join(import.meta.dirname, `../../skills/github-ai-dashboard-superpowers/${file}`)])) as Partial<Record<PromptId, string>>;

/** The built-in text a file holds. */
export const builtInFile = (id: PromptId): string => readFileSync(BUILT_IN_FILES[id]!, 'utf8').trimEnd();

/** Whether a save becomes the built-in text. Read on every save: the switch needs no restart. */
export function promptsAsDefaults(): boolean {
  if (process.env.TWIN_SERVERS === 'true' || !existsSync(FLAG)) return false;
  return readJson<{ promptsAsDefaults?: boolean }>(FLAG, {}).promptsAsDefaults === true;
}

/** A prompt as the browser may send it, line ends as the source keeps them. */
export function normalized(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** `text` inside a template literal: a backslash, a backtick and `${` are the only characters that mean something there. */
function literal(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
}

/**
 * Write `text` into prompts.ts as `id`'s `builtIn`. Checked before anything is
 * written: the literal reads back as exactly `text`, and the file still parses.
 * Throws, and leaves the file as it was, when either fails.
 */
export function writeBuiltIn(id: PromptId, text: string): void {
  if (id in BUILT_IN_FILES) {
    writeFileSync(BUILT_IN_FILES[id]!, `${text.trimEnd()}\n`);
    return;
  }
  const source = readFileSync(SOURCE, 'utf8');
  const head = `\n  ${id}: {\n`;
  const at = source.indexOf(head);
  if (at < 0 || source.indexOf(head, at + 1) >= 0) throw new Error(`prompts.ts: no single definition of ${id} to write its built-in text into.`);
  const marker = '    builtIn: `';
  const open = source.indexOf(marker, at) + marker.length;
  // The closing backtick: the first one not escaped by an odd run of backslashes.
  let close = open;
  for (;;) {
    close = source.indexOf('`', close);
    if (close < 0) throw new Error(`prompts.ts: the built-in text of ${id} never ends.`);
    let slashes = 0;
    while (source[close - 1 - slashes] === '\\') slashes++;
    if (slashes % 2 === 0) break;
    close++;
  }
  const end = source.indexOf('\n  },', at);
  if (open < marker.length || open > end || close > end || source.slice(close, close + 2) !== '`,') {
    throw new Error(`prompts.ts: the definition of ${id} is not laid out as "builtIn: \`…\`," — edit it by hand.`);
  }
  const written = literal(text);
  // No `${` is left unescaped, so this literal has no substitution to run: evaluating it only reads it back.
  const readBack = runInNewContext(`\`${written}\``) as string;
  if (readBack !== text) throw new Error(`prompts.ts: the built-in text of ${id} would not read back as saved.`);
  const next = source.slice(0, open) + written + source.slice(close);
  // Throws on a syntax error, before the file is touched.
  stripTypeScriptTypes(next);
  writeFileSync(SOURCE, next);
}
