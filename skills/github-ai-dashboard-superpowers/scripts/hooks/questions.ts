// Internal question registration, exact response parsing and answer publication.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { askJson } from './claude.ts';
import { chainOf, demand, heard, takeTimeout, type Chain } from './chain.ts';
import { judgePrompt } from './checks.ts';
import { readCheck } from './rules.ts';

type Where = { dir: string; terminalId: string };
type Thread = { title: string; file?: string };
/** What the user asked to be done, and how it stands, in a few words each. `asked`: when the user asked for it, its place in the list. `at`: when its status was last written.
 * `words`: the whole message it was asked in, which the dashboard shows under the mouse and gives to copy (the user, 2026-12-25). */
export type Task = { text: string; status: string; asked: number; at: number; words?: string };
export type Question = { id: string; text: string; at: number; thread?: Thread; notice?: string };
/** `reading`: the user's whole message, on the list while the hook process `pid` has a model find the questions in it. */
type Registered = { text: string; at: number; typed?: number; id?: string; answeredBy?: string | null; reading?: true; pid?: number };
/** The start hook's timeout (skill-install.ts): its process id may be another program's after it. */
const READING_MS = 240_000;
/** Its hook still runs, and gives the agent the message itself. One that died (the user pressed Esc) left the message unanswered: a question as it stands. */
function beingRead({ reading, pid, at }: Registered): boolean {
  if (!reading || !pid || Date.now() - at >= READING_MS) return false;
  try { return process.kill(pid, 0); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; return false; }
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 24);
const read = (path: string) => existsSync(path) ? readFileSync(path, 'utf8') : '';
const folders = (path: string) => existsSync(path) ? readdirSync(path).sort() : [];
const fields = (text: string) => Object.fromEntries(text.split('\n').filter(line => line.includes('=')).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
const storeOf = (where: Where) => join(where.dir, 'artifacts');
const listPath = (where: Where) => join(where.dir, 'questions', where.terminalId + '.json');
const stored = (where: Where): { questions: Registered[]; tasks?: Task[] } => JSON.parse(read(listPath(where)) || '{"questions":[]}');
const listed = (where: Where): Registered[] => stored(where).questions;
/** The dashboard shows the list as it is written (server/data/artifacts.ts). */
function list(where: Where, questions: Registered[], tasks = stored(where).tasks): void {
  const path = listPath(where);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = path + '.' + process.pid;
  writeFileSync(temporary, JSON.stringify({ questions, tasks }));
  renameSync(temporary, path);
}

/** Ends an answer (the user, 2026-12-24). An empty line stands before it: right under a text, Markdown makes that text a heading. */
const DELIMITER = '---------------------------------------';
/** How a question's line begins, and a task's that is over (the user, 2026-12-25). */
export const LINE_START = '(?:Q|Done|Cancelled): ';
/** Where a question, a task's line or a delimiter begins: the answer before it is over. */
export const breaks = (text: string): number[] => [...text.matchAll(new RegExp(`^(?:${LINE_START}|${DELIMITER}[ \\t]*$)`, 'gm'))].map(({ index }) => index);

export function responseFormat(questions: Question[]): string {
  if (!questions.length) return '';
  return 'Copy each question byte for byte (spelling, punctuation, line breaks).\n\n'
    + questions.map(q => `Q: ${q.text}\nA: <your answer>\n\n${DELIMITER}`).join('\n\n');
}

/** The status of a task the agent has not written about yet. */
const NOT_STARTED = 'not started';
/** Done, or cancelled: the agent hears of it no more. */
const closed = ({ status }: Task): boolean => /^(done|cancelled)\b/i.test(status);
export const openTasks = (where: Where): Task[] => (stored(where).tasks ?? []).filter((task) => !closed(task));

/** The open tasks, each as the line that closes it. The words are the user's pick, 2026-12-24. */
export function taskFormat(tasks: Task[]): string {
  if (!tasks.length) return '';
  return `Finished one of these? Let the user know, repeat its line byte for byte:\n${tasks.map((task) => `Done: ${task.text}`).join('\n')}\nThe user called one off? Start its line with \`Cancelled:\` instead.`;
}

/** Takes the agent's `Done: <task>` and `Cancelled: <task>` lines in, a message replayed from the transcript included: an older status never replaces a newer one.
 * `fresh`: the message is new, so a task nobody registered goes on the list if it is done. */
function takeStatuses(where: Where, text: string, at: number, fresh: boolean): void {
  const { questions, tasks = [] } = stored(where);
  let changed = false;
  for (const [, word = '', line = ''] of text.matchAll(/^(Done|Cancelled): (.+)$/gm)) {
    const status = word.toLowerCase(), named = line.trim();
    const task = tasks.findLast((one) => one.text === named);
    if (fresh && !task && named && status === 'done') {
      tasks.push({ text: named, status, asked: at, at });
      changed = true;
    }
    if (!task || status === task.status || at <= task.at) continue;
    Object.assign(task, { status, at });
    changed = true;
  }
  if (changed) list(where, questions, tasks);
}

/** The questions and the tasks in the user's words. */
const judged = (text: string) => askJson(judgePrompt('unanswered', readCheck('unanswered').says, text), 'Identify verbatim questions in the user message.', 'start questions', { retryTimeout: false });

/** The list with the tasks asked for at `at`, in the message `words`. The closed ones stay (the user, 2026-12-24); asked for again, a task is a new one, unless it was closed since `at`, while the model read the message. */
function withAsked(where: Where, asked: unknown, at: number, words: string): Task[] {
  const said = words.trim();
  const known = stored(where).tasks ?? [];
  const texts = Array.isArray(asked) ? asked.filter((task): task is string => typeof task === 'string' && !!task.trim()).map((task) => task.replace(/\s+/g, ' ').trim()) : [];
  return [...known, ...[...new Set(texts)].filter((text) => !known.some((one) => one.text === text && (!closed(one) || one.at > at))).map((text) => ({ text, status: NOT_STARTED, asked: at, at, words: said }))];
}

/** The tasks in what the user wrote in a chat of the dashboard: their question there is registered with the chat itself. */
export async function registerTasks(where: Where, text: string): Promise<void> {
  const at = Date.now(), { tasks } = await judged(text);
  list(where, listed(where), withAsked(where, tasks, at, text));
}

export async function registerPrompt(where: Where, text: string): Promise<Question[]> {
  const at = Date.now();
  const idOf = (text: string, index: number) => 'prompt-' + digest(JSON.stringify([at, process.pid, index, text]));
  // Before the model, which takes seconds: Esc kills this hook, and the message must not be lost. No page shows it (unanswered in artifacts.ts).
  const reading = idOf(text, -1);
  // Stopped with Esc and sent again with more to it: the first try is no question of its own (2026-12-24).
  const before = listed(where).filter(q => !(q.reading && !beingRead(q) && text.trim().startsWith(q.text.trim())));
  list(where, [...before, { text, at, id: reading, reading: true, pid: process.pid }]);
  const result = await judged(text).catch((error: unknown) => {
    console.error('Question extraction failed. Using the original message.', error);
    return null;
  });
  const found = result?.found;
  // A failed extraction must never substitute corrected wording for the user's bytes.
  const exact = Array.isArray(found) && found.every(q => typeof q === 'string' && q.trim() && text.includes(q));
  const questions = (exact ? found : [text]).map((text: string, index: number) => ({ text, at, id: idOf(text, index) }));
  list(where, [...listed(where).filter(q => q.id !== reading), ...questions], withAsked(where, result?.tasks, at, text));
  return questions;
}

function terminalArtifacts(where: Where) {
  const store = storeOf(where);
  return folders(store).flatMap(id => {
    const folder = join(store, id), meta = fields(read(join(folder, 'meta')));
    return (meta.terminal_id ?? '') === where.terminalId ? [{ id, folder, meta }] : [];
  });
}

/** Whether an answer names one of its decision's options; words of the user's own do not. */
function isPick(folder: string, answer: string): boolean {
  const { options = [] } = JSON.parse(read(join(folder, 'ask'))) as { options?: { key: string; name: string }[] };
  return options.some(o => answer === `${o.key}: ${o.name}` || answer.startsWith(`${o.key}: ${o.name} — `));
}

function registeredQuestions(where: Where, artifacts: ReturnType<typeof terminalArtifacts>): Question[] {
  const oldAnswers = artifacts.filter(a => a.meta.question && !a.meta.question_id);
  const legacyAnswer = (title: string, at: number) => oldAnswers.some(a => a.meta.question === title && Date.parse(a.meta.created ?? '') >= Math.floor(at / 1000) * 1000);
  const prompts = listed(where).flatMap((q, i) => {
    const at = q.typed ?? q.at;
    if (q.answeredBy || beingRead(q) || (!q.id && legacyAnswer(q.text.replace(/[\r\n]/g, ' '), at))) return [];
    return [{ text: q.text, at, id: q.id || 'legacy-' + digest(JSON.stringify([i, at, q.text])) }];
  });
  const dashboard = artifacts.flatMap(({ id, folder, meta }): Question[] => {
    const replies: Question[] = folders(join(folder, 'followups')).flatMap(name => {
      if (!/^\d+(?:-\d+)?\.md$/.test(name) || !(meta.question || existsSync(join(folder, 'ask')))) return [];
      const path = join(folder, 'followups', name);
      const at = Number(name.split(/[.-]/)[0]);
      const legacy = /^\d+\.md$/.test(name);
      if (legacy && legacyAnswer(meta.question!, at + 1000)) return [];
      // One answer covers all that was said on a decision: a command of `report` gives it, and marks what it covered.
      if (!meta.question && existsSync(path + '.told') && (existsSync(path + '.covered') || existsSync(join(folder, 'held')) || existsSync(join(folder, 'promised')))) return [];
      const text = legacy ? read(path).replace(/\n$/, '') : read(path);
      return [{ id: `reply-${id}-${name.slice(0, -3)}`, text, at, thread: meta.question ? { title: meta.question, file: meta.file } : { title: meta.title! }, notice: path + '.told' }];
    });
    const questionFile = join(folder, 'chat-question');
    const answerFile = join(folder, 'answer');
    if (!existsSync(answerFile) || !existsSync(join(folder, 'ask'))) return replies;
    const answer = read(answerFile);
    const picked = isPick(folder, answer);
    const text = existsSync(questionFile) ? read(questionFile) : picked ? '' : answer;
    const at = statSync(answerFile).mtimeMs;
    if (text.trim() && (existsSync(questionFile) || !legacyAnswer(text.replace(/[\r\n]/g, ' '), at))) {
      replies.push({ id: `chat-${id}`, text, at, notice: questionFile + '.told' });
    }
    return replies;
  });
  return [...prompts, ...dashboard].filter(q => q.text.trim()).sort((a,b) => a.at - b.at);
}

export function pendingQuestions(where: Where): Question[] {
  const artifacts = terminalArtifacts(where);
  const answered = new Set(artifacts.map(a => a.meta.question_id));
  return registeredQuestions(where, artifacts).filter(q => !answered.has(q.id));
}

/** What each question was answered with, and when, by its id. */
type Published = Map<string | undefined, { source: string | undefined; at: number }>;

/** Match complete Q lines against registered bytes, including multiline questions. */
export function responses(text: string, questions: Question[], published: Published = new Map()): { question: Question; answer: string }[] {
  const remaining = [...questions];
  const starts = breaks(text);
  const parsed: { question: Question; answer: string }[] = [];
  let usedThrough = 0;
  for (const start of starts) {
    if (start < usedThrough) continue;
    const asked = remaining.filter(q => text.startsWith(`Q: ${q.text}\nA: `, start));
    if (!asked.length) continue;
    const body = start + asked[0]!.text.length + 7;
    const end = starts.find(next => next >= body) ?? text.length;
    const answer = text.slice(body, end).trim();
    usedThrough = end;
    const open = asked.find(q => !published.has(q.id));
    // A message read again, line by line and then from the transcript: its answer belongs to the question it answered before.
    // One answered before the open one was asked is another message's: the same question asked twice, with the same answer, was refused for ever.
    const before = asked.find(q => { const was = published.get(q.id); return was?.source === digest(answer) && (!open || was.at >= open.at); });
    const question = before ?? open;
    if (question && answer && answer !== '<your answer>') {
      remaining.splice(remaining.indexOf(question), 1);
      parsed.push({ question, answer });
    }
  }
  return parsed;
}

type Terminal = Where & { name: string };

/** Publish completed replies from assistant messages in order, including messages followed by a tool call. */
export function publishTranscriptAnswers(where: Terminal, cwd: string, transcript: string, final?: string): Question[] {
  const artifacts = terminalArtifacts(where);
  const questions = registeredQuestions(where, artifacts);
  const published = sources(artifacts);
  // A reply still on its way to the agent is not asked of it.
  const pending = () => questions.filter(q => !published.has(q.id) && (!q.notice || existsSync(q.notice)));
  if (!pending().length && !openTasks(where).length) return [];
  const message = (text: string, at: number, fresh = false) => {
    takeStatuses(where, text, at, fresh);
    for (const [id, source] of publishAnswers(where, cwd, text, questions.filter(q => q.at <= at), at, published)) published.set(id, { source, at });
  };
  for (const line of read(transcript).split('\n')) {
    if (!new RegExp(LINE_START).test(line)) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; } // The transcript may still be receiving this line.
    if (entry.type !== 'assistant' || !Array.isArray(entry.message?.content)) continue;
    const text = entry.message.content.filter((part: { type: string }) => part.type === 'text').map((part: { text: string }) => part.text).join('\n');
    message(text, Date.parse(entry.timestamp));
  }
  // Stop may supply the final message before it appears in the transcript.
  if (final !== undefined) message(final, Date.now(), true);
  return pending();
}

