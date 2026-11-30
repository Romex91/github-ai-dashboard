// The in-depth judge: claude opus, run INSIDE a checkout of a PR's branch.
//
// The haiku judge (ai-status.ts) sees a digest of the PR. This one also sees
// the code — every file of the checkout, on this machine or on an ssh host —
// and answers two things: where the PR really stands, and three concrete
// options for what to do next (the tray's TODO panel).
//
// Two fences, both in the command line and neither in the prompt:
// - READ-ONLY: `--restricted --tools Read,Grep,Glob`. There is no tool that
//   edits a file or runs a command, so no wording in a prompt can make it act.
// - CAGED IN A JSON API: `--json-schema`. The CLI validates the reply against
//   ANSWER and hands it back as `structured_output`. The prompt texts are
//   editable (the gear's dialog) and say nothing about format, so an edit can change
//   what the answer SAYS and never what shape it has.
import { createHash } from 'node:crypto';
import { askClaude } from './claude.ts';
import { readCacheEntry, writeCacheEntry } from './ai-cache.ts';
import { prompts } from './prompts.ts';
import { terminalLogs } from './tmux.ts';
import { artifactsForJudge } from './artifacts.ts';
import { parseCloneAddr, type AiVerdict, type Clone, type DashItem, type NextStep } from '../../shared/types.ts';

/** An opus run that reads a repository takes minutes, not seconds. */
const DEEP_TIMEOUT = 10 * 60 * 1000;
const STEPS = 3;

const ANSWER = {
  type: 'object',
  additionalProperties: false,
  required: ['statusText', 'statusClass', 'nextSteps'],
  properties: {
    statusText: { type: 'string' },
    statusClass: { type: 'string', enum: ['good', 'warning', 'bad'] },
    nextSteps: {
      type: 'array',
      minItems: STEPS,
      maxItems: STEPS,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'detail'],
        properties: { title: { type: 'string' }, detail: { type: 'string' } },
      },
    },
  },
};

/** How the opus answer is held to its shape — said in the dialog, because unlike the haiku prompts' "You are a JSON API" it is nowhere in the prompt. */
export const DEEP_FORMAT = `The answer's shape is not in this prompt. The claude CLI is run with the JSON schema below and rejects any other reply.\n\n${JSON.stringify(ANSWER, null, 2)}`;

const FENCES = [
  '--restricted', '--tools', 'Read,Grep,Glob',
  '--no-session-persistence',
  '--output-format', 'json', '--json-schema', JSON.stringify(ANSWER),
];

/** What the in-depth judge said about one PR. */
export interface DeepVerdict {
  statusText: string;
  statusClass: string;
  nextSteps: NextStep[];
}

/**
 * What an answer depends on. The same key is the same question, so it is not
 * asked twice: the PR's head, its last comment and its checks, the checkout's
 * own head and whether it has uncommitted work, and the two prompt texts.
 *
 * NOT the row's age and not which files are dirty — both change with nothing
 * to re-judge, and every miss here is minutes of opus. NOT the terminals
 * either, for the same reason twice over: a terminal someone is working in
 * changes every second. They are read when a judgement runs, and what makes
 * one run is still the PR or the checkout moving. The artifacts the same way:
 * an agent attaches one when it stops, and by then the checkout has moved.
 */
export function deepKey(item: DashItem, ai: AiVerdict, clone: Clone): string {
  return createHash('md5').update(JSON.stringify([
    // The number is the fixed wording's: raise it when assemble() changes what is asked, or old answers stay.
    'deep/2', item.html_url, ai.headRefOid, ai.lastCommentAt, ai.ci,
    clone.path, clone.localHead, clone.dirty,
    prompts.text('deepJudge'), prompts.text('nextSteps'),
  ])).digest('hex');
}

/** What the opus prompt is put together from: the two editable texts, and the data of one checkout. */
interface Parts {
  where: string;
  judge: string;
  steps: string;
  checkout: string;
  terminals: string;
  artifacts: string;
  pr: string;
}

