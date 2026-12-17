// context.ts — what both hooks know when they judge a turn: the checkout's
// dashboard folder (artifacts, answers, TODO list, cooperation log) and what
// the user said in this terminal's session. Read once per hook run; the rules
// the hooks judge it by are the .md files next to this one.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** What Claude Code hands every hook on stdin (the fields the hooks use). */
export interface HookInput {
  session_id: string;
  transcript_path: string;
  cwd: string;
  /** Stop only: the hook already sent this turn back once. */
  stop_hook_active?: boolean;
  /** PreToolUse only: the AskUserQuestion call being made. */
  tool_input?: { questions?: { question: string; options?: { label: string; description?: string }[] }[] };
}

/** One thing the user said, oldest first. */
export interface Said {
  how: 'typed' | 'prompt-tool';
  text: string;
  /** prompt-tool only: the question it answers. */
  asked?: string;
  /** When, in ms. */
  at: number;
}

/** An artifact this terminal attached: the newest version of each file. */
export interface Artifact {
  /** Its folder's name under the checkout's artifacts: what `scripts/artifact url` builds its link from. */
  id: string;
  title: string;
  file: string;
  /** ISO time of this version. */
  created: string;
  kind: 'report' | 'answer' | 'file';
  /** What is in it, as text: a report's markdown view, an answer, a text file. Empty for an image. */
  text: string;
  /** A `report ask` of this version still waits for the user's pick: its process is alive and no answer came. */
  waiting: boolean;
  /** What the user answered to its `report ask` (a pick, or their words): a report settled, not one still to judge. */
  answer?: string;
  /** When that answer came, in ms: the user's last interaction may be a pick on the dashboard. */
  answeredAt?: number;
  /** An answer's replies, typed in its thread on the dashboard (`followups/<ms>.md` of its folder), oldest first. */
  replies?: { at: number; text: string }[];
}

export interface TodoItem {
  done: boolean;
  text: string;
}

/** Everything a hook's prompt is built from. */
export interface HookContext {
  /** The checkout's dashboard folder (scripts/checkout-dir), where a hook keeps what it remembers. */
  dir: string;
  /** The tmux session the agent runs in. */
  terminal: string;
  /** Its id, `<tmux session id>@<created>`, as artifacts and sessions/ name it. */
  terminalId: string;
  /** The user's words in this session: typed, and answers given in the prompt tool. */
  said: Said[];
  /** The agent's text after the user's last words: what the turn is about to end on. */
  lastMessage: string;
  /** The agent's last `report ask` and the chat since (Transcript.reportAttempt). */
  reportAttempt: Transcript['reportAttempt'];
  /** The background shells still running (Transcript.running). */
  running: string[];
  /** The agent's tool calls since its last `coop log` (Transcript.unlogged). */
  unlogged: string[];
  /** The reports a background `report ask` is checking (Transcript.asking). */
  asking: string[];
  /** The latest `updates wait` was sent off with `&` (Transcript.waitSentOff). */
  waitSentOff: boolean;
  /** This terminal's artifacts, reports and answers to the user's questions among them. */
  artifacts: Artifact[];
  /**
   * What the user typed in the chat of this terminal's reports, every version's (a newer version replaces the one it
   * was typed on): each a question the agent answers, whatever it says (questions.ts). A pick, with its note or not, is none.
   */
  chat: { at: number; text: string; report: string }[];
  /** The checkout's TODO list, in order. */
  todo: TodoItem[];
  /** The last lines of the checkout's cooperation log: every agent, and the user's lines from every terminal. */
  cooperation: string[];
}

