// How long a text each AI status may be, in characters. One file for the whole
// machine, like the models (models.ts), and synced with the other settings
// (settings-sync.ts). Nothing an AI writes is cut to fit: it is asked again
// (claude.ts, askWithin) until it keeps to the limit.
import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';
import type { AnyPromptId } from '../../shared/types.ts';

/** The prompts that write a text the page shows: a row's status, a notification's reason. `nextSteps` rides in the `deepJudge` run, and shares its cell. */
const STATUS_PROMPTS = ['prStatus', 'prCorrespondence', 'issueStatus', 'issueCorrespondence', 'deepJudge', 'needsMe'] as const;
export type StatusPrompt = typeof STATUS_PROMPTS[number];

/** The status prompt `id` writes into, or null for a prompt that writes no status. */
export function statusPromptOf(id: AnyPromptId): StatusPrompt | null {
  if (id === 'nextSteps' || id === 'reviewSteps') return 'deepJudge';
  return (STATUS_PROMPTS as readonly string[]).includes(id) ? id as StatusPrompt : null;
}

export const DEFAULT_LIMIT = 200;
/** A limit outside this range is a typo: too short to say anything, too long for a row. */
const MIN = 40;
const MAX = 2000;

class LimitStore {
  private readonly file: string;
  constructor(file: string) { this.file = file; }

  /** The limit in use; the default until one was set. */
  of(id: StatusPrompt): number {
    const set = readJson<Record<string, number>>(this.file, {})[id];
    return Number.isInteger(set) ? set! : DEFAULT_LIMIT;
  }

  set(id: AnyPromptId, value: string): StatusPrompt {
    const status = statusPromptOf(id);
    if (!status) throw new Error(`Prompt ${id} writes no status; it has no length limit.`);
    const limit = Number(value);
    if (!Number.isInteger(limit) || limit < MIN || limit > MAX) throw new Error(`A limit is a whole number from ${MIN} to ${MAX} characters, not "${value}".`);
    writeJson(this.file, { ...readJson<Record<string, number>>(this.file, {}), [status]: limit }, 2);
    return status;
  }
}

export const limits = new LimitStore(join(import.meta.dirname, '../../data/limits.json'));
