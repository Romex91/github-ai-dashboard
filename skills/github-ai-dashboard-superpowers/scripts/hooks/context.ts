// context.ts — what both hooks know when they judge a turn: the checkout's
// dashboard folder (artifacts, answers, TODO list, cooperation log) and what
// the user said in this terminal's session. Read once per hook run; the rules
// the hooks judge it by are the .md files next to this one.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { newest, ownBranch } from './own-branch.ts';
import { openTasks, type Task } from './questions.ts';

/** What Claude Code hands every hook on stdin (the fields the hooks use). */
export interface HookInput {
  session_id: string;
  transcript_path: string;
  cwd: string;
  /** Stop only: the hook already sent this turn back once. */
  stop_hook_active?: boolean;
  last_assistant_message?: string;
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
  /** Behind another decision, or discarded there: the user never saw it (chain.ts). */
  queued: '' | 'behind' | 'discarded';
  /** What the user answered to its `report ask` (a pick, or their words): a report settled, not one still to judge. */
  answer?: string;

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
  /** The `/goal` the session works towards (Transcript.goal). */
  goal: string;
  /** The agent's text after the user's last words: what the turn is about to end on. */
  lastMessage: string;
  /** The background shells still running (Transcript.running). */
  running: string[];
  /** The agent's tool calls since its last `coop log` (Transcript.unlogged). */
  unlogged: string[];
  /** The reports a background `report ask` is checking (Transcript.asking). */
  asking: string[];
  /** The user's answers to its decisions, a pick or words, on every version: one asked again was answered before. */
  answers: { title: string; text: string; at: number }[];
  /** This terminal's artifacts, reports and answers to the user's questions among them. */
  artifacts: Artifact[];
  /** What the user asked this terminal's agent to do and it has not called done. */
  tasks: Task[];
  /** The checkout's TODO list, in order. */
  todo: TodoItem[];
  /** The last lines of the checkout's cooperation log: every agent, and the user's lines from every terminal. */
  cooperation: string[];
}

const SCRIPTS = join(import.meta.dirname, '..');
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
  const times = [...of.said.map((one) => one.at), ...of.answers.map((one) => one.at)].filter(Boolean).sort((a, b) => b - a);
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
    ...pick(readTranscript(input.transcript_path, input.last_assistant_message)),
    ...artifacts(join(dir, 'artifacts'), terminalId),
    tasks: openTasks({ dir, terminalId }),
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
 * name, with who gave it that name (`@ghs_autoname`, `@ghs_said`). Null outside a terminal the dashboard opened in a git checkout.
 */
export function terminalOf(input: Pick<HookInput, 'session_id' | 'cwd'>): { dir: string; terminalId: string; name: string; auto: string; said: string } | null {
  let pane: string, dir: string;
  try {
    pane = sh('dashboard-terminal', [input.session_id], input.cwd);
    dir = sh('checkout-dir', [], input.cwd);
  } catch {
    return null;
  }
  const [id = '', created = '', name = '', auto = '', said = ''] = sh('tmux', ['display-message', '-p', '-t', pane, '#{session_id}\t#{session_created}\t#S\t#{@ghs_autoname}\t#{@ghs_said}'], input.cwd).split('\t');
  return { dir, terminalId: `${id}@${created}`, name, auto, said };
}

const lines = (path: string): string[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : []);

/** An artifact's meta file: key=value lines, as scripts/artifact writes them. */
type Meta = Partial<Record<'title' | 'file' | 'open' | 'source' | 'created' | 'question' | 'terminal_id', string>>;
const meta = (path: string): Meta =>
  Object.fromEntries(lines(path).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));

function artifacts(store: string, terminalId: string): Pick<HookContext, 'artifacts' | 'answers'> {
  const newest = new Map<string, Artifact>();
  const answers: HookContext['answers'] = [];
  for (const id of existsSync(store) ? readdirSync(store).sort() : []) {
    const m = meta(join(store, id, 'meta'));
    if (m.terminal_id !== terminalId || !m.file || !m.title || !m.created || !m.source) continue;
    // A report has its text in the report.md next to it; everything else, attached by its path or piped, is the copy in `file/`.
    const report = m.open === 'dir/report.html';
    const body = report ? join(dirname(m.source), 'report.md') : join(store, id, 'file', m.file);
    const answered = join(store, id, 'answer');
    const answer = existsSync(answered) ? readFileSync(answered, 'utf8').trim() : undefined;
    if (answer !== undefined) answers.push({ title: m.title, text: answer, at: statSync(answered).mtimeMs });
    // Every answer, each version: the same question asked twice is answered twice. Of anything else, the newest version.
    newest.set(m.question ? id : m.file, {
      id,
      title: m.title,
      file: m.file,
      created: m.created,
      kind: m.question ? 'answer' : report ? 'report' : 'file',
      text: (report || TEXT_FILE.test(m.file)) && existsSync(body) ? readFileSync(body, 'utf8').slice(0, TEXT_LIMIT) : '',
      waiting: waits(join(store, id)),
      queued: !existsSync(join(store, id, 'queued')) ? '' : live(join(store, id)) ? 'behind' : 'discarded',
      ...(answer !== undefined && { answer }),
    });
  }
  return { artifacts: [...newest.values()], answers };
}

