// report-check.ts — the `report` checks of checks.ts (CHECKS), run by
// `report ask` on the report it is about to ask, before the user hears of it.
// All at once, each its own Opus call on the report's text view and the session
// around it (what the user asked for, the dashboard, the agent's last words: a
// report judged alone was refused for evidence the session had already settled).
// Prints each refusal and exits 1 when a check finds something; then nothing
// is asked.
//
// Each refusal is kept in the report's folder (refusals.md) and shown to the
// next round with how many there were: without it every call starts blind,
// finds one new small thing per round and asks again for what was already
// explained (linux-fast, 2026-12-14: one review refused 8 times, three of them
// for a CI number that does not exist). A pass clears it, so the next time the
// report is asked starts fresh.
//
// The agent may answer a refusal (`report ask --reply`): the reply goes under the
// round it answers, and the next round weighs it. The goal is a more insightful
// report without stalling the talk with the user: a refusal is a negotiation,
// and a reasoned reply ends it (2026-12-15: a status-line question refused until
// three rewrites were built on the twin servers, hours before anyone had picked one).
//
//   node report-check.ts <report folder> <title> [<the agent's reply to the last refusal>]
// The session is the one `report ask` runs in: CLAUDE_CODE_SESSION_ID, which
// Claude Code sets in every command it runs.
import { existsSync, readFileSync, appendFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { askJson } from './claude.ts';
import { CHECKS, judgeRulesPrompt, REPORT_READS, turnText, type CheckName } from './checks.ts';
import { loadContext } from './context.ts';
import { readCheck, refusal } from './rules.ts';

const [dir, title, reply = ''] = process.argv.slice(2) as [string, string, string?];
const session = process.env.CLAUDE_CODE_SESSION_ID ?? '';
const projects = join(homedir(), '.claude', 'projects');
const transcript = session ? readdirSync(projects).map((p) => join(projects, p, `${session}.jsonl`)).find(existsSync) : undefined;
// Outside a dashboard terminal (or outside Claude Code) there is no session to read: the report is judged alone.
const context = transcript ? loadContext({ session_id: session, transcript_path: transcript, cwd: process.cwd() }) : null;

const history = join(dir, 'refusals.md');
if (reply.trim() && existsSync(history)) appendFileSync(history, `### The agent's reply\n\n${reply.trim()}\n\n`);
const earlier = existsSync(history) ? readFileSync(history, 'utf8').trim() : '';
const rounds = earlier.match(/^## Round /gm)?.length ?? 0;
const before = rounds
  ? `\n\n<earlier-rounds>\nYou refused this report ${rounds} time${rounds > 1 ? 's' : ''} already; this is round ${rounds + 1}. Each refusal sends the agent back and keeps the user waiting for the question.\n` +
    `- Check whether each earlier finding is fixed now; a fixed one is no finding.\n` +
    `- Do not ask again for evidence the report or the session says cannot be had, nor for something an earlier round did not ask for in a part that has not changed since.\n` +
    `- Name everything you find in this round at once: a finding held back costs the user another round.\n` +
    `- The more rounds, the higher the bar: refuse only for what would mislead the user or keep them from picking.\n` +
    `- The agent may have replied to a round ("The agent's reply"). Weigh it: when it says why a finding cannot be met, or costs more than the decision is worth, and the report still lets the user pick, accept it and find nothing more there. Disagree only with a cheaper way to the same insight, never by asking the same thing again.\n\n${earlier}\n</earlier-rounds>`
  : '';
// The report's chat as the dashboard shows it: the words the user typed on its versions (not a pick), since the chat last
// started over (chat-since in its folder, written by `report ask --unique-chat-id new`).
const sinceFile = join(dir, 'chat-since');
// In whole seconds, as a version's `created` is (2026-12-16: one written with milliseconds dropped its own version's words).
const since = existsSync(sinceFile) ? Math.floor(Date.parse(readFileSync(sinceFile, 'utf8').trim()) / 1000) * 1000 : 0;
const store = context ? join(context.dir, 'artifacts') : '';
const chatLines = (store && existsSync(store) ? readdirSync(store).sort() : []).flatMap((id) => {
  const folder = join(store, id);
  const meta = existsSync(join(folder, 'meta')) ? Object.fromEntries(readFileSync(join(folder, 'meta'), 'utf8').split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])) : {};
  if (meta.file !== `${basename(dir)}.html` || meta.terminal_id !== context!.terminalId || !existsSync(join(folder, 'ask')) || !existsSync(join(folder, 'answer'))) return [];
  if (Date.parse(meta.created ?? '') < since) return [];
  const { options = [] } = JSON.parse(readFileSync(join(folder, 'ask'), 'utf8')) as { options?: { key: string; name: string }[] };
  const said = readFileSync(join(folder, 'answer'), 'utf8').trim();
  // A pick alone is no chat line; a note after it is ("B: Two fields — but shorter").
  const words = options.reduce((rest, o) => rest.startsWith(`${o.key}: ${o.name}`) ? rest.slice(`${o.key}: ${o.name}`.length).replace(/^\s*[—-]\s*/, '') : rest, said).trim();
  return words ? [`- ${words} (written on "${meta.title}")`] : [];
});
const chatPart = chatLines.length ? `\n\n<report-chat>\n${chatLines.join('\n')}\n</report-chat>` : '';
const report = `<report-about-to-be-asked>\n### ${title}\n${readFileSync(join(dir, 'report.md'), 'utf8')}\n</report-about-to-be-asked>`;
// The report's first ask: never refused (refusals.md) and never asked (`asking`, written once a check passes).
const firstAsk = !existsSync(history) && !existsSync(join(dir, 'asking'));
// The "insight" check judges the first ask only (the user, 2026-12-16): it gave 24 of the day's 38 refusals, and 7 of the
// 16 rounds after a first refusal; the other checks judge every ask.
const names = (Object.keys(CHECKS) as CheckName[]).filter((name) => CHECKS[name].level === 'report' && (name !== 'insight' || firstAsk));
// One call judges every rule, each on its own list (checks.ts judgeRulesPrompt).
const data = `${report}${chatPart}\n\n${context ? turnText(context, REPORT_READS) : ''}${before}`;
const parsed = await askJson(judgeRulesPrompt(names, Object.fromEntries(names.map((name) => [name, readCheck(name).says])), data), 'You check one report an AI agent is about to show the user.', 'report all rules');
const found = names.map((name) => ({ name, found: ((parsed[name] as string[] | undefined) ?? []).map((one) => String(one).trim()).filter(Boolean) }));
const reasons = found.filter(({ found: what }) => what.length).map(({ name, found: what }) => refusal(readCheck(name), { found: what.join('; ') }));
if (!reasons.length) { rmSync(history, { force: true }); process.exit(0); }
appendFileSync(history, `## Round ${rounds + 1}, ${new Date().toTimeString().slice(0, 5)}\n\n${reasons.join('\n\n')}\n\n`);
process.stdout.write(`${reasons.join('\n\n')}\n`);
process.exit(1);
