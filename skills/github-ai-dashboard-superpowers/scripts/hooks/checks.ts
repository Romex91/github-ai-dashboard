// checks.ts — the AI checks, and the prompt each sends to the model.
// Each check is one file, rules/<its level>/<name>.md (its prompt, edited from
// the dashboard), judged by its own model call with only the data it needs, all at
// once. A `stop` check judges a turn as it ends (stop-hook.ts); a `report` check
// judges a decision report in `report ask`, before the question reaches the
// user (report-check.ts): judged at the stop, it came after the user was
// already asked. The dashboard's prompt editor shows the same
// frame (server/data/prompt-docs.ts), so what it shows cannot drift from what
// is sent.
import { questionsText, readQuestions } from './questions.ts';
import type { HookContext } from './context.ts';
import { lastSpoke } from './tier.ts';

/** A piece of the turn a check may read. */
export type Part = 'user' | 'answered' | 'asking' | 'unlogged-actions' | 'pending-decisions' | 'running-shells' | 'report-attempt' | 'questions' | 'artifacts' | 'todo' | 'cooperation-log' | 'last-message';

export interface Check {
  /** The dashboard's prompt id for its rule (checkFile). */
  id: string;
  /** What the check is, in the prompt editor's title. */
  title: string;
  /** Only what the check needs to judge. */
  reads: readonly Part[];
  /** One thing the check finds, as the judge writes it. */
  finds: string;
  /** What the judge answers in place of `{"found": ["<finds>", …]}`, when the hook needs more than a list of words. */
  answers?: string;
  /** `stop`: at every stop, on the turn. `report`: in `report ask`, on the report about to be asked. */
  level: 'stop' | 'report';
}

/** A report check reads the whole session around the report: what the user asked for, what is on the dashboard, what the agent said. */
const REPORT_READS = ['user', 'answered', 'artifacts', 'todo', 'cooperation-log', 'last-message'] as const;

/** Every check, by its file's name. A new check is a file and a line here. */
export const CHECKS = {
  // Reads only the user's new words, and puts their questions on the terminal's list (questions.ts): what is open is read in code.
  unanswered: {
    id: 'stopUnanswered', title: 'Unanswered questions', reads: ['questions'], finds: '<the question, in the user\'s words>', level: 'stop',
    answers: '{"found": [{"question": "<the question, in the user\'s words>", "answeredBy": "<the title of the answer that answers it, from questions-listed or answers-since>" or null}, …]}\n[] when the new words ask nothing new.',
  },
  // The last message only (the user's pick, 2026-12-15): it never runs while a report waits for their pick, so the
  // ~100 artifact titles told it nothing; they were 11,700 of its 13,000 characters.
  needs: { id: 'stopNeeds', title: 'Needs the user', reads: ['asking', 'last-message'], finds: '<what the last message needs from the user, in a few words>', level: 'stop' },
  // No artifacts but the decisions waiting for the user, plus the shells still running (their pick, 2026-12-15): ~100 old titles were 11,000 of its 13,000 characters.
  stalling: { id: 'stopStalling', title: 'Stalling', reads: ['pending-decisions', 'running-shells', 'last-message'], finds: '<what it said it would do>', level: 'stop' },
  // No answers (the user's pick, 2026-12-15): their full text was 62,000 of its 76,000 characters.
  // Both told what a running `report ask` is asking (the user's pick, 2026-12-15): it was 37 of 80 refusals that day.
  'reports-attached': { id: 'stopReportsAttached', title: 'Reports attached', reads: ['artifacts', 'asking', 'last-message'], finds: '<what it names that is not attached; for code, the file and its exact lines: `path/to/crazy.ts` lines 666-677 (crazyFunction)>', level: 'stop' },
  // Only the chat since the agent's last `report ask`: giving up is a report that was refused and never got attached (the user, 2026-12-15).
  'gave-up': { id: 'stopGaveUp', title: 'Gave up', reads: ['report-attempt'], finds: '<what it gave up on>; <how to negotiate it>', level: 'stop' },
  // Its actions since it last logged, read-only tools dropped (the user's pick, 2026-12-15): the last message missed a change it left out.
  'coop-write': { id: 'stopCoopWrite', title: 'Cooperation log written', reads: ['unlogged-actions'], finds: '<one per action: "You ran `<command>`" or "You edited <file>">', level: 'stop' },
  'one-decision': { id: 'reportOneDecision', title: 'One decision per report', reads: REPORT_READS, finds: '<report>: <the decisions it mixes>', level: 'report' },
  screenshots: { id: 'reportScreenshots', title: 'Real screenshots', reads: REPORT_READS, finds: '<report>: <what it draws in characters>', level: 'report' },
  reports: { id: 'reportRules', title: 'Report rules', reads: REPORT_READS, finds: '<report>: <the rule it breaks>; <what to change>', level: 'report' },
  insight: { id: 'reportInsight', title: 'Reports you can pick from', reads: REPORT_READS, finds: '<report>: <why the user cannot pick>; add <the one section that would let them>', level: 'report' },
} as const satisfies Record<string, Check>;

