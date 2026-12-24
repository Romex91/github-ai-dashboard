// Internal question registration, exact response parsing and answer publication.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { askJson } from './claude.ts';
import { chainOf, demand, heard, takeTimeout, type Chain } from './chain.ts';
import { judgePrompt } from './checks.ts';
import { readCheck } from './rules.ts';

type Where = { dir: string; terminalId: string };
type Thread = { title: string; file?: string };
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
const listed = (where: Where): Registered[] => JSON.parse(read(listPath(where)) || '{"questions":[]}').questions;
/** The dashboard shows the list as it is written (server/data/artifacts.ts). */
function list(where: Where, questions: Registered[]): void {
  const path = listPath(where);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = path + '.' + process.pid;
  writeFileSync(temporary, JSON.stringify({ questions }));
  renameSync(temporary, path);
}

export function responseFormat(questions: Question[]): string {
  if (!questions.length) return '';
  return 'Copy each question byte for byte (spelling, punctuation, line breaks).\n\n'
    + questions.map(q => `Q: ${q.text}\nA: <your answer>`).join('\n\n');
}

export async function registerPrompt(where: Where, text: string): Promise<Question[]> {
  const at = Date.now();
  const idOf = (text: string, index: number) => 'prompt-' + digest(JSON.stringify([at, process.pid, index, text]));
  // Before the model, which takes seconds: the user sees at once that their words arrived.
  const reading = idOf(text, -1);
  list(where, [...listed(where), { text, at, id: reading, reading: true, pid: process.pid }]);
  const rule = readCheck('unanswered');
  const result = await askJson(judgePrompt('unanswered', rule.says, text), 'Identify verbatim questions in the user message.', 'start questions', { retryTimeout: false })
    .catch((error: unknown) => {
      console.error('Question extraction failed. Using the original message.', error);
      return null;
    });
  const found = result?.found;
  // A failed extraction must never substitute corrected wording for the user's bytes.
  const exact = Array.isArray(found) && found.every(q => typeof q === 'string' && q.trim() && text.includes(q));
  const questions = (exact ? found : [text]).map((text: string, index: number) => ({ text, at, id: idOf(text, index) }));
  list(where, [...listed(where).filter(q => q.id !== reading), ...questions]);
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
      if (!/^\d+(?:-\d+)?\.md$/.test(name) || !meta.question) return [];
      const path = join(folder, 'followups', name);
      const at = Number(name.split(/[.-]/)[0]);
      const legacy = /^\d+\.md$/.test(name);
      if (legacy && legacyAnswer(meta.question, at + 1000)) return [];
      const text = legacy ? read(path).replace(/\n$/, '') : read(path);
      return [{ id: `reply-${id}-${name.slice(0, -3)}`, text, at, thread: { title: meta.question, file: meta.file }, notice: path + '.told' }];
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

/** Match complete Q lines against registered bytes, including multiline questions. */
export function responses(text: string, questions: Question[]): { question: Question; answer: string }[] {
  const remaining = [...questions];
  const starts = [...text.matchAll(/^Q: /gm)].map(match => match.index);
  const parsed: { question: Question; answer: string }[] = [];
  let usedThrough = 0;
  for (const start of starts) {
    if (start < usedThrough) continue;
    const match = remaining.findIndex(q => text.startsWith(`Q: ${q.text}\nA: `, start));
    if (match < 0) continue;
    const question = remaining[match]!;
    const body = start + question.text.length + 7;
    const end = starts.find(next => next >= body) ?? text.length;
    const answer = text.slice(body, end).trim();
    usedThrough = end;
    if (answer && answer !== '<your answer>') {
      remaining.splice(match, 1);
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
  const published = new Map(artifacts.map(a => [a.meta.question_id, a.meta.answer_source]));
  // A reply still on its way to the agent is not asked of it.
  const pending = () => questions.filter(q => !published.has(q.id) && (!q.notice || existsSync(q.notice)));
  if (!pending().length) return [];
  const message = (text: string, at: number) => {
    const source = digest(JSON.stringify([at, text]));
    // Replaying this message must match its earlier Q/A blocks to the same questions.
    const eligible = questions.filter(q => q.at <= at && (!published.has(q.id) || published.get(q.id) === source));
    for (const id of publishAnswers(where, cwd, text, eligible, at, source)) published.set(id, source);
  };
  for (const line of read(transcript).split('\n')) {
    if (!line.includes('Q: ')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; } // The transcript may still be receiving this line.
    if (entry.type !== 'assistant' || !Array.isArray(entry.message?.content)) continue;
    const text = entry.message.content.filter((part: { type: string }) => part.type === 'text').map((part: { text: string }) => part.text).join('\n');
    message(text, Date.parse(entry.timestamp));
    if (!pending().length) return [];
  }
  // Stop may supply the final message before it appears in the transcript.
  if (final !== undefined) message(final, Date.now());
  return pending();
}

export function publishAnswers(where: Terminal, cwd: string, text: string, questions: Question[], at = Date.now(), source = ''): Set<string> {
  const done = new Set<string>();
  const replies = responses(text, questions);
  if (!replies.length) return done;
  const answered = new Set(terminalArtifacts(where).map(a => a.meta.question_id));
  for (const { question, answer } of replies) {
    done.add(question.id);
    if (!answered.has(question.id)) publishAnswer(where, cwd, question, answer, at, source);
  }
  return done;
}

export function publishAnswer(where: Terminal, cwd: string, question: Question, answer: string, at = Date.now(), source = ''): void {
  const created = new Date(at).toISOString();
  // Hooks seeing the same assistant message publish the same artifact ID.
  const key = BigInt(`0x${digest(`${where.terminalId}/${question.id}`)}`);
  const id = created.replace(/[-:]/g, '').replace('T', '-').slice(0, 15) + '-' + created.slice(20, 23) + key;
  const title = question.thread?.title ?? question.text.replace(/[\r\n]/g, ' ');
  const file = question.thread?.file ?? terminalArtifacts(where).find(a => a.meta.question === title)?.meta.file ?? `q-${digest(title)}.md`;
  const git = (args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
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
  // Words on the held decision are answered with a command: it opens the decision again.
  const elsewhere = asked.filter(q => !wanted || q.id !== heldId(chain));
  return [...closed, picks.length ? wanted : '', takeTimeout(where.dir, where.terminalId), responseFormat(elsewhere)].filter(Boolean).join('\n\n');
}
