import { join } from 'node:path';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, utimesSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readJson, writeJson } from '../lib/json-file.ts';

import type { CorrespondenceEntry, StatusClass, TodoChange } from '../../shared/types.ts';

/** One cached claude verdict for one item — the haiku judge's, or the in-depth judge's. */
export interface CacheEntry {
  statusText: string;
  statusClass: StatusClass;
  correspondence?: CorrespondenceEntry[] | null;
  autoArchive?: boolean;
  /** Only on an answer of the in-depth judge (deep-judge.ts): its changes to the checklist, and what to do for the first open one. */
  checklist?: { todo: TodoChange[]; detail: string };
  /** Only on an answer of the stall check (deep-judge.ts stallCheck): whether work stalled, and the next step it proposes. */
  stall?: { stalled: boolean; nextStep: string };
  timestamp?: string;
}

// Two levels up from server/data/ back to the repo root's data/ directory.
const AI_CACHE_DIR = join(import.meta.dirname, '../../data/ai-cache/');
mkdirSync(AI_CACHE_DIR, { recursive: true });

/**
 * An answer read is an answer in use: its file's time is set to now, so
 * cleanAiCache() lets go only of answers nobody asked for in a while. Kept by
 * the time it was written, the in-depth verdict of a checkout nobody touched
 * was deleted 3 days on, and the next restart asked opus the same question again.
 */
export function readCacheEntry(key: string): CacheEntry | null {
  return touchCacheEntry(key) ? readJson(`${AI_CACHE_DIR}${key}.json`, null) : null;
}

/** Mark the answer under `key` as in use, as reading it does; false when there is none. For an answer held in memory too. */
export function touchCacheEntry(key: string): boolean {
  const path = `${AI_CACHE_DIR}${key}.json`;
  if (!existsSync(path)) return false;
  const now = new Date();
  utimesSync(path, now, now);
  return true;
}

export function writeCacheEntry(key: string, entry: CacheEntry): void {
  writeJson(`${AI_CACHE_DIR}${key}.json`, entry, 2);
}

// Keep one successful deep verdict per subject and checkout across restarts.
const DEEP_VERDICTS_DIR = join(import.meta.dirname, '../../data/deep-verdicts/');

export function readDeepVerdict(subject: string, checkout: string, key: string): CacheEntry | null {
  const path = DEEP_VERDICTS_DIR + hashPrompt(JSON.stringify([subject, checkout])) + '.json';
  const saved = readJson<{ key: string; entry: CacheEntry } | null>(path, null);
  return saved?.key === key ? saved.entry : null;
}

export function writeDeepVerdict(subject: string, checkout: string, key: string, entry: CacheEntry): void {
  mkdirSync(DEEP_VERDICTS_DIR, { recursive: true });
  const path = DEEP_VERDICTS_DIR + hashPrompt(JSON.stringify([subject, checkout])) + '.json';
  writeJson(path, { key, entry }, 2);
}

export function hashPrompt(prompt: string): string {
  return createHash('md5').update(prompt).digest('hex');
}

export function cleanAiCache(maxAgeDays = 3) {
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const stale = readdirSync(AI_CACHE_DIR).filter((file) => file.endsWith('.json')).map((file) => AI_CACHE_DIR + file)
    .filter((path) => statSync(path).mtimeMs < cutoff);
  stale.forEach((path) => unlinkSync(path));
  if (stale.length) console.log(`Cleaned ${stale.length} stale cache entries`);
}
