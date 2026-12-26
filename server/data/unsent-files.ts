// unsent-files.ts — files the user put in a decision's chat and has not sent yet, one file per decision in data/unsent-files/:
// the report loads again when its agent changes it, and what was put in must still be there. They can be large, so they are
// read when the page is drawn and never held.
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';
import type { ChatFile } from '../../shared/types.ts';

const placeOf = (decision: string): string => join(import.meta.dirname, '../../data/unsent-files', `${createHash('sha1').update(decision).digest('hex')}.json`);

export const unsentFiles = (decision: string): ChatFile[] => readJson(placeOf(decision), []);

/** None: they were sent, or taken out again. */
export function keepUnsentFiles(decision: string, files: ChatFile[]): void {
  if (files.length) writeJson(placeOf(decision), files); else rmSync(placeOf(decision), { force: true });
}
