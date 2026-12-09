import { mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readJson, writeJson } from '../lib/json-file.ts';

import type { CorrespondenceEntry, StatusClass } from '../../shared/types.ts';

/** One cached claude verdict for one item — the haiku judge's, or the in-depth judge's. */
interface CacheEntry {
  statusText: string;
  statusClass: StatusClass;
  correspondence?: CorrespondenceEntry[] | null;
  autoArchive?: boolean;
  /** Only on an answer of the in-depth judge (deep-judge.ts): the checklist items it ticked and added, and what to do for the first open one. */
  checklist?: { done: string[]; add: string[]; detail: string };
  timestamp?: string;
}

// Two levels up from server/data/ back to the repo root's data/ directory.
const AI_CACHE_DIR = new URL('../../data/ai-cache/', import.meta.url).pathname;
mkdirSync(AI_CACHE_DIR, { recursive: true });

export function readCacheEntry(key: string): CacheEntry | null {
  return readJson(`${AI_CACHE_DIR}${key}.json`, null);
}

export function writeCacheEntry(key: string, entry: CacheEntry): void {
  writeJson(`${AI_CACHE_DIR}${key}.json`, entry, 2);
}

export function hashPrompt(prompt: string): string {
  return createHash('md5').update(prompt).digest('hex');
}

export function cleanAiCache(maxAgeDays = 3) {
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const stale = readdirSync(AI_CACHE_DIR).filter((file) => file.endsWith('.json')).map((file) => AI_CACHE_DIR + file)
    .filter((path) => Date.parse(readJson<CacheEntry | null>(path, null)?.timestamp ?? '') < cutoff);
  stale.forEach((path) => unlinkSync(path));
  if (stale.length) console.log(`Cleaned ${stale.length} stale cache entries`);
}