/** The whole opus prompt: the fixed frame around `parts`. */
function assemble({ where, judge, steps, checkout, terminals, artifacts, pr }: Parts): string {
  return `You are inside a checkout of this pull request's branch${where}
You can read any file in it. You cannot change anything and cannot run commands.

# What to judge

${judge}

# Next steps

${steps}

Give exactly ${STEPS} options, the one to start on right now first.
A title is all I read on my TODO list: an order of at most 8 words that starts
with a verb and names the thing to touch. Everything else goes in the detail.

# The checkout

${checkout}

# Terminals open in the checkout

What the tmux terminals of this checkout show right now, newest lines last. It is
what I and my agents have been doing here: a test that fails, a build still
running, a question an agent is waiting on. Weigh it like the uncommitted changes.

${terminals}

# Artifacts attached to the checkout

What the agents working in this checkout chose to report, newest first, each with
the commit and the uncommitted state it describes. An artifact about an older
commit than the local HEAD may be out of date.

${artifacts}

# The pull request

${pr}
`;
}

/** What the opus judge is sent about one checkout, around the two editable texts. */
export interface DeepData { where: string; checkout: string; terminals: string; artifacts: string; pr: string }

/** Read it off the checkout as it is NOW: its terminals and artifacts are looked at here. */
export async function deepData(ai: AiVerdict, clone: Clone): Promise<DeepData> {
  const { host, path } = parseCloneAddr(clone.path);
  const [terminals, artifacts] = [await terminalLogs(clone.path), await artifactsForJudge(clone.path)];
  return {
    where: `${host ? ` on the machine ${host}` : ''}: ${path}`,
    checkout: `Branch: ${clone.currentBranch}
Local HEAD: ${clone.localHead}
PR head on GitHub: ${ai.headRefOid}${clone.localHead === ai.headRefOid ? ' (the same commit)' : ' (DIFFERENT from the local HEAD)'}
Uncommitted changes: ${clone.dirty ? clone.changedFiles.join(', ') : 'none'}`,
    terminals: terminals || '(none)',
    artifacts: artifacts || '(none)',
    pr: ai.prContext,
  };
}

/**
 * The opus prompt as it is sent, with `slot` where the editable text `id` goes.
 * The run's OTHER editable text is shown as it stands now: it is fixed from
 * where this one is edited.
 */
export function deepFrame(id: 'deepJudge' | 'nextSteps', slot: string, of?: DeepData & { username: string }): string {
  // Around a real checkout the other text reads as it is sent: its {username} filled in.
  const other = (which: 'deepJudge' | 'nextSteps'): string => (of ? prompts.fill(which, { username: of.username }) : prompts.text(which));
  const { username: _, ...data } = of ?? { username: '', ...PLACEHOLDERS };
  return assemble({
    judge: id === 'deepJudge' ? slot : other('deepJudge'),
    steps: id === 'nextSteps' ? slot : other('nextSteps'),
    ...data,
  });
}

/** Where a checkout's data goes, when the dialog was not opened from a row. */
const PLACEHOLDERS: DeepData = {
  where: ': ‹the path of the checkout, and its machine when it is an ssh host›',
  checkout: '‹its branch, its local HEAD, the PR head on GitHub, its uncommitted files›',
  terminals: '‹the last lines of every tmux terminal open in the checkout›',
  artifacts: '‹the fresh artifacts attached to the checkout›',
  pr: '‹the pull request, as the haiku judge was shown it›',
};

/** Ask opus, from inside `clone`. Answers from the cache when this exact question was asked before. */
export async function deepJudge(key: string, ai: AiVerdict, clone: Clone, username: string): Promise<DeepVerdict> {
  const cached = readCacheEntry(key);
  if (cached?.nextSteps) return { statusText: cached.statusText, statusClass: cached.statusClass, nextSteps: cached.nextSteps };
  const prompt = assemble({
    judge: prompts.fill('deepJudge', { username }), steps: prompts.fill('nextSteps', { username }), ...await deepData(ai, clone),
  });
  const raw = await askClaude({
    model: 'opus', prompt, checkout: clone.path, flags: FENCES, timeout: DEEP_TIMEOUT, reason: `in-depth judgement in ${clone.path}`,
  });
  const reply = JSON.parse(raw);
  const answer = reply.structured_output as DeepVerdict | undefined;
  // The CLI validates against ANSWER. This is for the reply that has no answer at all.
  if (reply.is_error || !answer || answer.nextSteps?.length !== STEPS) {
    throw new Error(`in-depth judge gave no usable answer in ${clone.path}: ${String(reply.result ?? raw).slice(0, 500)}`);
  }
  const verdict: DeepVerdict = { statusText: answer.statusText, statusClass: answer.statusClass, nextSteps: answer.nextSteps };
  writeCacheEntry(key, { ...verdict, timestamp: new Date().toISOString() });
  return verdict;
}
