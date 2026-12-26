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
import { createHash, randomUUID } from 'node:crypto';
import { askClaude, askWithin, forgetSession, overLimit } from './claude.ts';
import { lineDiff } from '../lib/line-diff.ts';
import { DEFAULT_LIMIT, limits } from './limits.ts';
import { hashPrompt, readCacheEntry, readDeepVerdict, writeCacheEntry, writeDeepVerdict } from './ai-cache.ts';
import { guarded, prompts } from './prompts.ts';
import { models } from './models.ts';
import { rememberSent, sentSubject } from './sent-prompts.ts';
import { terminalLogs } from './tmux.ts';
import { logLines } from './cooperation.ts';
import { runIn } from '../lib/helpers.ts';
import { artifactsForJudge } from './artifacts.ts';
import { parseCloneAddr, type AiVerdict, type Clone, type DashItem, type StatusClass, TODO_VERBS, type TodoChange } from '../../shared/types.ts';

/** An opus run that reads a repository takes minutes, not seconds. */
const DEEP_TIMEOUT = 10 * 60 * 1000;
/** How many changes one answer may make to a checklist: enough to compose a list of steps at once. */
const CHANGES = 8;

/** The answer's shape: the status, the checklist's changes in the verbs an agent's `scripts/todo` has, and the detail. */
function answerSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['statusText', 'statusClass', 'todo', 'detail'],
    properties: {
      statusText: { type: 'string' },
      statusClass: { type: 'string', enum: ['good', 'bad'] },
      todo: {
        type: 'array', maxItems: CHANGES,
        items: { type: 'object', additionalProperties: false, required: ['verb', 'item', 'to'], properties: { verb: { type: 'string', enum: [...TODO_VERBS] }, item: { type: 'string' }, to: { type: 'string' } } },
      },
      detail: { type: 'string' },
    },
  };
}

/** How the opus answer is held to its shape — said in the dialog, because unlike the haiku prompts' "You are a JSON API" it is nowhere in the prompt. */
export const DEEP_FORMAT = `The answer's shape is not in this prompt. The claude CLI is run with the JSON schema below and rejects any other reply. "done", "rename" and "remove" take only the checklist's open items, word for word.\n\n${JSON.stringify(answerSchema(), null, 2)}`;

const FENCES = [
  '--restricted', '--tools', 'Read,Grep,Glob',
  '--json-schema', JSON.stringify(answerSchema()),
];

/**
 * The parts of the picture that change between runs, as their headings in it.
 * A resumed run is sent only these, and only as patches to what the judge saw
 * last; the rest of the prompt is its frame, and a change there (an edited
 * prompt, another subject) starts a fresh session.
 */
const LIVE_PARTS = {
  checklist: 'My checklist', checkout: 'The checkout', terminals: 'Terminals open in the checkout',
  cooperation: 'Cooperation log', artifacts: 'Artifacts attached to the checkout', pr: 'The pull request',
} as const;
type LivePart = keyof typeof LIVE_PARTS;
/** A judge's session in a checkout: what it was last shown, and when. */
interface Session { id: string; frame: string; parts: Record<LivePart, string> }
/** By clone address. Not kept over a restart: the first run after one starts fresh. */
const sessions = new Map<string, Session>();
/** Under twin-servers every run is a fresh one, as before: a new session id each time would miss the host proxy's cache. */
const SESSIONS = process.env.TWIN_SERVERS !== 'true';

/**
 * What a resumed judge is sent: each live part that changed, as a patch to the
 * text it saw last (or whole, where a patch would be longer). The cooperation
 * log is already only its new lines.
 */
function patches(was: Record<LivePart, string>, now: Record<LivePart, string>): string {
  const changed = (Object.keys(LIVE_PARTS) as LivePart[]).filter((part) => was[part] !== now[part] && !(part === 'cooperation' && now[part] === '(nothing new)'));
  const body = changed.map((part) => {
    if (part === 'cooperation') return `## ${LIVE_PARTS[part]}: new lines\n\n${now[part]}`;
    const diff = lineDiff(was[part], now[part]);
    const patch = diff?.map((line) => (line.kind === '@' ? `@@ ${line.text} unchanged lines @@` : `${line.kind}${line.text}`)).join('\n');
    return patch !== undefined && patch.length < now[part].length
      ? `## ${LIVE_PARTS[part]}: patch (" " unchanged, "-" gone, "+" new)\n\n${patch}`
      : `## ${LIVE_PARTS[part]}: as it stands now\n\n${now[part]}`;
  });
  return `# What changed since your last answer

The same checkout, a little later. Below is every part of the picture that
changed, as a patch to what you saw or whole; every part not here is as it
was. Judge again, by the same rules, and answer in the same shape. Your earlier
changes to the checklist are in it already.

${body.length ? body.join('\n\n') : 'Nothing in it changed; only time passed.'}
`;
}

