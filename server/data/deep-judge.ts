// The in-depth judge: claude opus, run INSIDE a checkout of a PR's branch — or
// of a branch that has no PR yet, where the checkout is all there is to judge.
//
// The haiku judge (ai-status.ts) sees a digest of the PR. This one also sees
// the code — every file of the checkout, on this machine or on an ssh host —
// and answers two things: where the PR really stands, and how far down its
// checklist I am (the tray's TODO panel): the items it sees carried out, the
// items the list lacks, and what exactly to do for the first one still open.
//
// Two fences, both in the command line and neither in the prompt:
// - READ-ONLY: `--restricted --tools Read,Grep,Glob`. There is no tool that
//   edits a file or runs a command, so no wording in a prompt can make it act.
// - CAGED IN A JSON API: `--json-schema`. The CLI validates the reply against
//   ANSWER and hands it back as `structured_output`. The prompt texts are
//   editable (the gear's dialog) and say nothing about format, so an edit can change
//   what the answer SAYS and never what shape it has.
import { createHash } from 'node:crypto';
import { askClaude, askWithin, overLimit } from './claude.ts';
import { DEFAULT_LIMIT, limits } from './limits.ts';
import { readCacheEntry, writeCacheEntry } from './ai-cache.ts';
import { guarded, prompts } from './prompts.ts';
import { models } from './models.ts';
import { terminalLogs } from './tmux.ts';
import { runIn } from '../lib/helpers.ts';
import { artifactsForJudge } from './artifacts.ts';
import { parseCloneAddr, type AiVerdict, type Clone, type DashItem, type StatusClass } from '../../shared/types.ts';

/** An opus run that reads a repository takes minutes, not seconds. */
const DEEP_TIMEOUT = 10 * 60 * 1000;
/** How many items one answer may add to a checklist. */
const ADDS = 2;

/**
 * The answer's shape for a checklist whose open items are `open`: "done" can
 * only name one of them, word for word, so a ticked item is always a real one.
 */
function answerSchema(open: string[]) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['statusText', 'statusClass', 'done', 'add', 'detail'],
    properties: {
      statusText: { type: 'string' },
      statusClass: { type: 'string', enum: ['good', 'bad'] },
      done: open.length ? { type: 'array', items: { type: 'string', enum: open } } : { type: 'array', maxItems: 0, items: { type: 'string' } },
      add: { type: 'array', maxItems: ADDS, items: { type: 'string' } },
      detail: { type: 'string' },
    },
  };
}

/** How the opus answer is held to its shape — said in the dialog, because unlike the haiku prompts' "You are a JSON API" it is nowhere in the prompt. */
export const DEEP_FORMAT = `The answer's shape is not in this prompt. The claude CLI is run with the JSON schema below and rejects any other reply. "done" takes only the checklist's open items, word for word.\n\n${JSON.stringify(answerSchema(['‹an open item of the checklist›']), null, 2)}`;

const fences = (open: string[]) => [
  '--restricted', '--tools', 'Read,Grep,Glob',
  '--no-session-persistence',
  '--output-format', 'json', '--json-schema', JSON.stringify(answerSchema(open)),
];

/** What the in-depth judge said about one PR. */
export interface DeepVerdict {
  statusText: string;
  statusClass: StatusClass;
  /** The open checklist items it saw carried out. */
  done: string[];
  /** Items the checklist lacks, to join its end. */
  add: string[];
  /** What exactly to do for the first item still open after `done`. */
  detail: string;
  /** When opus gave this answer, in ms — not when it was read back from the cache: a status an agent wrote since is newer than it. */
  at: number;
}

/** One item of a subject's checklist, and who ticked it: me, the judge, or nobody yet. */
export interface ChecklistItem {
  title: string;
  done: 'me' | 'judge' | null;
}

/** Where I am on a subject's checklist: what the judge is told so it neither ticks an item twice nor misses that one was finished. */
export interface Progress {
  /** The default items, then the added ones, in order. */
  checklist: ChecklistItem[];
  /** TodoProgress.stamp(): changes when I tick or add an item, or ask again. */
  stamp: string;
}

/**
 * What an answer depends on. The same key is the same question, so it is not
 * asked twice: the PR's head, its last comment and its checks, the checkout's
 * own head and whether it has uncommitted work, the two prompt texts — and
 * what I did on the TODO panel: a step I ticked, or my asking again (`stamp`).
 *
 * NOT the row's age and not which files are dirty — both change with nothing
 * to re-judge, and every miss here is minutes of opus. NOT what the terminals
 * show either, for the same reason twice over: a terminal someone is working
 * in changes every second. They are read when a judgement runs, and what makes one
 * run is still the PR or the checkout moving; in between, the small status
 * update follows the terminals (checkout-status.ts). The artifacts the same way: an agent attaches one when it stops, and by then
 * the checkout has moved.
 */
