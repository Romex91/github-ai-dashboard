// What an AI was sent and what it answered, kept the moment it answered: the
// `bad` button (bad-output.ts) judges THAT answer against THAT prompt, not the
// prompt rebuilt from the data as it is when the button is pressed.
//
// One file per subject — a row's status, a checkout's in-depth judgement, a
// terminal's name, a notification — the latest answer only, under data/sent-prompts/.
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readJson, writeJson } from '../lib/json-file.ts';

export interface SentPrompt {
  /** The whole prompt as it was sent: the fixed text, the data and the user's instructions of that moment. */
  prompt: string;
  /** What the AI answered, as the user read it. */
  answer: string;
  /** When it answered, in ms. */
  at: number;
}

// Two levels up from server/data/ back to the repo root's data/ directory.
const DIR = join(import.meta.dirname, '../../data/sent-prompts/');

const fileOf = (subject: string): string => `${DIR}${createHash('md5').update(subject).digest('hex')}.json`;

/** Keep what `subject`'s AI was just sent and answered, in place of the answer before it. */
export function rememberSent(subject: string, prompt: string, answer: string): void {
  writeJson(fileOf(subject), { prompt, answer, at: Date.now() } satisfies SentPrompt);
}

/** What `subject`'s AI was last sent and answered; throws when none was kept. */
export function sentFor(subject: string): SentPrompt {
  const sent = readJson<SentPrompt | null>(fileOf(subject), null);
  if (!sent) throw new Error('No record of what the AI was sent for this answer: it was given before answers were kept. Press "bad" again after the next judgement.');
  return sent;
}

/** The subjects, one per kind of answer a `bad` can sit next to. */
export const sentSubject = {
  status: (url: string): string => `status ${url}`,
  deep: (subject: string): string => `deep ${subject}`,
  terminal: (addr: string, id: string): string => `terminal ${addr} ${id}`,
  event: (key: string): string => `event ${key}`,
};