/** The decisions this terminal asked that still wait for the user's pick: their title and report name. */
export function waitingDecisions(input: Pick<HookInput, 'session_id' | 'cwd'>): { title: string; report: string }[] {
  const where = terminalOf(input);
  if (!where) return [];
  const store = join(where.dir, 'artifacts');
  // The dashboard counts versions by terminal and filename, including plain attachments.
  const newest = new Map<string, { id: string; title: string }>();
  for (const id of existsSync(store) ? readdirSync(store).sort() : []) {
    const m = meta(join(store, id, 'meta'));
    if (m.terminal_id !== where.terminalId || !m.file) continue;
    newest.set(m.file, { id, title: m.title ?? id });
  }
  return [...newest].filter(([, { id }]) => waits(join(store, id)))
    .map(([file, { title }]) => ({ title, report: basename(file, '.html') }));
}

/**
 * scripts/report ask writes `ask` into the artifact's folder, the dashboard `answer` on a pick, and report withdraw `stopped`.
 * An ask from before picks came by themselves carries the pid of the process that waited for it: gone, it waits no more.
 */
export function live(folder: string): boolean {
  if (!existsSync(join(folder, 'ask')) || existsSync(join(folder, 'answer')) || existsSync(join(folder, 'stopped'))) return false;
  const { pid } = JSON.parse(readFileSync(join(folder, 'ask'), 'utf8')) as { pid?: number };
  return !pid || spawnSync('kill', ['-0', String(pid)]).status === 0;
}
/** The user sees it: not behind another decision of its chain (chain.ts). */
export const waits = (folder: string): boolean => live(folder) && !existsSync(join(folder, 'queued'));

