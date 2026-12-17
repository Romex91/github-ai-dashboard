// questions.ts — the questions the user asked in one terminal, each answered
// or not: `questions/<terminal id>.json` in the checkout's folder.
//
// Before it, the "unanswered questions" check read every message of the
// session (137) and every answer (58) at each turn end, and guessed which
// answers which. It listed 46 answered questions as unanswered (2026-12-15).
//
// So a check, "new questions" (rules/start/unanswered.md), only LISTS: it reads
// words the user just gave, and returns their questions in their words. Typed
// words on each prompt (prompt-questions.ts); words picked on a report or in
// the prompt tool at the stop (stop-hook.ts). The user (2026-12-16): "The
// prompt should only create new entities in the questions API." What is open
// is read in code: a question with no answer titled with its words written
// after it was typed (`question answer` with the words the refusal gives). An
// answer from before never answers it: a question asked again is answered again.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { askJson } from './claude.ts';
import { judgePrompt } from './checks.ts';
import { readCheck } from './rules.ts';
import type { HookContext } from './context.ts';

/** A terminal's place: what a list needs. */
type Where = Pick<HookContext, 'dir' | 'terminalId'>;

export interface Asked {
  /** The question, in the user's words. */
  text: string;
  /** When the check put it on the list, in ms. */
  at: number;
  /** When the user gave the words that ask it, in ms: only an answer from then on answers it. */
  typed?: number;
  /** Lists made before the check only listed: the answer it named. Never set now. */
  answeredBy?: string | null;
}

export interface Questions {
  /** The user's words up to this time, in ms, were read by the check. */
  seen: number;
  questions: Asked[];
}

const same = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
const answers = (of: Pick<HookContext, 'artifacts'>) => of.artifacts.filter((a) => a.kind === 'answer');

export const questionsFile = (of: Where): string => join(of.dir, 'questions', `${of.terminalId}.json`);

/**
 * The terminal's list. None yet: empty, and read from this terminal's newest
 * answer on, so the words before it, answered or not, are not judged again;
 * never from before the terminal was there (its id ends in its start time). A
 * session resumed in a new terminal carries weeks of words, and a list that
 * started at 0 had 44 old questions put on it at once (linux-fast, 2026-12-16).
 */
export function readQuestions(of: Where & Partial<Pick<HookContext, 'artifacts'>>): Questions {
  const file = questionsFile(of);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const started = (Number(of.terminalId.split('@')[1]) || 0) * 1000;
  return { seen: Math.max(started, ...answers({ artifacts: of.artifacts ?? [] }).map((a) => Date.parse(a.created))), questions: [] };
}

export function writeQuestions(of: Where, list: Questions): void {
  mkdirSync(dirname(questionsFile(of)), { recursive: true });
  writeFileSync(questionsFile(of), JSON.stringify(list, null, 2) + '\n');
}

/**
 * The words the user picked since the list was read: in the prompt tool, or on the dashboard to a `report ask`. They reach
 * the agent as a tool's output, never as a prompt, so the start hook never sees them: the stop hook lists them. Words typed
 * in a report's chat are not among them: each is a question by code (chatQuestions), judged by no one.
 */
export function pickedWords(of: HookContext, seen: number): { at: number; text: string }[] {
  const typedInChat = new Set(of.chat.map((one) => one.text));
  return [
    ...of.said.filter((one) => one.how !== 'typed' && one.at > seen).map((one) => ({ at: one.at, text: `(in the prompt tool, to "${one.asked}") ${one.text}` })),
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
 * A question still open: no answer titled with its words was written after the user asked it, and, when it is a reply
 * typed in a thread, no answer of that thread came after it (`question answer` puts a reply's answer in its thread).
 */
export function open(of: HookContext, list: Questions): Asked[] {
  const all = answers(of);
  const answeredInThread = (text: string): boolean => all.some((a) => (a.replies ?? []).some((reply) => same(reply.text, text)
    && all.some((b) => same(b.title, a.title) && Date.parse(b.created) > reply.at)));
  return list.questions.filter((q) => !q.answeredBy && !all.some((a) => same(a.title, q.text) && Date.parse(a.created) >= (q.typed ?? 0)) && !answeredInThread(q.text));
}

/** What the check reads: only the words just given, each with its time. */
export function questionsText(words: { at: number; text: string }[], clock: (ms: number) => string): string {
  return `<new-words>\n${words.map((one) => `[${clock(one.at)}] USER: ${one.text}`).join('\n\n')}\n</new-words>`;
}

const clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 8);

/**
 * Puts the questions in `words` on the terminal's list, each in the user's words: the one model call. Read and written
 * after the call, so a list another call wrote meanwhile is kept.
 */
export async function listQuestions(of: Where, words: { at: number; text: string }[], what: string): Promise<void> {
  if (!words.length) return;
  const parsed = await askJson(judgePrompt('unanswered', readCheck('unanswered').says, questionsText(words, clock)), 'You list the questions in what a user said.', what);
  const list = readQuestions(of);
  for (const one of (parsed.found as unknown[] | undefined) ?? []) {
    const text = String(one).trim();
    if (text) list.questions.push({ text, at: Date.now(), typed: words[0]!.at });
  }
  writeQuestions(of, list);
}

/** Lists still being made on this terminal: one file each, named for its pid, gone when the list is written. */
const listingDir = (of: Where): string => join(of.dir, 'questions', `${of.terminalId}.listing`);
export function startListing(of: Where, pid: number): void {
  mkdirSync(listingDir(of), { recursive: true });
  writeFileSync(join(listingDir(of), String(pid)), '');
}
export function endListing(of: Where, pid: number): void {
  rmSync(join(listingDir(of), String(pid)), { force: true });
}
/** Where a detached listing writes what went wrong (prompt-questions.ts). */
export const listingErrors = (of: Where): string => join(of.dir, 'questions', `${of.terminalId}.errors`);

/** Waits, at most `ms`, until no list is being made on this terminal (a listing whose process died counts as done). */
export function awaitListing(of: Where, ms: number): void {
  const alive = (pid: string): boolean => spawnSync('kill', ['-0', pid]).status === 0;
  for (let waited = 0; waited < ms; waited += 200) {
    if (!existsSync(listingDir(of)) || !readdirSync(listingDir(of)).some(alive)) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
}
