import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { parseCloneAddr } from '../../shared/types.ts';
import { heard } from './ssh-reach.ts';

/** One finished external command, as the syscall log records it. */
export interface CmdLogEntry {
  cmd: string;
  duration: number;
  startTime: number;
  ok: boolean;
  pwd: string;
  reason: string | null;
  error?: string;
}

export interface RunCmdOptions {
  stdin?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  reason?: string;
  timeout?: number;
  /** What the syscall log calls this command, when the argv itself is noise — see ssh(). */
  display?: string;
}

export const CMD_TIMEOUT = 60000;

/** The variables AI coding agents set in their shells. */
export const AGENT_ENV = ['AGENT', 'AI_AGENT', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX', 'CODEX_CLI', 'CODEX_SANDBOX', 'CODEX_THREAD_ID',
  'CURSOR_AGENT', 'GEMINI_CLI', 'CLINE_ACTIVE', 'OPENCODE', 'OPENCODE_CLIENT', 'AMP_CURRENT_THREAD_ID', 'AUGMENT_AGENT', 'KIRO_AGENT_PATH', 'TRAE_AI_SHELL_ID'];

// A server an agent restarted inherits that agent's shell, and hands it on to
// everything it starts: a VS Code opened from the dashboard would open every
// terminal as "an agent's shell", and Claude Code started there would think it
// runs inside another. The
// server is nobody's agent, so it drops the marks once, before any command runs.
for (const name of AGENT_ENV) delete process.env[name];

type CmdLogSink = (entry: CmdLogEntry) => void;
const cmdLogStorage = new AsyncLocalStorage<{ onLog: CmdLogSink }>();

/** The time of day, to the millisecond, that starts every line this server logs about its work: it matches the log to what the user did. */
export function logTime(): string {
  const now = new Date();
  return `${now.toTimeString().slice(0, 8)}.${String(now.getMilliseconds()).padStart(3, '0')}`;
}

export function runWithCmdLog<T>(onLog: CmdLogSink, fn: () => T): T {
  return cmdLogStorage.run({ onLog }, fn);
}

export function runCmd(
  bin: string,
  args: string[],
  { stdin, env: cmdEnv, cwd, reason, timeout = CMD_TIMEOUT, display }: RunCmdOptions = {},
): Promise<string> {
  const cmd = display ?? `${bin} ${args.join(' ')}`;
  console.log(`${logTime()} runCmd > ${cmd}`);
  const startTime = Date.now();
  return new Promise<string>((resolve, reject) => {
    const child = spawn(bin, args, { cwd, env: cmdEnv, stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    // Its own flag, not the exit code: ssh answers SIGTERM by exiting 255, which
    // read as "Exit code 255", the command failing on the host.
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      console.log(`${logTime()} runCmd ! no answer in ${timeout / 1000}s, stopping it: ${cmd}`);
      child.kill('SIGTERM');
      setTimeout(() => { child.kill('SIGKILL'); }, 2000);
    }, timeout);
    if (stdin) {
      // A child that exits before it has read its input — ssh refusing a host,
      // a binary that dies at once — closes the pipe under this write. That
      // surfaces as an 'error' on the STREAM, and an 'error' nobody listens for
      // exits the process: one bad ssh host took the whole dashboard down. The
      // child's own `close` below reports the failure, with its stderr.
      child.stdin?.on('error', () => {});
      child.stdin?.write(stdin);
      child.stdin?.end();
    }
    let stdout = '', stderr = '';
    // Decoded as one text: a letter of several bytes split between two chunks came out broken, and was saved so (2026-12-25).
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    // A command given up on is done when its ssh exits: 'close' waits for its
    // output pipes, which the shared ssh connection (ControlMaster) holds open
    // until the REMOTE command ends — a hung `git fetch` held its click 70s.
    let done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const duration = Date.now() - startTime;
      // The finish line with its time: bin/profile.mjs reads these to say where the server's seconds went.
      console.log(`${logTime()} runCmd < ${duration}ms ${code === 0 ? 'ok' : 'failed'} ${cmd}`);
      const entry: CmdLogEntry = { cmd, duration, startTime, ok: code === 0, pwd: cwd || process.cwd(), reason: reason || null };
      // What the command said about failing. stdout too: `claude -p` prints an
      // API error there, and a warning on stderr (a settings rule it dislikes)
      // was all the page ever showed for a row that failed for another reason.
      const said = [stderr.trim(), stdout.trim() && `stdout: ${stdout.trim().slice(-500)}`].filter(Boolean).join('\n') || `Exit code ${code}`;
      if (code !== 0) entry.error = said;
      cmdLogStorage.getStore()?.onLog?.(entry);
      if (code === 0) resolve(stdout.trim());
      // `said` apart from the message, which leads with the whole command: a
      // terminal that cannot connect shows only why (tmux.ts, keepAttached).
      // No exit code for a timeout, even ssh's 255: ssh() reads 255 as the host being unreachable.
      else if (timedOut) reject(Object.assign(new Error(`Command timed out after ${timeout / 1000}s: ${cmd}`), { exitCode: null, said: `No answer in ${timeout / 1000}s.` }));
      else reject(Object.assign(new Error(`Command failed: ${cmd}\n${said}`), { exitCode: code, said }));
    };
    child.on('exit', (code) => { if (timedOut) finish(code); });
    child.on('close', finish);
    child.on('error', (err) => {
      clearTimeout(timer);
      const entry: CmdLogEntry = { cmd, duration: Date.now() - startTime, startTime, ok: false, pwd: cwd || process.cwd(), reason: reason || null, error: err.message };
      cmdLogStorage.getStore()?.onLog?.(entry);
      reject(Object.assign(new Error(`Command failed: ${cmd}\n${err.message}`), { said: err.message }));
    });
  });
}