function publishAnswers(where: Terminal, cwd: string, text: string, questions: Question[], at: number, published: Published): Map<string, string> {
  const done = new Map<string, string>();
  for (const { question, answer } of responses(text, questions, published)) {
    done.set(question.id, digest(answer));
    if (!published.has(question.id)) publishAnswer(where, cwd, question, answer, at, digest(answer));
  }
  return done;
}

const sources = (artifacts: ReturnType<typeof terminalArtifacts>): Published => new Map(artifacts.map(a => [a.meta.question_id, { source: a.meta.answer_source, at: Date.parse(a.meta.created ?? '') }]));

/** The complete answers and statuses of a message still being written (message.ts). */
export function publishMessage(where: Terminal, cwd: string, text: string, at: number): void {
  takeStatuses(where, text, at, true);
  const artifacts = terminalArtifacts(where);
  publishAnswers(where, cwd, text, registeredQuestions(where, artifacts).filter(q => q.at <= at), at, sources(artifacts));
}

export function publishAnswer(where: Terminal, cwd: string, question: Question, answer: string, at = Date.now(), source = ''): void {
  const created = new Date(at).toISOString();
  // Two hooks reading one message at once, line by line and at the stop, publish one folder: its name is the question's alone.
  const key = BigInt(`0x${digest(`${where.terminalId}/${question.id}`)}`);
  const asked = new Date(question.at).toISOString();
  const id = asked.replace(/[-:]/g, '').replace('T', '-').slice(0, 15) + '-' + asked.slice(20, 23) + key;
  const title = question.thread?.title ?? question.text.replace(/[\r\n]/g, ' ');
  const file = question.thread?.file ?? terminalArtifacts(where).find(a => a.meta.question === title)?.meta.file ?? `q-${digest(title)}.md`;
  // A new project has no commit yet: `none`, as scripts/artifact writes it.
  const git = (args: string[]) => { const { status, stdout } = spawnSync('git', args, { cwd, encoding: 'utf8' }); return status === 0 ? stdout.trim() : 'none'; };
  const meta = { title, file, open: `file/${file}`, source: file, created, commit: git(['rev-parse', 'HEAD']),
    branch: git(['rev-parse', '--abbrev-ref', 'HEAD']), terminal: where.name, terminal_id: where.terminalId, question: title, question_id: question.id, answer_source: source };
  const draft = mkdtempSync(join(where.dir, 'answer-'));
  try {
    mkdirSync(join(draft, 'file'));
    writeFileSync(join(draft, 'file', file), answer + '\n');
    writeFileSync(join(draft, 'meta'), Object.entries(meta).map(([k,v]) => `${k}=${v}\n`).join(''));
    mkdirSync(storeOf(where), { recursive: true });
    const folder = join(storeOf(where), id);
    try { renameSync(draft, folder); }
    catch (error) { if (!existsSync(join(folder, 'meta'))) throw error; }
  } finally {
    rmSync(draft, { recursive: true, force: true });
  }
}