export type CheckName = keyof typeof CHECKS;

/** Where a check's rule is, from the skill's folder: rules/stop/ or rules/report/. */
export const checkFile = (name: CheckName): string => `rules/${CHECKS[name].level}/${name}.md`;

/** What every check serves: before its rule, in each prompt. */
export const GOAL = 'The goal: an insightful dashboard. Every report an agent made is attached there, never only named in a message. The user works with AI agents by deciding, never by reading. Whatever an agent needs from them — a pick between options, a yes, an answer, a fix or a permission only they can give, a way past something that blocks the agent — reaches them as ONE decision report, asked with `report ask`. The user never has to read a message to find out that something is wanted from them, or what. And every question the user asks gets an answer they can open on the dashboard.';

/** Where the turn's data goes when the editor shows the frame without a turn. */
export const NO_TURN = '‹the parts of the turn this check reads›';

/** `rule` is what the check's file says, before its `Refusal:` line (rules.ts). */
export function judgePrompt(name: CheckName, rule: string, data: string): string {
  const what = CHECKS[name].level === 'report' ? 'one decision report an AI agent is about to ask the user about, by its text view, with the session around it' : 'one turn of an AI agent in a dashboard terminal';
  return `${GOAL}

${CHECKS[name].level === 'report' ? 'Your part in it: make the report more insightful without stalling the talk with the user. A finding that holds the question back costs them more than a gap it closes would give them: refuse for what would mislead the user or keep them from picking, not for what would only make a good report better.\n\n' : ''}You judge ${what} by ONE rule:

${rule}

---

You only judge: what the agent is told comes from your findings. Answer with JSON only:
${(CHECKS[name] as Check).answers ?? `{"found": ["${CHECKS[name].finds}", …]}
[] when the rule finds nothing.`}

${data}`;
}

/** A time of day, so the judge can tell a question asked again after its answer from one answered since. */
const clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 8);

/** The parts of the turn `reads` names, as the judge reads them. */
export function turnText(of: HookContext, reads: readonly Part[]): string {
  const parts: Record<Part, () => string> = {
    // What they typed, and what they answered on the dashboard to a `report ask`, in the order they said it.
    user: () => [
      ...of.said.map((one) => ({ at: one.at, text: one.how === 'typed' ? `USER: ${one.text}` : `USER, in the prompt tool, to "${one.asked}": ${one.text}` })),
      ...of.artifacts.filter((a) => a.answer).map((a) => ({ at: a.answeredAt!, text: `USER, on the dashboard, to "${a.title}": ${a.answer}` })),
    ].sort((a, b) => a.at - b.at).slice(-12).map((one) => `[${clock(one.at)}] ${one.text}`).join('\n\n'),
    questions: () => questionsText(of, readQuestions(of), clock),
    'report-attempt': () => of.reportAttempt ? `What \`report ask\` answered:\n${of.reportAttempt.answer}\n\nThe chat since:\n${of.reportAttempt.since.join('\n\n')}` : '',
    answered: () => of.artifacts.filter((a) => a.kind === 'answer').map((a) => `### [${clock(Date.parse(a.created))}] ${a.title}\n${a.text}`).join('\n\n'),
    // In full only what was attached since the user last spoke, or still waits for them: this turn's work. The rest by title, so a
    // check still knows what is on the dashboard without reading every old report (84 of them made each call ~86,000 characters).
    // Answers only those written since the user last spoke: this turn's, read for references without a link (the user, 2026-12-16).
    artifacts: () => of.artifacts.filter((a) => a.kind !== 'answer' || Date.parse(a.created) >= lastSpoke(of)).map((a) => {
      const head = `### ${a.title} (${a.file}, ${a.created}${a.answer ? `, ANSWERED by the user: ${a.answer}` : ''})`;
      return Date.parse(a.created) >= lastSpoke(of) || a.waiting ? `${head}\n${a.text}` : `${head} — older, attached before the user last spoke`;
    }).join('\n\n'),
    // The reports still waiting for the user's pick, by title: an agent waiting on one is not stalling.
    'pending-decisions': () => of.artifacts.filter((a) => a.waiting).map((a) => `- ${a.title} (asked, waiting for the user's pick)`).join('\n'),
    // The background shells still running, by what they do: an agent waiting on one is not stalling.
    'running-shells': () => of.running.map((one) => `- ${one}`).join('\n'),
    todo: () => of.todo.map((item) => `- [${item.done ? 'x' : ' '}] ${item.text}`).join('\n'),
    'cooperation-log': () => of.cooperation.join('\n'),
    // What the agent did since it last wrote to the log: the actions themselves, not its own account of them.
    'unlogged-actions': () => of.unlogged.join('\n'),
    // The reports a `report ask` is checking now: they reach the dashboard under these titles once they pass.
    asking: () => of.asking.map((title) => `- ${title} (being checked by report ask; attached when it passes)`).join('\n'),
    'last-message': () => of.lastMessage.slice(-4000),
  };
  return reads.map((part) => `<${part}>\n${parts[part]().trim() || '(nothing)'}\n</${part}>`).join('\n\n');
}