/** A string as ONE word of a POSIX shell command line. */
export function shq(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/**
 * What every ssh call carries.
 *
 * BatchMode: never prompt. This is a server with no terminal — a host that
 * wants a password or a host-key answer must FAIL, at once, instead of hanging
 * until the timeout.
 *
 * The Control* three share one connection per host: the first call opens it,
 * later ones ride it for ten minutes. A walk is one call, but a picker scan is
 * several per clone, and a fresh handshake for each is seconds against
 * milliseconds. Windows' OpenSSH has no connection sharing, so it goes without.
 */
export const SSH_OPTIONS = [
  '-o', 'BatchMode=yes',
  '-o', 'ConnectTimeout=10',
  ...(process.platform === 'win32' ? [] : [
    '-o', 'ControlMaster=auto',
    '-o', 'ControlPath=~/.ssh/github-ai-dashboard-%C',
    '-o', 'ControlPersist=10m',
  ]),
];

/**
 * Run a shell command line on `host`. ssh hands it to the remote user's shell
 * as one string, so every word that is data has to go through shq().
 */
export function ssh(host: string, script: string, options: RunCmdOptions = {}): Promise<string> {
  // `--` so a host can never be read as an option, whatever reached this far.
  return runCmd('ssh', [...SSH_OPTIONS, '--', host, script], { display: `ssh ${host} ${script}`, ...options }).then(
    (out) => { heard(host, null); return out; },
    (err: unknown) => {
      const { exitCode, said } = err as { exitCode?: unknown; said?: string };
      // A timeout (no exit code) says nothing about the host; any other exit code is the command failing ON it.
      if (typeof exitCode === 'number') heard(host, exitCode === 255 ? (said || 'ssh could not reach it') : null);
      throw err;
    },
  );
}

/**
 * A long-lived ssh to `host` — a terminal, a host's watch, a link — that
 * reports to the one record of reaching hosts (ssh-reach.ts) as ssh() does:
 * reached at its first output, not reached when ssh exits 255, with the last
 * of what it wrote on stderr. `extra` are ssh options of its own; `command`
 * runs on the host (none: `-N`, a link only). Its stderr is the caller's to
 * read too, on `stderr` here.
 */
export function spawnSsh(host: string, extra: string[], command: string | null, options: SpawnOptions = {}): ChildProcess & { stderrText: () => string } {
  // The caller's options first: ssh keeps the FIRST value it is given for an option, so a link's
  // `ControlPath=none` must come before SSH_OPTIONS' shared master, or its forwards go into that
  // master and outlive the dashboard that asked for them.
  const child = spawn('ssh', [...extra, ...SSH_OPTIONS, '--', host, ...(command === null ? [] : [command])], { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr!.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-4000); });
  child.stdout!.once('data', () => heard(host, null));
  child.on('close', (code) => { if (code === 255) heard(host, stderr.trim() || 'ssh could not reach it'); });
  return Object.assign(child, { stderrText: () => stderr });
}

/**
 * ssh could not reach the host, as opposed to the command failing there: ssh
 * exits 255 for its own failures (no such name, refused, no route, the
 * connection dropped). Often only for a moment — a laptop just woke, the VPN
 * is still coming up — so it is worth asking again (retryUnreachable).
 */
export function sshUnreachable(err: unknown): boolean {
  return (err as { exitCode?: unknown }).exitCode === 255;
}

