// Which model writes each AI status. One file for the whole machine, like the
// prompts: it is how the dashboard thinks, not a view of one data directory.
// Synced with the other settings (settings-sync.ts).
import { readJson, writeJson } from '../lib/json-file.ts';
import { MODELS, type ModelName, type PromptId } from '../../shared/types.ts';

/** The prompts that write a status. `nextSteps` is not among them: it rides in the `deepJudge` run, and that run's model is its model. */
const DEFAULTS = {
  prStatus: 'haiku', prCorrespondence: 'haiku', issueStatus: 'haiku', issueCorrespondence: 'haiku', deepJudge: 'opus',
} satisfies Record<string, ModelName>;
export type StatusPrompt = keyof typeof DEFAULTS;

/** The status prompt whose model `id` is sent to, or null for a prompt that writes no status. */
export function statusPromptOf(id: PromptId): StatusPrompt | null {
  if (id === 'nextSteps') return 'deepJudge';
  return id in DEFAULTS ? id as StatusPrompt : null;
}

class ModelStore {
  private readonly file: string;
  constructor(file: string) { this.file = file; }

  /** The model in use; the default until one was picked. */
  of(id: StatusPrompt): ModelName {
    const picked = readJson<Record<string, string>>(this.file, {})[id];
    return (MODELS as readonly string[]).includes(picked ?? '') ? picked as ModelName : DEFAULTS[id];
  }

  /** Whether `id` runs on its default model: the in-depth judge's old answers stay valid only then. */
  isDefault(id: StatusPrompt): boolean {
    return this.of(id) === DEFAULTS[id];
  }

  set(id: PromptId, model: string): StatusPrompt {
    const status = statusPromptOf(id);
    if (!status) throw new Error(`Prompt ${id} writes no status; it has no model to pick.`);
    if (!(MODELS as readonly string[]).includes(model)) throw new Error(`Unknown model: ${model}`);
    writeJson(this.file, { ...readJson<Record<string, string>>(this.file, {}), [status]: model }, 2);
    return status;
  }
}

export const models = new ModelStore(new URL('../../data/models.json', import.meta.url).pathname);