/** What an agent writes right now: a JSON line for every few lines of its message, each with the whole text so far of the answer it is at. The dashboard's open chats follow it (followWriting in server/data/artifacts.ts). */
export const writingFile = (where: Where) => join(where.dir, 'writing', `${where.terminalId}.jsonl`);
/** `part`: the runs of one message overlap, and a later line may carry an earlier text. */
export function showWriting(where: Terminal, text: string, at: number, from: { message: string; part: number }): void {
  const last = responses(text, registeredQuestions(where, terminalArtifacts(where)).filter(q => q.at <= at)).at(-1);
  if (!last) return;
  const path = writingFile(where);
  mkdirSync(dirname(path), { recursive: true });
  // Begun anew once in a while: a chat needs only what comes next.
  if (from.part === 1 && existsSync(path) && statSync(path).size > 1_000_000) writeFileSync(path, '');
  appendFileSync(path, JSON.stringify({ ...from, question: last.question.id, text: last.answer }) + '\n');
}

/** The question registered for the user's words on the held decision. */
export const heldId = ({ held }: Pick<Chain, 'held'>): string => held ? `chat-${basename(held.folder)}` : '';

const squeeze = (words: string): string => words.replace(/\s+/g, '');
/** What the dashboard typed for the user in this session, as Claude Code wrote it down: at a turn's start, or in the middle of one. */
function typedBefore(transcript: string): string[] {
  return read(transcript).split('\n').filter(line => line.includes('My answer on ') || line.includes('My reply on ')).flatMap(line => {
    let entry;
    try { entry = JSON.parse(line); } catch { return []; } // The transcript may still be receiving this line.
    const content = entry.type === 'user' ? entry.message?.content : entry.attachment?.type === 'queued_command' ? entry.attachment.prompt : '';
    return typeof content === 'string' ? [content] : (content ?? []).filter((part: { type: string }) => part.type === 'text').map((part: { text: string }) => part.text);
  });
}
/**
 * Called by notices.ts. The user's picks and replies reach the agent as their own message alone, typed by the dashboard
 * (tellAgent in github-service.ts), never in a hook's words: Claude Code's permission check does not take those for the
 * user's, and asks them again (the user, 2026-12-24). So a message sent is what tells an answer, `prompt` or one of
 * the `transcript` (on a busy machine the prompt's own hook ran out of its 30 s, 2026-12-24): it gets its `.told` file,
 * which takes it out of the dashboard's outbox, and the agent hears here what to do about it.
 */
