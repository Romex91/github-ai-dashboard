// Internal question registration, exact response parsing and answer publication.
import { createHash, randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { askJson } from './claude.ts';
import { judgePrompt } from './checks.ts';
import { readCheck } from './rules.ts';

type Where = { dir: string; terminalId: string };
type Thread = { title: string; file?: string };
export type Question = { id: string; text: string; at: number; thread?: Thread; notice?: string };
type Registered = { text: string; at: number; typed?: number; id?: string; answeredBy?: string | null };
const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 24);
const read = (path: string) => existsSync(path) ? readFileSync(path, 'utf8') : '';
const folders = (path: string) => existsSync(path) ? readdirSync(path).sort() : [];
const fields = (text: string) => Object.fromEntries(text.split('\n').filter(line => line.includes('=')).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
const storeOf = (where: Where) => join(where.dir, 'artifacts');
const listPath = (where: Where) => join(where.dir, 'questions', where.terminalId + '.json');
const listed = (where: Where): Registered[] => JSON.parse(read(listPath(where)) || '{"questions":[]}').questions;

export function responseFormat(questions: Question[]): string {
  const intro = 'In your final response, answer each question in this exact format. Copy the question byte for byte, including spelling, punctuation and line breaks. Put the answer after A: and leave a blank line between answers.';
  if (questions.length) return intro + '\n\n' + questions.map(q => `Q: ${q.text}\nA: <your answer>`).join('\n\n');
  return intro + '\n\nQ: <exact user question>\nA: <your answer>';
}

export async function registerPrompt(where: Where, text: string): Promise<Question[]> {
  const at = Date.now();
  const rule = readCheck('unanswered');
  const result = await askJson(judgePrompt('unanswered', rule.says, text), 'Identify verbatim questions in the user message.', 'start questions', { retryTimeout: false })
    .catch((error: unknown) => {
      console.error('Question extraction failed. Using the original message.', error);
      return null;
    });
  const found = result?.found;
  // A failed extraction must never substitute corrected wording for the user's bytes.
  const exact = Array.isArray(found) && found.every(q => typeof q === 'string' && q.trim() && text.includes(q));
  const questions = (exact ? found : [text]).map((text: string, index: number) => ({ text, at, id: 'prompt-' + digest(JSON.stringify([at, process.pid, index, text])) }));
  if (questions.length) {
    const path = listPath(where);
    mkdirSync(dirname(path), { recursive: true });
    const temporary = path + '.' + process.pid;
    writeFileSync(temporary, JSON.stringify({ questions: [...listed(where), ...questions] }));
    renameSync(temporary, path);
  }
  return questions;
}

function terminalArtifacts(where: Where) {
  const store = storeOf(where);
  return folders(store).flatMap(id => {
    const folder = join(store, id), meta = fields(read(join(folder, 'meta')));
    return (meta.terminal_id ?? '') === where.terminalId ? [{ id, folder, meta }] : [];
  });
}

export function pendingQuestions(where: Where): Question[] {
  const artifacts = terminalArtifacts(where);
  const answered = new Set(artifacts.map(a => a.meta.question_id).filter(Boolean));
  const oldAnswers = artifacts.filter(a => a.meta.question && !a.meta.question_id);
  const legacyAnswer = (title: string, at: number) => oldAnswers.some(a => a.meta.question === title && Date.parse(a.meta.created ?? '') >= Math.floor(at / 1000) * 1000);
  const prompts = listed(where).flatMap((q, i) => {
    const at = q.typed ?? q.at;
    if (q.answeredBy || (!q.id && legacyAnswer(q.text.replace(/[\r\n]/g, ' '), at))) return [];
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
    const ask = JSON.parse(read(join(folder, 'ask'))) as { options?: { key: string; name: string }[] };
    const picked = ask.options?.some(o => answer === `${o.key}: ${o.name}` || answer.startsWith(`${o.key}: ${o.name} — `));
    const text = existsSync(questionFile) ? read(questionFile) : picked ? '' : answer;
    const at = statSync(answerFile).mtimeMs;
    if (text.trim() && (existsSync(questionFile) || !legacyAnswer(text.replace(/[\r\n]/g, ' '), at))) {
      replies.push({ id: `chat-${id}`, text, at, notice: questionFile + '.told' });
    }
    return replies;
  });
  return [...prompts, ...dashboard].filter(q => q.text.trim() && !answered.has(q.id)).sort((a,b) => a.at - b.at);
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

export function publishAnswers(where: Where & { name: string }, cwd: string, text: string, questions: Question[]): Set<string> {
  const done = new Set<string>();
  const existing = terminalArtifacts(where);
  for (const { question, answer } of responses(text, questions)) {
    const created = new Date().toISOString();
    const id = created.replace(/[-:]/g, '').replace('T', '-').slice(0, 15) + '-' + created.slice(20, 23) + randomInt(10000, 100000);
    const folder = join(storeOf(where), id);
    const title = question.thread?.title ?? question.text.replace(/[\r\n]/g, ' ');
    const file = question.thread?.file ?? existing.find(a => a.meta.question === title)?.meta.file ?? `q-${digest(title)}.md`;
    mkdirSync(join(folder, 'file'), { recursive: true });
    writeFileSync(join(folder, 'file', file), answer + '\n');
    const git = (args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const meta = { title, file, open: `file/${file}`, source: file, created, commit: git(['rev-parse', 'HEAD']),
      branch: git(['rev-parse', '--abbrev-ref', 'HEAD']), terminal: where.name, terminal_id: where.terminalId, question: title, question_id: question.id };
    writeFileSync(join(folder, 'meta.part'), Object.entries(meta).map(([k,v]) => `${k}=${v}\n`).join(''));
    renameSync(join(folder, 'meta.part'), join(folder, 'meta'));
    done.add(question.id);
  }
  return done;
}

/** Called by the start hook and the listener. A notice never marks a question answered. */
export function takeUpdates(where: Where): string {
  const picks = terminalArtifacts(where).flatMap(({ folder, meta }) => {
    if (!existsSync(join(folder, 'ask')) || !existsSync(join(folder, 'answer')) || existsSync(join(folder, 'answer.told'))) return [];
    writeFileSync(join(folder, 'answer.told'), '');
    return [`The user picked on "${meta.title}":\n\n${read(join(folder, 'answer'))}`];
  });
  const questions = pendingQuestions(where).filter(q => q.notice && !existsSync(q.notice));
  for (const q of questions) writeFileSync(q.notice!, '');
  return picks.length || questions.length ? [...picks, responseFormat(questions)].join('\n\n') : '';
}
