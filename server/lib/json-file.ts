// The files under data/: small JSON documents, each owned by one module.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** The parsed file, or `missing` when there is none. A file that does not parse throws — that is a bug to see, not a default to hide. */
export function readJson<T>(path: string, missing: T): T {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : missing;
}

/** Written whole and renamed into place: a crash mid-write must not leave half a file for the next read to choke on. */
export function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
}

export function writeJson(path: string, data: unknown, indent = 0): void {
  writeText(path, JSON.stringify(data, null, indent));
}