export function takeUpdates(where: Where, prompt = '', transcript = ''): string {
  let all: Set<string> | undefined;
  // Read only when an answer waits for it.
  const sent = (words: string): boolean => (all ??= new Set([prompt, ...typedBefore(transcript)].map(squeeze))).has(squeeze(words));
  const picks = terminalArtifacts(where).flatMap(({ folder, meta }) => {
    if (!existsSync(join(folder, 'ask')) || !existsSync(join(folder, 'answer')) || existsSync(join(folder, 'answer.told'))) return [];
    const answer = read(join(folder, 'answer'));
    if (!sent(`My answer on "${meta.title}": ${answer}`)) return [];
    writeFileSync(join(folder, 'answer.told'), '');
    // The words typed with it are the same message.
    if (existsSync(join(folder, 'chat-question'))) writeFileSync(join(folder, 'chat-question.told'), '');
    return [{ folder, title: meta.title, pick: isPick(folder, answer) }];
  });
  const chain = chainOf(where.dir, where.terminalId);
  const wanted = heard(chain) ? demand(chain) : '';
  // Next to other work, a bare pick was overlooked and the decision asked again (2026-12-23).
  const closed = wanted ? [] : picks.filter(({ pick }) => pick).map(({ title }) => `"${title}" is closed: do what the user picked, and never ask it again or add to it. A new change is a new decision, without what they turned down.`);
  const asked = pendingQuestions(where).filter(q => picks.some(({ folder }) => q.id === `chat-${basename(folder)}`)
    || (q.thread && !existsSync(q.notice!) && sent(`My reply on "${q.thread.title}": ${q.text}`)));
  for (const q of asked) writeFileSync(q.notice!, '');
  // Words added to a decision its agent has not answered yet: part of the one answer it owes there.
  const open = chain.held ?? chain.promised;
  const added = asked.filter((q) => open && q.id.startsWith(`reply-${basename(open.folder)}-`));
  const adds = added.length ? `The user added this to "${open!.title}". Answer it together with what they wrote before, in the one answer your command carries.` : '';
  // Words on the held decision are answered with a command: it opens the decision again.
  const elsewhere = asked.filter(q => !added.includes(q) && (!wanted || q.id !== heldId(chain)));
  return [...closed, adds, picks.length || adds ? wanted : '', takeTimeout(where.dir, where.terminalId), responseFormat(elsewhere)].filter(Boolean).join('\n\n');
}
