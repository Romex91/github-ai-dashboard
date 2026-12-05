// Which model each question the dashboard puts to claude is sent to. One file
// for the whole machine, like the prompts: it is how the dashboard thinks, not
// a view of one data directory. Synced with the other settings (settings-sync.ts).
import { readJson, writeJson } from '../lib/json-file.ts';
import { AI_JOBS, MODELS, type AiJob, type ModelName, type ModelPick, type AnyPromptId } from '../../shared/types.ts';

const DEFAULTS: Record<AiJob, ModelName> = {
  prStatus: 'haiku', prCorrespondence: 'haiku', issueStatus: 'haiku', issueCorrespondence: 'haiku',
  deepJudge: 'opus', checkoutStatus: 'opus', terminalName: 'haiku', badRule: 'opus',
  commentTriage: 'haiku', reviewReason: 'haiku',
};

/** What a picker for `job` is called in a dialog. */
const LABELS: Record<AiJob, string> = {
  prStatus: 'Model', prCorrespondence: 'Model', issueStatus: 'Model', issueCorrespondence: 'Model',
  deepJudge: 'Model', checkoutStatus: 'Status updates from terminals', terminalName: 'Model', badRule: 'Model',
  commentTriage: 'Model', reviewReason: 'Model',
};

/** The question `id` is part of: `nextSteps` rides in the in-depth run. Null for the skill's prompt, which agents read, not the dashboard. */
export function jobOf(id: AnyPromptId): AiJob | null {
  if (id === 'nextSteps' || id === 'reviewSteps') return 'deepJudge';
  return (AI_JOBS as readonly string[]).includes(id) ? id as AiJob : null;
}

/** Parse a job name off a request. */
export function aiJob(name: string): AiJob {
  if (!(AI_JOBS as readonly string[]).includes(name)) throw new Error(`Unknown AI question: ${name}`);
  return name as AiJob;
}

class ModelStore {
  private readonly file: string;
  constructor(file: string) { this.file = file; }

  /** The model in use; the default until one was picked. */
  of(job: AiJob): ModelName {
    const picked = readJson<Record<string, string>>(this.file, {})[job];
    return (MODELS as readonly string[]).includes(picked ?? '') ? picked as ModelName : DEFAULTS[job];
  }

  /** Whether `job` runs on its default model: the in-depth judge's old answers stay valid only then. */
  isDefault(job: AiJob): boolean {
    return this.of(job) === DEFAULTS[job];
  }

  pick(job: AiJob): ModelPick {
    return { job, label: LABELS[job], model: this.of(job) };
  }

  set(job: AiJob, model: string): void {
    if (!(MODELS as readonly string[]).includes(model)) throw new Error(`Unknown model: ${model}`);
    writeJson(this.file, { ...readJson<Record<string, string>>(this.file, {}), [job]: model }, 2);
  }
}

export const models = new ModelStore(new URL('../../data/models.json', import.meta.url).pathname);