/** The session's transcript, as far as Claude Code has written it. */
/** A heredoc's body: text a command writes, not a command. */
const HEREDOC = /<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\1(?=\n|$)/g;
/** How Claude Code says that a call now runs in the background: sent there, moved there, or a subagent. */
const STARTED = /^(?:Command running in background with ID: |Command [^\n]*?moved to the background \(ID: |Async agent launched[\s\S]*?\nagentId: )(\w+)/;
/** Tools that only read: nothing they do can affect another agent. */
const READ_ONLY = new Set(['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'ToolSearch', 'TaskOutput', 'ListAgents', 'AskUserQuestion']);

export interface Transcript {
  lastMessageAt: number;
  said: Said[];
  /** The `/goal` the user set, until it is met, cleared or given up; empty without one. */
  goal: string;
  lastMessage: string;
  /** The transcript ends with the turn's text: a Stop hook can start before Claude Code wrote it. */
  ended: boolean;
  /** The user spoke after a Stop hook last sent the agent back (true when none did). */
  heard: boolean;
  /** The background shells this session started and that have not ended yet: what each was started to do. */
  running: string[];
  /** The agent's tool calls since its last `coop log` (all of them when it never logged), one line each, and those before it still running with no PID logged. */
  unlogged: string[];
  /** The reports a background `report ask` is checking right now, by the title they will be attached under. */
  asking: string[];
  /** Two terminals write into the file, and this one's newest message is not in it yet: whose words and edits are the last is unknown. */
  unsure: boolean;
}

/** A shell command that sends something off with `&`: not `&&`, `2>&1`, `&>` or `|&`. */
const sendsOff = (command: string): boolean => /&(\s|$)/.test(command.replace(/&&|[0-9]?>&[0-9]?|&>|\|&/g, ''));

/** How many PIDs a log line names: "PID 42", "PID $!", "PIDs 42, 43 and 44". What stands in brackets is about one of them. */
function pidsIn(line: string): number {
  const pid = /\$\([^)]*\)|\$!|\$\{?\w+\}?|\b\d{2,}\b/g;
  return [...line.replace(/(?<!\$)\([^()]*\)/g, '').matchAll(/\bPID(s?)\b((?:(?!\bPID)[^.;])*)/gi)]
    .reduce((sum, [, many, after]) => sum + (many ? after!.match(pid)?.length ?? 0 : Number(/^[\s:=#]*(\$|\d{2,})/.test(after!))), 0);
}
/** A command up to where it waits for its own `&` jobs or kills them: those have ended when it returns. */
const ENDS_JOBS = /^[\s\S]*(?:^|[;&|(\n])\s*(?:wait|kill(?! -0))\b/;
/** Left running, but nothing another agent would kill. */
const LISTENS = /\breport ask\b|\/coop monitor\b|^\s*(sleep|tail)\b/;

/** When each process a Claude session started began, by the session's id: Claude Code puts it in the environment of all it runs. Nothing else of the environment is kept: it holds secrets. */
function startedBySession(): Map<string, number[]> {
  const began = new Map<string, number[]>();
  const all = execFileSync('ps', ['axeww', '-o', 'lstart=,command='], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const line of all.split('\n')) {
    const session = / CLAUDE_CODE_SESSION_ID=([\w-]+)/.exec(line)?.[1];
    if (session) began.set(session, [...began.get(session) ?? [], Date.parse(line.trim().split(/\s+/).slice(0, 5).join(' '))]);
  }
  return began;
}

const pick = ({ said, goal, lastMessage, running, unlogged, asking }: Transcript): Pick<HookContext, 'said' | 'goal' | 'lastMessage' | 'running' | 'unlogged' | 'asking'> => ({ said, goal, lastMessage, running, unlogged, asking });

/** What Claude Code itself writes as the user: `<task-notification>`, `<local-command-stdout>`. A `<Button>` or a `<div>` is the user's word. */
const HARNESS = /^<[a-z]+(?:-[a-z]+)+[\s>]/;

/** `last`: the newest message of this terminal's agent, which tells its part of a session two terminals have open. */
export function readTranscript(transcript: string, last?: string): Transcript {
  const said: Said[] = [];
  let goal = '';
  let lastMessage = '';
  let lastMessageAt = 0;
  let ended = false;
  let heard = true;
  /** Background shells and subagents: tool call id -> what it does, then task id -> what it does, until its end notice. */
  const described = new Map<string, string>();
  const running = new Map<string, string>();
  /** Background `report ask` calls: tool call id -> title, then task id -> title until they end. */
  const askTitles = new Map<string, string>();
  const asking = new Map<string, string>();
  /** `left`: it was left running, in the background or with `&`; `logged`: a later log line named no PID. */
  let calls: { id: string; tool: string; text: string; left: boolean; session: string; at: number; logged?: boolean }[] = [];
  /** When each call returned: what it left running had started by then. */
  const returned = new Map<string, number>();
  let processes: Map<string, number[]> | null = null;
  /** Background shells: task id -> tool call id, and the calls whose shell has ended. */
  const callOf = new Map<string, string>();
  const over = new Set<string>();
  // Ended by its notice, or with no process left. A command that sent its server off with `&` gets no notice, nor does one that
  // ended with its session: an agent was asked for the PIDs of 13 such at every stop (the user, 2026-12-23). `ps` tells whole seconds.
  const gone = ({ id, session, at }: (typeof calls)[number]): boolean => over.has(id)
    || !(processes ??= startedBySession()).get(session)?.some((began) => began >= at - 1000 && began <= (returned.get(id) ?? Infinity) + 1000);
  const spoke = (one: Omit<Said, 'at'>, at: string): void => {
    said.push({ ...one, at: Date.parse(at) }); lastMessage = ''; heard = true;
  };
  const written = lines(transcript);
  // Its last line may still be on its way to the file.
  const entries = written.flatMap((line, n) => { try { return [JSON.parse(line)]; } catch (err) { if (n < written.length - 1) throw err; return []; } });
  for (const entry of ownBranch(entries, last)) {
    const content = entry.message?.content;
    if (entry.type === 'user' && !entry.isMeta && !entry.isCompactSummary) {
      ended = false;
      const typed = (typeof content === 'string' ? content : (content ?? []).filter((part: { type: string }) => part.type === 'text').map((part: { text: string }) => part.text).join('\n'))
        .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
      // A command's output, a task's notice, an interruption: the harness wrote those, not the user.
      if (typed && !HARNESS.test(typed) && !typed.startsWith('[Request interrupted')) spoke({ how: 'typed', text: typed }, entry.timestamp);
      for (const [asked, text] of Object.entries(entry.toolUseResult?.answers ?? {})) spoke({ how: 'prompt-tool', text: String(text), asked }, entry.timestamp);
      for (const part of Array.isArray(content) ? content : []) {
        if (part.type !== 'tool_result') continue;
        returned.set(part.tool_use_id, Date.parse(entry.timestamp));
        const answer = typeof part.content === 'string' ? part.content : (part.content ?? []).map((one: { text?: string }) => one.text ?? '').join('\n');
        const started = STARTED.exec(answer);
        if (started) callOf.set(started[1]!, part.tool_use_id);
        if (started) running.set(started[1]!, described.get(part.tool_use_id) ?? 'a background shell');
        if (started && askTitles.has(part.tool_use_id)) asking.set(started[1]!, askTitles.get(part.tool_use_id)!);
        // Stopped by the agent: no end notice follows.
        const stopped = /Successfully stopped task: (\w+)/.exec(answer);
        if (stopped) { running.delete(stopped[1]!); asking.delete(stopped[1]!); over.add(callOf.get(stopped[1]!) ?? ''); }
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
    if (entry.type === 'queue-operation' || entry.type === 'user') for (const [, id] of String(entry.content ?? (typeof content === 'string' ? content : '')).matchAll(/<task-id>(\w+)<\/task-id>/g)) { running.delete(id!); asking.delete(id!); over.add(callOf.get(id!) ?? ''); }
    // A `/goal` is no message of the user's: Claude Code writes it down, and each verdict on it, as an attachment.
    if (entry.type === 'attachment' && entry.attachment?.type === 'goal_status') goal = entry.attachment.met || entry.attachment.failed ? '' : entry.attachment.condition;
    if (entry.type === 'attachment' && entry.attachment?.type === 'hook_blocking_error' && entry.attachment.hookEvent === 'Stop') heard = false;
    if (entry.type === 'assistant' && Array.isArray(content)) {
      const text = content.filter((part: { type: string }) => part.type === 'text').map((part: { text: string }) => part.text).join('\n').trim();
      ended = !!text;
      if (text) { lastMessage = text; lastMessageAt = Date.parse(entry.timestamp) || 0; }
      for (const part of content) {
        // Any call: Claude Code moves a slow command to the background by itself.
        if (part.type === 'tool_use') {
          described.set(part.id, String(part.input?.description ?? part.input?.command ?? ''));
          const ask = /report ask\b[^\n]*?--report[ =]['"]?[\w.-]+['"]?(?:\s+--report[ =]['"]?[\w.-]+['"]?)*(?:[^\n]*?--artifact-title[ =](?:"([^"]+)"|'([^']+)'))?/.exec(String(part.input?.command ?? ''));
          // Several asked together are named in the one call.
          if (ask) askTitles.set(part.id, ask[1] ?? ask[2] ?? [...ask[0].matchAll(/--report[ =]['"]?([\w.-]+)/g)].map(([, name]) => name).join(', '));
        }
        // What a heredoc writes is text, not a call: a script about `report ask` does not run one.
        // Read-only tools affect no one; a shell command, the check judges.
        if (part.type === 'tool_use' && !READ_ONLY.has(part.name)) {
          const input = part.input ?? {};
          // A command that logs covers what it does, and everything before it; a heredoc that mentions `coop log` does not log.
          // The script by any path: `scripts/coop log`, `$S/coop log` (a log through a variable went unseen, roman-cc 2026-12-16).
          const ran = String(input.command ?? '').replace(HEREDOC, '');
          const call = { id: String(part.id), session: String(entry.sessionId ?? ''), at: Date.parse(entry.timestamp), tool: String(part.name), text: String(input.command ?? input.file_path ?? JSON.stringify(input)).replace(/\s+/g, ' '),
            left: input.run_in_background === true || sendsOff(ran.replace(/"[^"]*"|'[^']*'/g, '').replace(ENDS_JOBS, '')) };
          if (/\/coop log\b/.test(ran)) {
            // But what is still running stays until its PID is logged, so another agent can kill it (the user, 2026-12-23).
            // Each needs its own: a line that names fewer settles the latest started.
            const left = [...calls, call].filter((one) => one.left && !LISTENS.test(one.text) && !gone(one));
            calls = left.slice(0, Math.max(0, left.length - pidsIn(ran.slice(ran.search(/\/coop log\b/))))).map((one) => ({ ...one, logged: true }));
          }
          // Reading the log (`coop new`, `read`) never counts as a change (the user, 2026-12-15).
          else if (!/\/coop\b/.test(ran)) calls.push(call);
        }
      }
    }
  }
  const unlogged = calls.filter((one) => !(one.logged && gone(one)))
    .map((one) => `${one.tool}${!one.left ? '' : gone(one) ? ' (in the background, ended)' : ' (in the background)'}: ${one.text}`);
  // The message handed to the hook is this terminal's for sure, in the file yet or not.
  const unsure = !!last?.trim() && !newest(entries, last) && ownBranch(entries, lastMessage).length < entries.length;
  if (last?.trim()) { lastMessage = last.trim(); ended = !!newest(entries, last); }
  return { said, goal, lastMessage, lastMessageAt, ended, heard, running: [...running.values()], unlogged, asking: [...asking.values()], unsure };
}

// `node context.ts <hook input as JSON>`: print the context a hook would get.
if (import.meta.main) console.log(JSON.stringify(loadContext(JSON.parse(process.argv[2] ?? '{}')), null, 2));
