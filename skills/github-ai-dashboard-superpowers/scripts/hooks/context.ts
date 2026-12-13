// context.ts — what both hooks know when they judge a turn: the checkout's
// dashboard folder (artifacts, answers, TODO list, cooperation log) and what
// the user said in this terminal's session. Read once per hook run; the rules
// the hooks judge it by are the .md files next to this one.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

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
  title: string;
  file: string;
  /** ISO time of this version. */
  created: string;
  kind: 'report' | 'answer' | 'file';
  /** What is in it, as text: a report's markdown view, an answer, a text file. Empty for an image. */
  text: string;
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
  /** The user's words in this session: typed, and answers given in the prompt tool. */
  said: Said[];
  /** The agent's text after the user's last words: what the turn is about to end on. */
  lastMessage: string;
  /** This terminal's artifacts, reports and answers to the user's questions among them. */
  artifacts: Artifact[];
  /** The checkout's TODO list, in order. */
  todo: TodoItem[];
  /** The last lines of the checkout's cooperation log: every agent, and the user's lines from every terminal. */
  cooperation: string[];
}

const SCRIPTS = join(dirname(new URL(import.meta.url).pathname), '..');
const sh = (script: string, args: string[], cwd: string): string =>
  execFileSync('sh', [join(SCRIPTS, script), ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const TEXT_FILE = /\.(md|txt|log|json|diff|patch|csv)$/i;
const TEXT_LIMIT = 4000;
const COOPERATION_LINES = 40;

/**
 * The hook's context, or null outside a terminal the dashboard opened in a
 * git checkout: there the skill's rules are not in play.
 */
export function loadContext(input: HookInput): HookContext | null {
  let pane: string, dir: string;
  try {
    pane = sh('dashboard-terminal', [input.session_id], input.cwd);
    dir = sh('checkout-dir', [], input.cwd);
  } catch {
    return null;
  }
  const tmux = (format: string): string => sh('tmux', ['display-message', '-p', '-t', pane, format], input.cwd);
  const terminalId = `${tmux('#{session_id}')}@${tmux('#{session_created}')}`;
  return {
    dir,
    terminal: tmux('#S'),
    ...pick(readTranscript(input.transcript_path)),
    artifacts: artifacts(join(dir, 'artifacts'), terminalId),
    todo: lines(join(dir, 'todo.md')).flatMap((line) => {
      const [, mark, text] = /^- \[( |x)\] (.*)$/.exec(line) ?? [];
      return text === undefined ? [] : [{ done: mark === 'x', text }];
    }),
    cooperation: lines(join(dir, 'cooperation.md')).slice(-COOPERATION_LINES),
  };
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
    newest.set(m.file, {
      title: m.title,
      file: m.file,
      created: m.created,
      kind: m.question ? 'answer' : report ? 'report' : 'file',
      text: (report || TEXT_FILE.test(m.file)) && existsSync(body) ? readFileSync(body, 'utf8').slice(0, TEXT_LIMIT) : '',
    });
  }
  return [...newest.values()];
}

/** The session's transcript, as far as Claude Code has written it. */
export interface Transcript {
  said: Said[];
  lastMessage: string;
  /** The transcript ends with the turn's text: a Stop hook can start before Claude Code wrote it. */
  ended: boolean;
  /** The user spoke after a Stop hook last sent the agent back (true when none did). */
  heard: boolean;
}

const pick = ({ said, lastMessage }: Transcript): Pick<HookContext, 'said' | 'lastMessage'> => ({ said, lastMessage });

export function readTranscript(transcript: string): Transcript {
  const said: Said[] = [];
  let lastMessage = '';
  let ended = false;
  let heard = true;
  const spoke = (one: Omit<Said, 'at'>, at: string): void => { said.push({ ...one, at: Date.parse(at) }); lastMessage = ''; heard = true; };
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
    }
    // Typed while the agent was working: Claude Code hands it over mid-turn, as an attachment.
    const queued = entry.type === 'attachment' && entry.attachment?.type === 'queued_command' && entry.attachment.origin?.kind === 'human' ? entry.attachment.prompt : undefined;
    if (typeof queued === 'string' && queued.trim()) {
      // The same words may also arrive as a user entry: once is enough.
      if (!said.some((one) => one.text === queued.trim())) spoke({ how: 'typed', text: queued.trim() }, entry.timestamp);
      lastMessage = '';
      ended = false;
    }
    if (entry.type === 'attachment' && entry.attachment?.type === 'hook_blocking_error' && entry.attachment.hookEvent === 'Stop') heard = false;
    if (entry.type === 'assistant' && Array.isArray(content)) {
      const text = content.filter((part: { type: string }) => part.type === 'text').map((part: { text: string }) => part.text).join('\n').trim();
      ended = !!text;
      if (text) lastMessage = text;
    }
  }
  return { said, lastMessage, ended, heard };
}

// `node context.ts <hook input as JSON>`: print the context a hook would get.
if (import.meta.main) console.log(JSON.stringify(loadContext(JSON.parse(process.argv[2] ?? '{}')), null, 2));
