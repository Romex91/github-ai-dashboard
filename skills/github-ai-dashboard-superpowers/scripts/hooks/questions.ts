// questions.ts — the questions the user asked in one terminal, each answered
// or not: `questions/<terminal id>.json` in the checkout's folder.
//
// Before it, the "unanswered questions" check read every message of the
// session (137) and every answer (58) at each turn end, and guessed which
// answers which. It listed 46 answered questions as unanswered (2026-12-15).
// The user: "The same QA judge should register the new questions with the JSON API."
//
// So the check reads only the user's words since it last ran (`seen`), with
// the list as it stands and the answers given since. It answers with each new
// question and the title of the answer that already answers it, if one does;
// those go on the list. What is open is then read in code: a question with no
// answer, and no answer since titled with its words (`question answer` with
// the words the refusal gives).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HookContext } from './context.ts';

export interface Asked {
  /** The question, in the user's words. */
  text: string;
  /** When the check put it on the list, in ms. */
  at: number;
  /** The title of the answer that answers it; null: none when it was listed. */
  answeredBy: string | null;
}

export interface Questions {
  /** The user's words up to this time, in ms, were read by the check. */
  seen: number;
  questions: Asked[];
}

const same = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
const answers = (of: HookContext) => of.artifacts.filter((a) => a.kind === 'answer');

export const questionsFile = (of: HookContext): string => join(of.dir, 'questions', `${of.terminalId}.json`);

/**
 * The terminal's list. None yet: empty, and read from this terminal's newest
 * answer on, so the words before it, answered or not, are not judged again.
 */
export function readQuestions(of: HookContext): Questions {
  const file = questionsFile(of);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  return { seen: Math.max(0, ...answers(of).map((a) => Date.parse(a.created))), questions: [] };
}

export function writeQuestions(of: HookContext, list: Questions): void {
  mkdirSync(dirname(questionsFile(of)), { recursive: true });
  writeFileSync(questionsFile(of), JSON.stringify(list, null, 2) + '\n');
}

/**
 * The user's words the check has not read: typed, picked in the prompt tool, or picked on the dashboard. Words typed in
 * a report's chat are not among them: each is a question by code (chatQuestions), judged by no one.
 */
export function newWords(of: HookContext, seen: number): { at: number; text: string }[] {
  const typedInChat = new Set(of.chat.map((one) => one.text));
  return [
    ...of.said.filter((one) => one.at > seen).map((one) => ({ at: one.at, text: one.how === 'typed' ? one.text : `(in the prompt tool, to "${one.asked}") ${one.text}` })),
    ...of.artifacts.filter((a) => a.answer && a.answeredAt! > seen && !typedInChat.has(a.answer)).map((a) => ({ at: a.answeredAt!, text: `(on the dashboard, to "${a.title}") ${a.answer}` })),
  ].sort((a, b) => a.at - b.at);
}

/**
 * Each thing the user typed in a report's chat since the list was read, a question whatever it says: the user wants
 * every one answered, in the chat, with `question answer` (2026-12-15: "Each time I type here I want it to become a
 * question even when it is not, and the agent has to answer.").
 */
export function chatQuestions(of: HookContext, seen: number): { at: number; text: string }[] {
  return of.chat.filter((one) => one.at > seen);
}

/**
 * A question still open: it had no answer when listed, none since is titled with its words, and, when it is a reply
 * typed in a thread, no answer of that thread came after it (`question answer` puts a reply's answer in its thread).
 */
export function open(of: HookContext, list: Questions): Asked[] {
  const all = answers(of);
  const answeredInThread = (text: string): boolean => all.some((a) => (a.replies ?? []).some((reply) => same(reply.text, text)
    && all.some((b) => same(b.title, a.title) && Date.parse(b.created) > reply.at)));
  return list.questions.filter((q) => !q.answeredBy && !all.some((a) => same(a.title, q.text)) && !answeredInThread(q.text));
}

/** What the check reads: the list as it stands, the answers given since it last ran, and the new words. */
export function questionsText(of: HookContext, list: Questions, clock: (ms: number) => string): string {
  const stands = list.questions.map((q) => `- ${open(of, { ...list, questions: [q] }).length ? 'UNANSWERED' : 'answered'}: ${q.text}`).join('\n');
  const since = answers(of).filter((a) => Date.parse(a.created) > list.seen)
    .map((a) => `### [${clock(Date.parse(a.created))}] ${a.title}\n${a.text}`).join('\n\n');
  const words = newWords(of, list.seen).map((one) => `[${clock(one.at)}] USER: ${one.text}`).join('\n\n');
  return `<questions-listed>\n${stands || '(none yet)'}\n</questions-listed>\n\n<answers-since>\n${since || '(none)'}\n</answers-since>\n\n<new-words>\n${words}\n</new-words>`;
}
