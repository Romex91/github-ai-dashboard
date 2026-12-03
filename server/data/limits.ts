// How long a text each AI status may be, in characters. One file for the whole
// machine, like the models (models.ts), and synced with the other settings
// (settings-sync.ts). Nothing an AI writes is cut to fit: it is asked again
// (claude.ts, askWithin) until it keeps to the limit.
import { readJson, writeJson } from '../lib/json-file.ts';
import { statusPromptOf, type StatusPrompt } from './models.ts';
import type { PromptId } from '../../shared/types.ts';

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

  set(id: PromptId, value: string): StatusPrompt {
    const status = statusPromptOf(id);
    if (!status) throw new Error(`Prompt ${id} writes no status; it has no length limit.`);
    const limit = Number(value);
    if (!Number.isInteger(limit) || limit < MIN || limit > MAX) throw new Error(`A limit is a whole number from ${MIN} to ${MAX} characters, not "${value}".`);
    writeJson(this.file, { ...readJson<Record<string, number>>(this.file, {}), [status]: limit }, 2);
    return status;
  }
}

export const limits = new LimitStore(new URL('../../data/limits.json', import.meta.url).pathname);
