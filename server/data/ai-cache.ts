import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

import type { CorrespondenceEntry, NextStep } from '../../shared/types.ts';

/** One cached claude verdict for one item — the haiku judge's, or the in-depth judge's. */
export interface CacheEntry {
  statusText: string;
  statusClass: string;
  ciUrl?: string | null;
  correspondence?: CorrespondenceEntry[] | null;
  autoArchive?: boolean;
  /** Only on an answer of the in-depth judge (deep-judge.ts). */
  nextSteps?: NextStep[];
  timestamp?: string;
}

// Two levels up from server/data/ back to the repo root's data/ directory.
export const AI_CACHE_DIR = new URL('../../data/ai-cache/', import.meta.url).pathname;
mkdirSync(AI_CACHE_DIR, { recursive: true });

export function readCacheEntry(key: string): CacheEntry | null {
  const path = `${AI_CACHE_DIR}${key}.json`;
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function writeCacheEntry(key: string, entry: CacheEntry): void {
  writeFileSync(`${AI_CACHE_DIR}${key}.json`, JSON.stringify(entry, null, 2) + '\n');
}

export function hashPrompt(prompt: string): string {
  return createHash('md5').update(prompt).digest('hex');
}

export function cleanAiCache(maxAgeDays = 3) {
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const file of readdirSync(AI_CACHE_DIR)) {
    if (!file.endsWith('.json')) continue;
    const path = `${AI_CACHE_DIR}${file}`;
    if (!existsSync(path)) continue;
    const entry = JSON.parse(readFileSync(path, 'utf8'));
    if (new Date(entry.timestamp).getTime() < cutoff) {
      unlinkSync(path);
      removed++;
    }
  }
  if (removed > 0) console.log(`Cleaned ${removed} stale cache entries`);
}