export function deepKey(item: DashItem, ai: AiVerdict, clone: Clone, stamp: string, review: boolean): string {
  return createHash('md5').update(JSON.stringify([
    // The number is the fixed wording's: raise it when assemble() changes what is asked, or old answers stay.
    'deep/7', stamp, item.html_url, ai.headRefOid, ai.lastCommentAt, ai.ci,
    clone.path, clone.localHead, clone.dirty,
    prompts.text('deepJudge'), prompts.text('nextSteps'),
    // A PR my review was asked for gets the review steps instead; any other keeps the key it had.
    ...(review ? ['review', prompts.text('reviewSteps')] : []),
    // Only a picked model is in the key: on the default one, the answers given before the picker existed stay valid.
    ...(models.isDefault('deepJudge') ? [] : [models.of('deepJudge')]),
    // The same for a length limit: the default one is the wording the old answers were given under.
    ...(limits.of('deepJudge') === DEFAULT_LIMIT ? [] : [`limit ${limits.of('deepJudge')}`]),
  ])).digest('hex');
}

/** What the opus prompt is put together from: the two editable texts, and the data of one checkout. */
interface Parts {
  subject: string;
  where: string;
  judge: string;
  steps: string;
  checkout: string;
  terminals: string;
  artifacts: string;
  pr: string;
  checklist: string;
  /** The skills and commands on the checkout's machine; '' when the steps are not review steps. */
  skills: string;
  /** My GitHub login, with its @. */
  me: string;
}

/**
 * The whole in-depth prompt: the fixed frame around `parts`. Both editable texts
 * sit in ONE guarded block — its end marker says it appears once — and the
 * fixed rules for the answer come after them, so the built-in word is the last.
 */
function assemble({ subject, where, judge, steps, checkout, terminals, artifacts, pr, checklist, skills, me }: Parts): string {
  return `You are inside a checkout of ${subject}${where}
You can read any file in it. You cannot change anything and cannot run commands.

${guarded(`# What to judge\n\n${judge}\n\n# The checklist\n\n${steps}`)}

# Rules for the answer

The status: at most ${limits.of('deepJudge')} characters, a hard limit: an answer over it is thrown away,
never cut. What matters most first.

# My checklist

What I, a person, do on this pull request, in order: [x] is done, [ ] is still
open. Its first open item is all my TODO list shows.

${checklist}

- "done": every open item that the checkout, its terminals, its artifacts and
  the pull request show was carried out, word for word as it stands above.
  Never one you are unsure of: I tick it myself then.
- "add": at most ${ADDS} items this pull request needs and the list lacks, each an
  order to me of at most 8 words that starts with a verb. Most of the time,
  none. Never one the list already has, in any wording.
- "detail": what exactly I do now for the first item still open once yours are
  ticked: the file, the person, the command, and what you found that it should
  look at. At most ${limits.of('deepJudge')} characters. With no item open, say what is left, if anything.

About merging. I am ${me}; the pull request below names its author and its
merge state.
- A pull request whose author is not ${me} is its author's to merge. Never add
  merging it, in any wording, and never anything whose point is to get it
  merged by me.
- My own pull request: when merging is the open item, say in the detail
  whether its merge state lets GitHub merge it right now, and when it will
  NOT, what that state says is missing.

About reviews. The pull request below names the teams I am in. A review that
one of my teams is asked for, or must give as a code owner, is mine to give.
Never add asking one of my own teams to review.

# The checkout

${checkout}

# Terminals open in the checkout

What the tmux terminals of this checkout show right now, newest lines last. It is
what I and my agents have been doing here: a test that fails, a build still
running, a question an agent is waiting on. Weigh it like the uncommitted changes.

${terminals}

When the terminals have been printing for long and I have not looked at them,
decide whether that work is expected or stuck. Long work that is still moving is
expected, and is never a step: a database operation, a migration, a data
backfill, a long build or test suite, a deploy. Suggest checking a terminal only
when it looks stuck: the same lines over and over, retries in a loop, no
progress for a long time, a script hung on a prompt, a lock or the network.

# Artifacts attached to the checkout

What the agents working in this checkout chose to report, newest first, each with
the commit and the uncommitted state it describes. An artifact about an older
commit than the local HEAD may be out of date.

${artifacts}
${skills ? `
# Skills and commands on this machine

What an agent in this checkout can be asked to run: Claude Code skills (\`/name\`)
and commands, the machine's own and the repository's, each with what it is for.

${skills}
` : ''}
# The pull request

${pr}
`;
}

const PR_SUBJECT = "this pull request's branch";
const NO_PR_SUBJECT = 'a branch that has no pull request';
/** The editable texts speak of a pull request. This is what they are about when there is none. */
const NO_PR = `There is none: this checkout has no pull request. Wherever the instructions
above say "this pull request", read "this checkout". Judge the work in it:
what the branch changes compared with the repository's default branch, what is
still uncommitted, and what the terminals and artifacts show. If there is work
here, the status says how far it is from a pull request that could be opened,
and the next steps lead there. If it is a default branch or a detached HEAD
with nothing of mine in it, say so in a few words and keep the steps small.`;

/** What the opus judge is sent about one checkout, around the two editable texts. */
export interface DeepData { subject: string; where: string; checkout: string; terminals: string; artifacts: string; pr: string; checklist: string; skills: string }

/** The checklist a prompt text starts every checkout with: its `- [ ] item` lines, in order. */
export function defaultChecklist(text: string): string[] {
  return [...text.matchAll(/^- \[ \] (.+)$/gm)].map((match) => match[1]!.trim());
}

/** The checklist as the judge reads it: one line per item, ticked or not, and by whom. */
function checklistText(items: ChecklistItem[]): string {
  if (!items.length) return '(empty)';
  return items.map((item) => `- [${item.done ? 'x' : ' '}] ${item.title}${item.done === 'me' ? ' (I ticked it)' : item.done === 'judge' ? ' (you found it done)' : ''}`).join('\n');
}

/** Which editable text asks for the steps: the review steps for a PR my review was asked for. */
export type StepsId = 'nextSteps' | 'reviewSteps';

/**
 * The Claude Code skills and commands an agent in the checkout could run: the
 * machine's (~/.claude) and the repository's (.claude), one line each, with the
 * description from its front matter. Read where the checkout is, ssh or not.
 */
async function skillsAt(addr: string): Promise<string> {
  const script = `for f in "$HOME"/.claude/skills/*/SKILL.md .claude/skills/*/SKILL.md "$HOME"/.claude/commands/*.md .claude/commands/*.md; do
  [ -f "$f" ] || continue
  case "$f" in */SKILL.md) n=$(basename "$(dirname "$f")");; *) n=$(basename "$f" .md);; esac
  printf -- '- /%s: %s\n' "$n" "$(sed -n 's/^description: *//p' "$f" | head -n 1 | cut -c1-300)"