/** ssh could not reach the host, or gave no answer in time (a laptop that just fell asleep): the command may have run there or not. */
export function notReached(err: unknown): boolean {
  return sshUnreachable(err) || (err as { exitCode?: unknown }).exitCode === null;
}

/** The pauses before each new try of a host ssh could not reach: about 20 s in all. */
const UNREACHABLE_RETRIES_MS = [2_000, 5_000, 15_000];

/**
 * `work` against `host`, tried again while ssh cannot reach the host
 * (sshUnreachable), after each pause of UNREACHABLE_RETRIES_MS. Any other
 * failure, and the last one, is thrown as it is.
 */
export function retryUnreachable<T>(host: string, what: string, work: () => Promise<T>, pauses = UNREACHABLE_RETRIES_MS): Promise<T> {
  if (!pauses.length) return work();
  const [pause, ...rest] = pauses as [number, ...number[]];
  return work().catch((err: unknown) => {
    if (!sshUnreachable(err)) throw err;
    console.log(`ssh host ${host}: ${what} could not reach it; trying again in ${pause / 1000}s`);
    return new Promise<void>((resolve) => setTimeout(resolve, pause)).then(() => retryUnreachable(host, what, work, rest));
  });
}

/**
 * How shOn() starts a script: read it from stdin into a file, then run the
 * file. Not `sh -c <script>`: an argument has a cap (Linux: 128 KB for one),
 * and the skill install, which carries every file of the skills, outgrew it —
 * "Argument list too long", and no host got the skill. Not `sh -s` either: a
 * command in the script that reads stdin would eat the rest of the script.
 * `rc`, not `status`: zsh, a login shell an ssh command may land in, holds that name.
 */
const RUN_FROM_STDIN = 'f=$(mktemp) && cat > "$f" && { sh "$f"; rc=$?; rm -f "$f"; exit $rc; }';

/** Run a POSIX shell script on `host`, or on this machine when there is none. Any size: it travels on stdin. */
export function shOn(host: string | null, script: string, options: RunCmdOptions = {}): Promise<string> {
  if (options.stdin !== undefined) throw new Error('shOn() sends its script on stdin, so it cannot send another stdin too.');
  return host
    ? ssh(host, RUN_FROM_STDIN, { display: `ssh ${host} <a ${script.length}-byte script>`, ...options, stdin: script })
    : runCmd('sh', ['-c', RUN_FROM_STDIN], { display: `sh <a ${script.length}-byte script>`, ...options, stdin: script });
}

/**
 * Run a command in a clone, wherever it lives — the one place that decides
 * between a local spawn and ssh. `addr` is a clone address (see cloneAddr).
 */
export function runIn(addr: string, bin: string, args: string[], options: RunCmdOptions = {}): Promise<string> {
  const { host, path } = parseCloneAddr(addr);
  if (!host) return runCmd(bin, args, { ...options, cwd: path });
  return ssh(host, `cd ${shq(path)} && ${[bin, ...args].map(shq).join(' ')}`, options);
}

export async function gh(args: string[], { reason }: { reason?: string } = {}): Promise<string> {
  // Under twin-servers `gh` is proxied to a host that caps concurrency, so a
  // call can sit in the queue before running — give it the same longer budget
  // claude gets there. Local runs hit gh directly and keep the 60s default.
  const timeout = process.env.TWIN_SERVERS === 'true' ? 180000 : CMD_TIMEOUT;
  return runCmd('gh', args, { reason, timeout });
}

/** The run in flight under `key`, or the one `start` begins now: callers that ask for the same thing share one computation. */
export function coalesce<T>(inFlight: Map<string, Promise<T>>, key: string, start: () => Promise<T>): Promise<T> {
  const running = inFlight.get(key);
  if (running) return running;
  const run = start().finally(() => { inFlight.delete(key); });
  inFlight.set(key, run);
  return run;
}

export function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function daysSince(dateStr: string): number {
  return Math.floor((Date.now() - new Date(dateStr).getTime()) / 86_400_000);
}

export function daysClass(days: number): 'good' | 'warning' | 'bad' {
  if (days <= 3) return 'good';
  if (days <= 14) return 'warning';
  return 'bad';
}

// Defaults to now. Pass a time to state when DATA was fetched rather than when
// the page was rendered — after prefetching those are not the same moment.
export function todayStr(at = Date.now()) {
  const now = new Date(at);
  const offset = now.getTimezoneOffset();
  now.setMinutes(now.getMinutes() - offset);
  return now.toISOString().slice(0, 16).replace('T', ' ');
}

/** How long ago, in a few letters: "just now", "5m ago", "3h ago", "2d ago". */
export function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / (24 * 60))}d ago`;
}