const SCRIPTS = join(dirname(new URL(import.meta.url).pathname), '..');
const sh = (script: string, args: string[], cwd: string): string =>
  execFileSync('sh', [join(SCRIPTS, script), ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
/** An artifact's link on the dashboard, as `scripts/artifact url` builds it; why it could not, said in the throw. */
export const linkOf = (id: string, cwd: string): string =>
  execFileSync('sh', [join(SCRIPTS, 'artifact'), 'url', id], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const TEXT_FILE = /\.(md|txt|log|json|diff|patch|csv)$/i;
const TEXT_LIMIT = 4000;
const COOPERATION_LINES = 40;

/** `log` with each agent under the name its terminal has now: scripts/agents/names.awk, for a hook. */
function named(dir: string, log: string[]): string[] {
  const names = new Map(lines(join(dir, 'agents.tsv')).map((line) => [line.slice(0, line.indexOf('\t')), line.slice(line.indexOf('\t') + 1)]));
  return log.map((line) => line.replace(/\{agent:([^}]*)\}/g, (_, key: string) => names.get(key) ?? 'a-terminal'));
}

/**
 * The hook's context, or null outside a terminal the dashboard opened in a
 * git checkout: there the skill's rules are not in play.
 */
/** When the user spoke to this terminal `nth` time from the end (1: last): a typed line, or an answer on the dashboard. 0 when never. */
export function lastSpoke(of: HookContext, nth = 1): number {
  const times = [...of.said.map((one) => one.at), ...of.artifacts.map((a) => a.answeredAt ?? 0)].filter(Boolean).sort((a, b) => b - a);
  return times[nth - 1] ?? 0;
}

export function loadContext(input: HookInput): HookContext | null {
  const where = terminalOf(input);
  if (!where) return null;
  const { dir, terminalId, name } = where;
  return {
    dir,
    terminal: name,
    terminalId,
    ...pick(readTranscript(input.transcript_path)),
    artifacts: artifacts(join(dir, 'artifacts'), terminalId),
    chat: chat(join(dir, 'artifacts'), terminalId),
    todo: lines(join(dir, 'todo.md')).flatMap((line) => {
      const [, mark, text] = /^- \[( |x)\] (.*)$/.exec(line) ?? [];
      return text === undefined ? [] : [{ done: mark === 'x', text }];
    }),
    cooperation: named(dir, lines(join(dir, 'cooperation.md')).slice(-COOPERATION_LINES)),
  };
}

/**
 * The dashboard terminal a hook runs in: the checkout's folder, the terminal's
 * id (`<tmux session id>@<created>`, as artifacts and sessions/ name it) and its
 * name. Null outside a terminal the dashboard opened in a git checkout.
 */
export function terminalOf(input: Pick<HookInput, 'session_id' | 'cwd'>): { dir: string; terminalId: string; name: string } | null {
  let pane: string, dir: string;
  try {
    pane = sh('dashboard-terminal', [input.session_id], input.cwd);
    dir = sh('checkout-dir', [], input.cwd);
  } catch {
    return null;
  }
  const [id = '', created = '', name = ''] = sh('tmux', ['display-message', '-p', '-t', pane, '#{session_id}\t#{session_created}\t#S'], input.cwd).split('\t');
  return { dir, terminalId: `${id}@${created}`, name };
}

const lines = (path: string): string[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : []);

/** An artifact's meta file: key=value lines, as scripts/artifact writes them. */
type Meta = Partial<Record<'title' | 'file' | 'open' | 'source' | 'created' | 'question' | 'terminal_id', string>>;
const meta = (path: string): Meta =>
  Object.fromEntries(lines(path).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));

function artifacts(store: string, terminalId: string): Artifact[] {
  const newest = new Map<string, Artifact>();
  for (const id of existsSync(store) ? readdirSync(store).sort() : []) {
    const m = meta(join(store, id, 'meta'));
    if (m.terminal_id !== terminalId || !m.file || !m.title || !m.created || !m.source) continue;
    // A report opens through `dir/` (its folder); everything else is the copy in `file/`.
    const report = m.open?.startsWith('dir/');
    const body = report ? join(dirname(m.source), 'report.md') : join(store, id, 'file', m.file);
    // Every answer, each version: the same question asked twice is answered twice. Of anything else, the newest version.
    newest.set(m.question ? id : m.file, {
      id,
      title: m.title,
      file: m.file,
      created: m.created,
      kind: m.question ? 'answer' : report ? 'report' : 'file',
      text: (report || TEXT_FILE.test(m.file)) && existsSync(body) ? readFileSync(body, 'utf8').slice(0, TEXT_LIMIT) : '',
      waiting: waits(join(store, id)),
      ...(existsSync(join(store, id, 'answer')) && { answer: readFileSync(join(store, id, 'answer'), 'utf8').trim(), answeredAt: statSync(join(store, id, 'answer')).mtimeMs }),
      ...(m.question && existsSync(join(store, id, 'followups')) && {
        replies: readdirSync(join(store, id, 'followups')).filter((name) => /^\d+\.md$/.test(name)).sort()
          .map((name) => ({ at: Number(name.slice(0, -3)), text: readFileSync(join(store, id, 'followups', name), 'utf8').trim() })),
      }),
    });
  }
  return [...newest.values()];
}

/**
 * Words typed in a report's chat: the `answer` of an asked report that is no pick. The dashboard writes a pick as
 * "<key>: <name>", a note after it; words typed in the chat alone (github-service.ts, pick).
 */
function chat(store: string, terminalId: string): HookContext['chat'] {
  return (existsSync(store) ? readdirSync(store).sort() : []).flatMap((id) => {
    const folder = join(store, id);
    if (!existsSync(join(folder, 'ask')) || !existsSync(join(folder, 'answer')) || meta(join(folder, 'meta')).terminal_id !== terminalId) return [];
    const { options = [] } = JSON.parse(readFileSync(join(folder, 'ask'), 'utf8')) as { options?: { key: string; name: string }[] };
    const text = readFileSync(join(folder, 'answer'), 'utf8').trim();
    if (!text || options.some((o) => text.startsWith(`${o.key}: ${o.name}`))) return [];
    return [{ at: statSync(join(folder, 'answer')).mtimeMs, text, report: meta(join(folder, 'meta')).title ?? id }];
  });
}

/** The decisions this terminal asked that still wait for the user's pick: their title and report name. */
export function waitingDecisions(input: Pick<HookInput, 'session_id' | 'cwd'>): { title: string; report: string }[] {
  const where = terminalOf(input);
  if (!where) return [];
  const store = join(where.dir, 'artifacts');
  // Only a report's newest ask, and none of a report answered on any version (as `report ask` counts them, pendingAsk).
  const newest = new Map<string, { id: string; title: string }>();
  const answered = new Set<string>();
  for (const id of existsSync(store) ? readdirSync(store).sort() : []) {
    const m = meta(join(store, id, 'meta'));
    if (m.terminal_id !== where.terminalId || !m.source || !existsSync(join(store, id, 'ask'))) continue;
    // scripts/report builds each report in reports/<name>/.
    const report = basename(dirname(m.source));
    if (existsSync(join(store, id, 'answer'))) answered.add(report);
    newest.set(report, { id, title: m.title ?? id });
  }
  return [...newest].filter(([report, { id }]) => !answered.has(report) && waits(join(store, id))).map(([report, { title }]) => ({ title, report }));
}

/**
 * scripts/report ask writes `ask` into the artifact's folder, the dashboard `answer` on a pick, and report withdraw `stopped`.
 * An ask from before picks came through `updates wait` carries the pid of the process that waited for it: gone, it waits no more.
 */
function waits(folder: string): boolean {
  if (!existsSync(join(folder, 'ask')) || existsSync(join(folder, 'answer')) || existsSync(join(folder, 'stopped'))) return false;
  const { pid } = JSON.parse(readFileSync(join(folder, 'ask'), 'utf8')) as { pid?: number };
  return !pid || spawnSync('kill', ['-0', String(pid)]).status === 0;
}

/** The session's transcript, as far as Claude Code has written it. */
/** A heredoc's body: text a command writes, not a command. */
const HEREDOC = /<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\1(?=\n|$)/g;
/** Tools that only read: nothing they do can affect another agent. */
const READ_ONLY = new Set(['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'ToolSearch', 'TaskOutput', 'ListAgents', 'AskUserQuestion']);

export interface Transcript {
  said: Said[];
  lastMessage: string;
  /** The transcript ends with the turn's text: a Stop hook can start before Claude Code wrote it. */
  ended: boolean;
  /** The user spoke after a Stop hook last sent the agent back (true when none did). */
  heard: boolean;
  /**
   * The agent's last `report ask` in this session and the chat since: what it answered (refused, or asked), then
   * every word of the user's and every message of the agent's after it, in order. Null: it never ran one.
   */
  reportAttempt: { answer: string; since: string[] } | null;
  /** The background shells this session started and that have not ended yet: what each was started to do. */
  running: string[];
  /** The agent's tool calls since its last `coop log` (all of them when it never logged), one line each. */
  unlogged: string[];
  /** Whether the latest `updates wait` was sent off with `&` inside a command: alive, but its end wakes no one. */
  waitSentOff: boolean;
  /** The reports a background `report ask` is checking right now, by the title they will be attached under. */
  asking: string[];
}

/** A shell command that sends something off with `&`: not `&&`, `2>&1`, `&>` or `|&`. */
const sendsOff = (command: string): boolean => /&(\s|$)/.test(command.replace(/&&|[0-9]?>&[0-9]?|&>|\|&/g, ''));

const pick = ({ said, lastMessage, reportAttempt, running, unlogged, asking, waitSentOff }: Transcript): Pick<HookContext, 'said' | 'lastMessage' | 'reportAttempt' | 'running' | 'unlogged' | 'asking' | 'waitSentOff'> => ({ said, lastMessage, reportAttempt, running, unlogged, asking, waitSentOff });

export function readTranscript(transcript: string): Transcript {
  const said: Said[] = [];
  let lastMessage = '';
  let ended = false;
  let heard = true;
  let reportAttempt: Transcript['reportAttempt'] = null;
  /** Background shells: tool call id -> what it does, then task id -> what it does, until its end notice. */
  const described = new Map<string, string>();
  const running = new Map<string, string>();
  /** Background `report ask` calls: tool call id -> title, then task id -> title until they end. */
  const askTitles = new Map<string, string>();
  const asking = new Map<string, string>();
  let unlogged: string[] = [];
  let waitSentOff = false;
  const spoke = (one: Omit<Said, 'at'>, at: string): void => {
    said.push({ ...one, at: Date.parse(at) }); lastMessage = ''; heard = true;
    reportAttempt?.since.push(one.how === 'typed' ? `USER: ${one.text}` : `USER, in the prompt tool, to "${one.asked}": ${one.text}`);
  };
  for (const line of lines(transcript)) {
    const entry = JSON.parse(line);
    const content = entry.message?.content;
    if (entry.type === 'user' && !entry.isMeta && !entry.isCompactSummary) {
      ended = false;
      const typed = (typeof content === 'string' ? content : (content ?? []).filter((part: { type: string }) => part.type === 'text').map((part: { text: string }) => part.text).join('\n'))
        .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
      // A command's output, a task's notice, an interruption: the harness wrote those, not the user.
      if (typed && !typed.startsWith('<') && !typed.startsWith('[Request interrupted')) spoke({ how: 'typed', text: typed }, entry.timestamp);
      for (const [asked, text] of Object.entries(entry.toolUseResult?.answers ?? {})) spoke({ how: 'prompt-tool', text: String(text), asked }, entry.timestamp);
      // What a `report ask` answered, wherever the agent first read it (a foreground call, or a background task's output):
      // the chat about it starts here.
      for (const part of Array.isArray(content) ? content : []) {
        if (part.type !== 'tool_result') continue;
        const answer = typeof part.content === 'string' ? part.content : (part.content ?? []).map((one: { text?: string }) => one.text ?? '').join('\n');
        if (/: NOT asked: |waiting for the user's pick on the dashboard/.test(answer)) reportAttempt = { answer: answer.slice(0, 4000), since: [] };
        const started = /^Command running in background with ID: (\w+)/.exec(answer);
        if (started) running.set(started[1]!, described.get(part.tool_use_id) ?? 'a background shell');
        if (started && askTitles.has(part.tool_use_id)) asking.set(started[1]!, askTitles.get(part.tool_use_id)!);
        // Stopped by the agent: no end notice follows.
        const stopped = /Successfully stopped task: (\w+)/.exec(answer);
        if (stopped) { running.delete(stopped[1]!); asking.delete(stopped[1]!); }
      }
    }
    // Typed while the agent was working: Claude Code hands it over mid-turn, as an attachment.
    const queued = entry.type === 'attachment' && entry.attachment?.type === 'queued_command' && entry.attachment.origin?.kind === 'human' ? entry.attachment.prompt : undefined;
    if (typeof queued === 'string' && queued.trim()) {
      // The same words may also arrive as a user entry: once is enough.
      if (!said.some((one) => one.text === queued.trim())) spoke({ how: 'typed', text: queued.trim() }, entry.timestamp);
      lastMessage = '';
      ended = false;
    }
    // A background shell's end notice, queued the moment it ends (it reaches the agent later, as a user entry).
    if (entry.type === 'queue-operation' || entry.type === 'user') for (const [, id] of String(entry.content ?? (typeof content === 'string' ? content : '')).matchAll(/<task-id>(\w+)<\/task-id>/g)) { running.delete(id!); asking.delete(id!); }
    if (entry.type === 'attachment' && entry.attachment?.type === 'hook_blocking_error' && entry.attachment.hookEvent === 'Stop') heard = false;
    if (entry.type === 'assistant' && Array.isArray(content)) {
      const text = content.filter((part: { type: string }) => part.type === 'text').map((part: { text: string }) => part.text).join('\n').trim();
      ended = !!text;
      if (text) lastMessage = text;
      if (text) reportAttempt?.since.push(`AGENT: ${text}`);
      for (const part of content) {
        if (part.type === 'tool_use' && part.input?.run_in_background === true) {
          described.set(part.id, String(part.input.description ?? part.input.command ?? ''));
          const ask = /report ask\b[^\n]*?--report[ =]['"]?([\w.-]+)(?:[^\n]*?--artifact-title[ =](?:"([^"]+)"|'([^']+)'))?/.exec(String(part.input.command ?? ''));
          if (ask) askTitles.set(part.id, ask[2] ?? ask[3] ?? ask[1]!);
        }
        // What a heredoc writes is text, not a call: a script about `report ask` does not run one.
        // Read-only tools affect no one; a shell command, the check judges.
        if (part.type === 'tool_use' && !READ_ONLY.has(part.name)) {
          const input = part.input ?? {};
          // A command that logs covers what it does, and everything before it; a heredoc that mentions `coop log` does not log.
          // The script by any path: `scripts/coop log`, `$S/coop log` (a log through a variable went unseen, roman-cc 2026-12-16).
          if (/\/coop log\b/.test(String(input.command ?? '').replace(HEREDOC, ''))) unlogged = [];
          // Reading the log (`coop new`, `read`) never counts as a change (the user, 2026-12-15).
          else if (!/\/coop\b/.test(String(input.command ?? '').replace(HEREDOC, ''))) unlogged.push(`${part.name}: ${String(input.command ?? input.file_path ?? JSON.stringify(input)).replace(/\s+/g, ' ')}`);
        }
        const command = part.type === 'tool_use' && part.name === 'Bash' ? String(part.input?.command ?? '').replace(HEREDOC, '') : '';
        if (/scripts\/updates wait\b/.test(command)) waitSentOff = sendsOff(command) && part.input?.run_in_background !== true;
      }
    }
  }
  return { said, lastMessage, ended, heard, reportAttempt, running: [...running.values()], unlogged, asking: [...asking.values()], waitSentOff };
}

// `node context.ts <hook input as JSON>`: print the context a hook would get.
if (import.meta.main) console.log(JSON.stringify(loadContext(JSON.parse(process.argv[2] ?? '{}')), null, 2));