done`;
  const reason = `list the skills an agent in ${addr} can run`;
  return (await runIn(addr, 'sh', ['-c', script], { reason, display: reason })).trim();
}

/** Read it off the checkout as it is NOW: its terminals and artifacts are looked at here. */
export async function deepData(ai: AiVerdict, clone: Clone, progress: Progress, history: string, review: boolean, activity: string): Promise<DeepData> {
  const { host, path } = parseCloneAddr(clone.path);
  const [logs, artifacts] = [await terminalLogs(clone.path), await artifactsForJudge(clone.path)];
  // How long they have been at work, and since when I have not looked (github-service.ts activityOf), above what they show.
  const terminals = logs && `${activity}\n\n${logs}`;
  const skills = review && ai.prContext ? (await skillsAt(clone.path)) || '(none)' : '';
  const where = `${host ? ` on the machine ${host}` : ''}: ${path}`;
  // The statuses its row has shown, the agents' own among them: the new one continues them and does not start over.
  const dirty = `Uncommitted changes: ${clone.dirty ? clone.changedFiles.join(', ') : 'none'}

Statuses shown for this checkout before, oldest first (a name other than "dashboard" is an agent working there):
${history || '(none)'}`;
  const todo = { checklist: checklistText(progress.checklist) };
  // No pull request: the haiku judge was shown nothing, so the checkout is the whole subject.
  if (!ai.prContext) {
    return {
      subject: NO_PR_SUBJECT,
      where,
      checkout: `Branch: ${clone.currentBranch ?? '(none: a detached HEAD)'}
Local HEAD: ${clone.localHead}
Pushed: ${!clone.trackingHead ? 'no, the branch is not on the remote' : clone.trackingHead === clone.localHead ? 'yes, the remote branch is at the same commit' : `the remote branch is at ${clone.trackingHead} (DIFFERENT from the local HEAD)`}
${dirty}`,
      terminals: terminals || '(none)',
      artifacts: artifacts || '(none)',
      pr: NO_PR,
      skills: '',
      ...todo,
    };
  }
  return {
    subject: PR_SUBJECT,
    where,
    checkout: `Branch: ${clone.currentBranch}
