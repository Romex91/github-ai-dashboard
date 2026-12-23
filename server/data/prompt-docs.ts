// A prompt as its editor shows it: the editable text with its history, and the
// FIXED part of the prompt around it — what the agent is told before and after,
// with the data of the row the dialog was opened from, or a line in ‹ › where
// that data goes when it was opened from no row.
//
// The fixed part is not written down twice. Each caller builds its real prompt
// and this view of it with the same function (haikuFrame, deepFrame, nameFrame,
// artifactsSection, judgePrompt, turnPrompt),
// so what the dialog shows cannot drift from what is sent.
import { haikuFrame, type HaikuData } from './ai-status.ts';
import { DEEP_FORMAT, deepFrame, type DeepData } from './deep-judge.ts';
import { nameFrame } from './tmux.ts';
import { artifactsSection } from './skill-install.ts';
import { CHECKS, judgePrompt, NO_TURN, TURN_CHECKS, turnPrompt, type CheckName } from '../../skills/github-ai-dashboard-superpowers/scripts/hooks/checks.ts';
import { eventFrame, type EventData } from './event-judge.ts';
import { describe, isPluginPrompt, prompts, USER_PROMPT_END, USER_PROMPT_START } from './prompts.ts';
import { jobOf, models } from './models.ts';
import { limits, statusPromptOf } from './limits.ts';
import { promptsAsDefaults } from './prompt-defaults.ts';
import { isCheckPrompt, type AnyPromptId, type PluginPromptId, type PromptDoc, type PromptId, type PromptPart, type CheckPromptId } from '../../shared/types.ts';
import type { PluginOutput } from '../../shared/plugin.ts';

/** The stop check a prompt id is. */
const checkNamed = (id: CheckPromptId): CheckName => (Object.keys(CHECKS) as CheckName[]).find((name) => CHECKS[name].id === id)!;

/** A check's prompt as the hook sends it. The checks of one call show each other's rules as they are in use. */
function checkFrame(id: CheckPromptId): string {
  const check = checkNamed(id);
  if (!TURN_CHECKS.some((name) => name === check)) return judgePrompt(check, SLOT, NO_TURN);
  return turnPrompt((name) => (name === check ? SLOT : prompts.text(CHECKS[name].id).trim()), NO_TURN);
}

/** Where the editable text goes in a frame: a byte no prompt holds. */
const SLOT = '\x00';

/** The texts of the opus run: the judgement, and one of the two steps texts. Each is fixed text in the others' editors, so they point at each other. */
const DEEP: PromptId[] = ['deepJudge', 'nextSteps', 'reviewSteps'];

/** The data one prompt was built around: a row's, a checkout's, a terminal's screen. Whichever the prompt takes. */
export interface PromptData { haiku?: HaikuData; deep?: DeepData & { username: string; review: boolean }; screen?: string; event?: EventData }

function frame(id: PromptId, of: PromptData): string {
  if (id === 'deepJudge' || id === 'nextSteps' || id === 'reviewSteps') return deepFrame(id, SLOT, of.deep);
  if (id === 'terminalName') return nameFrame(SLOT, of.screen);
  // Not a prompt this server sends: the part of the installed skill the user's text sits in.
  if (id === 'artifacts') return artifactsSection(SLOT);
  // Sent by the stop hook on each machine, not by this server; the ask hook sends nothing: it only checks.
  if (isCheckPrompt(id)) return checkFrame(id);
  if (id === 'askHook') return SLOT;
  if (id === 'needsMe' || id === 'reviewReason') return eventFrame(id, SLOT, of.event);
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

/**
 * A plugin's prompt: the plugin built its fixed part, and kept it with the row
 * the gear is on (PluginOutput). Opened from no row, there is only the text.
 * No model picker and no length limit: the plugin picks those itself.
 */
function pluginDoc(id: PluginPromptId, output?: PluginOutput): PromptDoc {
  return {
    id, asDefault: false, model: null, models: [], limit: null, ...describe(id), versions: prompts.versions(id),
    before: output?.before ?? [], after: output?.after ?? [], filled: Boolean(output), format: '', sameRun: [],
  };
}

export function promptDoc(id: AnyPromptId, of: PromptData & { plugin?: PluginOutput } = {}): PromptDoc {
  if (isPluginPrompt(id)) return pluginDoc(id, of.plugin);
  // The in-depth frame fills {username} into its OTHER text: that is wording, and stays unmarked.
  const data: PromptData = {
    haiku: marked(of.haiku), screen: of.screen === undefined ? undefined : mark(of.screen), event: of.event && { ...marked(of.event)!, username: of.event.username },
    // No skills ('' off a review) stays empty: a marked '' would draw their heading around nothing.
    deep: of.deep && { ...marked(of.deep)!, username: of.deep.username, review: of.deep.review, skills: of.deep.skills && mark(of.deep.skills) },
  };
  // Opened from no row, the frame says what goes where in ‹ ›: that is where the data would be.
  // The guard markers around the user's text are not shown: the editor is the user's text, and they are not part of it.
  const shown = frame(id, data).replace(`${USER_PROMPT_START}\n`, '').replace(`\n${USER_PROMPT_END}`, '');
  const [before = [], after = []] = shown.replace(/‹[^›]*›/g, (line) => (line.includes(OPEN) ? line : mark(line))).split(SLOT).map(parts);
  const filled = Boolean(DEEP.includes(id) ? of.deep : id === 'terminalName' ? of.screen !== undefined
    : id === 'needsMe' || id === 'reviewReason' ? of.event : of.haiku);
  // The judgement runs with ONE steps text: the review one for a PR my review was asked for.
  const steps = id === 'deepJudge' ? [of.deep?.review ? 'reviewSteps' : 'nextSteps'] : ['deepJudge'];
  const sameRun = DEEP.includes(id) ? DEEP.filter((other) => steps.includes(other)) : [];
  const status = statusPromptOf(id);
  const job = jobOf(id);
  const pickers = job ? [models.pick(job)] : [];
  return {
    id, asDefault: promptsAsDefaults(), model: job && models.of(job), models: pickers, limit: status && limits.of(status), ...describe(id), versions: prompts.versions(id), before, after, filled, format: DEEP.includes(id) ? DEEP_FORMAT : '',
    sameRun: sameRun.map((other) => ({ id: other, title: describe(other).title })),
  };
}
