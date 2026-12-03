// A prompt as its editor shows it: the editable text with its history, and the
// FIXED part of the prompt around it — what the agent is told before and after,
// with the data of the row the dialog was opened from, or a line in ‹ › where
// that data goes when it was opened from no row.
//
// The fixed part is not written down twice. Each caller builds its real prompt
// and this view of it with the same function (haikuFrame, deepFrame, nameFrame,
// artifactsSection),
// so what the dialog shows cannot drift from what is sent.
import { haikuFrame, type HaikuData } from './ai-status.ts';
import { DEEP_FORMAT, deepFrame, type DeepData } from './deep-judge.ts';
import { nameFrame } from './tmux.ts';
import { artifactsSection } from './skill-install.ts';
import { describe, prompts, USER_PROMPT_END, USER_PROMPT_START } from './prompts.ts';
import { jobOf, models } from './models.ts';
import { limits, statusPromptOf } from './limits.ts';
import type { PromptDoc, PromptId, PromptPart } from '../../shared/types.ts';

/** Where the editable text goes in a frame: a byte no prompt holds. */
const SLOT = '\x00';

/** The two texts of the opus run. Each is fixed text in the other's editor, so they point at each other. */
const DEEP: PromptId[] = ['deepJudge', 'nextSteps'];

/** The data one prompt was built around: a row's, a checkout's, a terminal's screen. Whichever the prompt takes. */
export interface PromptData { haiku?: HaikuData; deep?: DeepData & { username: string }; screen?: string }

function frame(id: PromptId, of: PromptData): string {
  if (id === 'deepJudge' || id === 'nextSteps') return deepFrame(id, SLOT, of.deep);
  if (id === 'terminalName') return nameFrame(SLOT, of.screen);
  // Not a prompt this server sends: the part of the installed skill the user's text sits in.
  if (id === 'artifacts') return artifactsSection(SLOT);
  return haikuFrame(id, SLOT, of.haiku);
}

/** Around every piece of data in a frame, so the dialog can tell it from the wording. Bytes no prompt holds. */
const OPEN = '\x01';
const CLOSE = '\x02';
const mark = (text: string): string => `${OPEN}${text.replace(/[\x00-\x02]/g, '')}${CLOSE}`;
const marked = <T extends object>(data: T | undefined): T | undefined =>
  data && Object.fromEntries(Object.entries(data).map(([name, text]) => [name, mark(String(text))])) as T;

function parts(text: string): PromptPart[] {
  return text.split(/\x01([^\x02]*)\x02/).map((piece, at) => ({ text: piece, data: at % 2 === 1 })).filter((part) => part.text);
}

export function promptDoc(id: PromptId, of: PromptData = {}): PromptDoc {
  // The in-depth frame fills {username} into its OTHER text: that is wording, and stays unmarked.
  const data: PromptData = {
    haiku: marked(of.haiku), screen: of.screen === undefined ? undefined : mark(of.screen),
    deep: of.deep && { ...marked(of.deep)!, username: of.deep.username },
  };
  // Opened from no row, the frame says what goes where in ‹ ›: that is where the data would be.
  // The guard markers around the user's text are not shown: the editor is the user's text, and they are not part of it.
  const shown = frame(id, data).replace(`${USER_PROMPT_START}\n`, '').replace(`\n${USER_PROMPT_END}`, '');
  const [before = [], after = []] = shown.replace(/‹[^›]*›/g, (line) => (line.includes(OPEN) ? line : mark(line))).split(SLOT).map(parts);
  const filled = Boolean(id === 'deepJudge' || id === 'nextSteps' ? of.deep : id === 'terminalName' ? of.screen !== undefined : of.haiku);
  const sameRun = DEEP.includes(id) ? DEEP.filter((other) => other !== id) : [];
  const status = statusPromptOf(id);
  const job = jobOf(id);
  // The in-depth judge's cell is also rewritten between its runs, from what the checkout's terminals print: that question's model is picked here too.
  const pickers = !job ? [] : job === 'deepJudge' ? [models.pick('deepJudge'), models.pick('checkoutStatus')] : [models.pick(job)];
  return {
    id, model: job && models.of(job), models: pickers, limit: status && limits.of(status), ...describe(id), versions: prompts.versions(id), before, after, filled, format: DEEP.includes(id) ? DEEP_FORMAT : '',
    sameRun: sameRun.map((other) => ({ id: other, title: describe(other).title })),
  };
}