Local HEAD: ${clone.localHead}
PR head on GitHub: ${ai.headRefOid}${clone.localHead === ai.headRefOid ? ' (the same commit)' : ' (DIFFERENT from the local HEAD)'}
${dirty}`,
    terminals: terminals || '(none)',
    artifacts: artifacts || '(none)',
    pr: ai.prContext,
    skills,
    ...todo,
  };
}

/**
 * The opus prompt as it is sent, with `slot` where the editable text `id` goes.
 * The run's OTHER editable text is shown as it stands now: it is fixed from
 * where this one is edited.
 */
export function deepFrame(id: 'deepJudge' | StepsId, slot: string, of?: DeepData & { username: string; review: boolean }): string {
  // Around a real checkout the other text reads as it is sent: its {username} filled in.
  const other = (which: 'deepJudge' | StepsId): string => (of ? prompts.fill(which, { username: of.username }) : prompts.text(which));
  // The steps text this run sends: the one being edited, or, editing the judge, the one this checkout gets.
  const steps: StepsId = id !== 'deepJudge' ? id : of?.review ? 'reviewSteps' : 'nextSteps';
  const { username: _, review: __, ...data } = of ?? { username: '', review: false, ...PLACEHOLDERS, skills: steps === 'reviewSteps' ? PLACEHOLDERS.skills : '' };
  return assemble({
    judge: id === 'deepJudge' ? slot : other('deepJudge'),
    steps: id === steps ? slot : other(steps),
    me: of ? `@${of.username}` : '@{username}',
    ...data,
  });
}

/** Where a checkout's data goes, when the dialog was not opened from a row. */
const PLACEHOLDERS: DeepData = {
  subject: PR_SUBJECT,
  where: ': ‹the path of the checkout, and its machine when it is an ssh host›',
  checkout: '‹its branch, its local HEAD, the PR head on GitHub, its uncommitted files›',
  terminals: '‹how long the terminals have been printing and when I last looked at them, then the last lines of every tmux terminal open in the checkout›',
  artifacts: '‹the fresh artifacts attached to the checkout›',
  pr: '‹the pull request, as the haiku judge was shown it›',
  checklist: '‹the checklist of this checkout: the default items, then the added ones, each ticked or not, and by whom›',
  skills: '‹the Claude Code skills and commands on the checkout\'s machine and in its repository, each with its description›',
};

/** Ask opus, from inside `clone`. Answers from the cache when this exact question was asked before. */
export async function deepJudge(key: string, ai: AiVerdict, clone: Clone, username: string, progress: Progress, history: string, review: boolean, activity: string): Promise<DeepVerdict> {
  const cached = readCacheEntry(key);
  if (cached?.checklist) return { statusText: cached.statusText, statusClass: cached.statusClass, ...cached.checklist, at: Date.parse(cached.timestamp ?? '') || 0 };
  const open = progress.checklist.filter((item) => !item.done).map((item) => item.title);
  const prompt = assemble({
    judge: prompts.fill('deepJudge', { username }), steps: prompts.fill(review ? 'reviewSteps' : 'nextSteps', { username }), me: `@${username}`, ...await deepData(ai, clone, progress, history, review, activity),
  });
  const limit = limits.of('deepJudge');
  const answer = await askWithin(prompt, async (asked) => {
    const raw = await askClaude({
      model: models.of('deepJudge'), prompt: asked, checkout: clone.path, flags: fences(open), timeout: DEEP_TIMEOUT, reason: `in-depth judgement in ${clone.path}`,
    });
    const reply = JSON.parse(raw);
    const found = reply.structured_output as DeepVerdict | undefined;
    // The CLI validates against answerSchema(). This is for the reply that has no answer at all.
    if (reply.is_error || !found || !Array.isArray(found.done)) {
      throw new Error(`in-depth judge gave no usable answer in ${clone.path}: ${String(reply.result ?? raw).slice(0, 500)}`);
    }
    return found;
  }, (found) => overLimit([
    ['statusText', found.statusText],
    ['detail', found.detail],
    ...found.add.map((title, n): [string, string] => [`add[${n}]`, title]),
  ], limit), `in-depth judgement in ${clone.path}`);
  const verdict: DeepVerdict = { statusText: answer.statusText, statusClass: answer.statusClass, done: answer.done, add: answer.add, detail: answer.detail, at: Date.now() };
  writeCacheEntry(key, { statusText: verdict.statusText, statusClass: verdict.statusClass, checklist: { done: verdict.done, add: verdict.add, detail: verdict.detail }, timestamp: new Date(verdict.at).toISOString() });
  return verdict;
}