/** What the in-depth judge said about one PR. */
export interface DeepVerdict {
  statusText: string;
  statusClass: StatusClass;
  /** Its changes to the checklist, in the verbs an agent's `scripts/todo` has. */
  todo: TodoChange[];
  /** What exactly to do for the first item still open after `todo`. */
  detail: string;
  /** When opus gave this answer, in ms — not when it was read back from the cache: a status an agent wrote since is newer than it. */
  at: number;
}

/** One item of a subject's checklist, who ticked it (me, the judge, or nobody yet), and who added it (me, an AI, or nobody: a default item). */
export interface ChecklistItem {
  title: string;
  done: 'me' | 'judge' | null;
  added: 'me' | 'judge' | null;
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
 * show either: a terminal someone is working in changes every second. They are
 * read when a judgement runs; what makes one run is the PR or the checkout
 * moving, or the terminals printing news (github-service.ts onActivity, which
 * counts it into `stamp`). The artifacts the same way: an agent attaches one
 * when it stops, and by then the checkout has moved.
 */
export function deepKey(item: DashItem, ai: AiVerdict, clone: Clone, stamp: string, review: boolean): string {
  return createHash('md5').update(JSON.stringify([
    // The number is the fixed wording's: raise it when assemble() changes what is asked, or old answers stay.
    'deep/9', stamp, item.html_url, ai.headRefOid, ai.lastCommentAt, ai.ci,
    clone.path, clone.currentBranch, clone.localHead, clone.dirty,
    ...(clone.dirty ? [clone.lastEditAt, [...clone.changedFiles].sort()] : []),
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
  /** The cooperation log's lines since the last judgement. */
  cooperation: string;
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
function assemble({ subject, where, judge, steps, checkout, terminals, cooperation, artifacts, pr, checklist, skills, me }: Parts): string {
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

You keep this list. "todo" is your changes to it, at most ${CHANGES}, in the same
four verbs the agents in this checkout use (\`scripts/todo\` of the dashboard's
skill), each as {verb, item, to}:
- done: an open item the checkout, its terminals, its artifacts or the pull
  request show was carried out. Never one you are unsure of: I tick it myself then.
- add: a milestone this pull request needs and the list lacks, an order to me
  of at most 8 words that starts with a verb. Never one the list already has,
  in any wording, and never a question, a reply or a single file or command:
  those go in "detail". "to" is the open item it goes before; '' puts it at the end.
- rename: an open item whose wording no longer fits the work; "to" is the new wording.
- remove: an open item that no longer applies, or one an agent added that is
  not a milestone (see the checklist's rules on keeping it tidy).
- "item" is an open item word for word as it stands above (for add, the new
  item); "to" is '' for done and remove.
- Change only what the evidence calls for: most of the time, nothing.
- An item I added you only mark done: never remove or rename it.
- One I reworded stands unless it is done or plainly no longer applies.
- One an agent added or reworded is like your own.
- "detail": what exactly I do now for the first item still open once your
  changes are made: the file, the person, the command, and what you found that
  it should look at. At most ${limits.of('deepJudge')} characters. With no item open, say what is left, if anything.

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
decide whether that work is expected or stuck.
- Long work that is still moving is expected, and is never a step: a database
  operation, a migration, a data backfill, a long build or test suite, a deploy.
- Suggest checking a terminal only when it looks stuck: the same lines over and
  over, retries in a loop, no progress for a long time, a script hung on a
  prompt, a lock or the network.

# Cooperation log

What the agents working in this checkout wrote into their shared log since you
last looked, oldest first: what they are doing, and every change they made to
the checklist ("TODO add: …", "TODO done: …").

${cooperation}

# Artifacts attached to the checkout

What the agents working in this checkout chose to report, newest first, each with
the commit and the uncommitted state it describes. An artifact about an older
commit than the local HEAD may be out of date.

${artifacts}
${skills ? `
# Skills and commands on the checkout's machine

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
export interface DeepData { subject: string; where: string; checkout: string; terminals: string; cooperation: string; artifacts: string; pr: string; checklist: string; skills: string }

/** Lines a cooperation log shows the judge before the first judgement, and at most ever: the log of a long day is long. */
const LOG_FIRST = 20, LOG_MOST = 200;

/**
 * The log's lines written since `since` (ms; 0: never judged): each starts
 * "YYYY-MM-DD HH:MM", the clock of the checkout's machine, read as this one's.
 * The minute `since` falls in is included: a line is sooner repeated than lost.
 */
function newSince(lines: string[], since: number): string[] {
  if (!since) return lines.slice(-LOG_FIRST);
  const from = new Date(since);
  from.setSeconds(0, 0);
  return lines.filter((line) => {
    const at = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)/.exec(line);
    return !at || new Date(+at[1]!, +at[2]! - 1, +at[3]!, +at[4]!, +at[5]!) >= from;
  }).slice(-LOG_MOST);
}

/** The checklist a prompt text starts every checkout with: its `- [ ] item` lines, in order. */
export function defaultChecklist(text: string): string[] {
  return [...text.matchAll(/^- \[ \] (.+)$/gm)].map((match) => match[1]!.trim());
}

/** What checklistText puts behind a title. */
const NOTES = / \((?:(?:I added it|an AI added it|I ticked it|you found it done)(?:, )?)+\)$/;

/** The checklist as the judge reads it: one line per item, ticked or not and by whom, and who added it. */
function checklistText(items: ChecklistItem[]): string {
  if (!items.length) return '(empty)';
  const notes = (item: ChecklistItem): string[] => [
    item.added === 'me' ? 'I added it' : item.added === 'judge' ? 'an AI added it' : '',
    item.done === 'me' ? 'I ticked it' : item.done === 'judge' ? 'you found it done' : '',
  ].filter(Boolean);
  return items.map((item) => `- [${item.done ? 'x' : ' '}] ${item.title}${notes(item).length ? ` (${notes(item).join(', ')})` : ''}`).join('\n');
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
export async function deepData(ai: AiVerdict, clone: Clone, progress: Progress, review: boolean, activity: string, since: number): Promise<DeepData> {
  const { host, path } = parseCloneAddr(clone.path);
  const [logs, artifacts, said] = [await terminalLogs(clone.path), await artifactsForJudge(clone.path), await logLines(clone.path)];
  const cooperation = newSince(said, since).join('\n') || '(nothing new)';
  // How long they have been at work, and since when I have not looked (github-service.ts activityOf), above what they show.
  const terminals = logs && `${activity}\n\n${logs}`;
  const skills = review && ai.prContext ? (await skillsAt(clone.path)) || '(none)' : '';
  const where = `${host ? ` on the machine ${host}` : ''}: ${path}`;
  const dirty = `Uncommitted changes: ${clone.dirty ? clone.changedFiles.join(', ') : 'none'}`;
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
      cooperation,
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
    cooperation,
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
  cooperation: '‹the lines the agents wrote into the checkout\'s cooperation log since the last judgement›',
  checklist: '‹the checklist of this checkout: the default items, then the added ones, each ticked or not, and by whom›',
  skills: '‹the Claude Code skills and commands on the checkout\'s machine and in its repository, each with its description›',
};

/** Ask opus, from inside `clone`, about `subject` (deepSubject). Answers from the cache when this exact question was asked before. */
export async function deepJudge(subject: string, key: string, ai: AiVerdict, clone: Clone, username: string, progress: Progress, review: boolean, activity: string, since: number): Promise<DeepVerdict> {
  const cached = readDeepVerdict(subject, clone.path, key) ?? readCacheEntry(key);
  if (cached?.checklist) return { statusText: cached.statusText, statusClass: cached.statusClass, ...cached.checklist, at: Date.parse(cached.timestamp ?? '') || 0 };
  const parts: Parts = {
    judge: prompts.fill('deepJudge', { username }), steps: prompts.fill(review ? 'reviewSteps' : 'nextSteps', { username }), me: `@${username}`, ...await deepData(ai, clone, progress, review, activity, since),
  };
  const live = Object.fromEntries((Object.keys(LIVE_PARTS) as LivePart[]).map((part) => [part, parts[part]])) as Record<LivePart, string>;
  const frame = assemble({ ...parts, ...Object.fromEntries(Object.keys(LIVE_PARTS).map((part) => [part, ''])) });
  // The full picture first; then only patches to it, for as long as the frame around them stays the same.
  const last = SESSIONS ? sessions.get(clone.path) : undefined;
  const resume = last !== undefined && last.frame === frame;
  sessions.delete(clone.path);
  if (last && !resume) void forgetSession(clone.path, last.id).catch((err: Error) => console.error(`judge session in ${clone.path}:`, err.message));
  const session = resume ? last.id : randomUUID();
  let started = resume;
  const prompt = resume ? patches(last.parts, live) : assemble(parts);
  const limit = limits.of('deepJudge');
  const answer = await askWithin(prompt, async (asked) => {
    const flags = !SESSIONS ? [...FENCES, '--no-session-persistence'] : [...FENCES, ...(started ? ['--resume', session] : ['--session-id', session])];
    // A retry for length within the session: it has the prompt already, so only what went wrong.
    const said = SESSIONS && started && asked !== prompt ? asked.slice(prompt.length).trim() : asked;
    started = true;
    const reply = await askClaude({
      model: models.of('deepJudge'), prompt: said, checkout: clone.path, flags, timeout: DEEP_TIMEOUT, reason: `in-depth judgement in ${clone.path}${resume ? ' (patches)' : ''}`,
    });
    const found = reply.structured_output as DeepVerdict | undefined;
    // The CLI validates against answerSchema(). This is for the reply that has no answer at all.
    if (!found || !Array.isArray(found.todo)) {
      throw new Error(`in-depth judge gave no usable answer in ${clone.path}: ${String(reply.result).slice(0, 500)}`);
    }
    return found;
  }, (found) => overLimit([
    ['statusText', found.statusText],
    ['detail', found.detail],
    ...found.todo.map((change, n): [string, string] => [`todo[${n}]`, `${change.item} ${change.to}`]),
  ], limit), `in-depth judgement in ${clone.path}`).catch((err: Error) => {
    // A session whose run failed is not gone on with: the next run starts fresh.
    if (SESSIONS) void forgetSession(clone.path, session).catch((gone: Error) => console.error(`judge session in ${clone.path}:`, gone.message));
    throw err;
  });
  if (SESSIONS) sessions.set(clone.path, { id: session, frame, parts: live });
  // The whole picture, even when only patches to it went: a `bad` reads it without the session.
  rememberSent(sentSubject.deep(subject), assemble(parts), [`[${answer.statusClass}] ${answer.statusText}`, ...answer.todo.map((change) => `${change.verb} ${change.item}${change.to ? ` → ${change.to}` : ''}`), answer.detail].join('\n'));
  // The list it read has notes behind the titles, and it copies them: the title alone names the item (202 changes were lost, 2026-12-25).
  const todo = answer.todo.map((change) => ({ ...change, item: change.item.replace(NOTES, '') }));
  const verdict: DeepVerdict = { statusText: answer.statusText, statusClass: answer.statusClass, todo, detail: answer.detail, at: Date.now() };
  writeDeepVerdict(subject, clone.path, key, { statusText: verdict.statusText, statusClass: verdict.statusClass, checklist: { todo: verdict.todo, detail: verdict.detail }, timestamp: new Date(verdict.at).toISOString() });
  return verdict;
}

/** What the stall check said about a checkout whose terminals went on too long without a decision, or stood still. */
export interface StallVerdict {
  stalled: boolean;
  status: string;
  nextStep: string;
  /** When it was given, in ms. */
  at: number;
}

const STALL_FENCES = [
  '--restricted', '--tools', 'Read,Grep,Glob',
  '--json-schema', JSON.stringify({
    type: 'object', additionalProperties: false, required: ['stalled', 'status', 'nextStep'],
    properties: { stalled: { type: 'boolean' }, status: { type: 'string' }, nextStep: { type: 'string' } },
  }),
];

/**
 * The stall check: a checkout WITH terminals gets this and nothing more (the
 * in-depth judge is for the ones without). Asked when an agent's turn there
 * ended, as its hooks tell, with no decision of mine pending
 * (github-service.ts checkEndedTurns). The
 * same fences as the judge: read-only, and the answer held to its shape.
 */
export async function stallCheck(subject: string, ai: AiVerdict, clone: Clone, progress: Progress, activity: string, since: number): Promise<StallVerdict> {
  const data = await deepData(ai, clone, progress, false, activity, since);
  const limit = limits.of('deepJudge');
  const prompt = `You are inside a checkout of ${data.subject}${data.where}
You can read any file in it. You cannot change anything and cannot run commands.

AI agents work in the terminals of this checkout. One of them just ended its
turn without asking me, the person they work for, for a decision (what it is
named below, under the terminals). Decide whether the work here has stalled:
- an agent stopped and waits on me without having asked,
- a script hangs on a prompt,
- the same lines repeat,
- a loop of retries,
- an error nobody acts on,
- or a turn that ended without finishing the checklist's open item.

An AI agent whose turn or session has ended, sitting at its prompt or gone back
to the shell, with no decision asked of me, has stalled: its work waits on me to
move on.

- Long work that is still moving (a build, a test suite, a migration, a deploy)
  has not stalled.
- A plain shell with nothing running and nothing left open on the checklist has
  not stalled either.
- An agent that ended its turn waiting on something I told it to wait for
  (reviews, an approval, a timer), with the background task that watches for it
  still running (its screen says shells or tasks are still running), has not
  stalled, whatever else is open: red CI or open checklist items go in "status"
  and "nextStep", but "stalled" stays false.

Answer:
- "stalled": true only when the work needs me to move on.
- "status": where the work stands, in a few words, what matters most first.
- "nextStep": the one concrete thing I do next, in a few words, from the
  checklist's first open item and what you found: the terminal, the file, the
  command. '' when nothing is mine to do. Never a commit, a push or a merge:
  I decide those myself, and uncommitted work is not a stall.
Each at most ${limit} characters, a hard limit: an answer over it is thrown away.

# My checklist

${data.checklist}

# The checkout

${data.checkout}

# Terminals open in the checkout

${data.terminals}

# Cooperation log

${data.cooperation}

# Artifacts attached to the checkout

${data.artifacts}

# The pull request

${data.pr}
`;
  const key = `stall-${hashPrompt(prompt)}`;
  const cached = readCacheEntry(key);
  if (cached?.stall) return { stalled: cached.stall.stalled, status: cached.statusText, nextStep: cached.stall.nextStep, at: Date.parse(cached.timestamp ?? '') || 0 };
  const answer = await askWithin(prompt, async (asked) => {
    const reply = await askClaude({
      // Its own setting, not the in-depth judge's: a false "Stalled" on haiku sent the user to a checkout that was fine (2026-12-15).
      model: models.of('stallCheck'), prompt: asked, checkout: clone.path, flags: [...STALL_FENCES, '--no-session-persistence'], timeout: DEEP_TIMEOUT, reason: `stall check in ${clone.path}`,
    });
    const found = reply.structured_output as Omit<StallVerdict, 'at'> | undefined;
    if (!found || typeof found.stalled !== 'boolean') throw new Error(`stall check gave no usable answer in ${clone.path}: ${String(reply.result).slice(0, 500)}`);
    return found;
  }, (found) => overLimit([['status', found.status], ['nextStep', found.nextStep]], limit), `stall check in ${clone.path}`, { shorten: true });
  rememberSent(sentSubject.deep(subject), prompt, `[${answer.stalled ? 'stalled' : 'moving'}] ${answer.status}\n${answer.nextStep}`);
  const verdict: StallVerdict = { stalled: answer.stalled, status: answer.status, nextStep: answer.nextStep, at: Date.now() };
  writeCacheEntry(key, { statusText: verdict.status, statusClass: verdict.stalled ? 'bad' : 'good', stall: { stalled: verdict.stalled, nextStep: verdict.nextStep }, timestamp: new Date(verdict.at).toISOString() });
  return verdict;
}
