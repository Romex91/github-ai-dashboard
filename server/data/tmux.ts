// tmux, for the terminals dialog and for the in-depth judge.
//
// A terminal here is a tmux SESSION that belongs to a checkout: one this file
// created there (tagged `@ghs_checkout`), or any session whose active pane sits
// inside that checkout — so one started by hand, from a shell or a picker,
// shows up as well. They live in the user's ordinary tmux server, on this
// machine or on the checkout's ssh host, and outlive the dashboard.
//
// The page talks to a session through tmux's CONTROL MODE (`tmux -C attach`):
// a text protocol over plain pipes. That is what lets a browser hold a live
// terminal with no pty and so with no native package — output arrives as
// `%output` lines, keys go back as `send-keys -H`, and `refresh-client -C`
// says how large the page's terminal is.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { runCmd, shq, ssh, SSH_OPTIONS } from '../lib/helpers.ts';
import { claudeEnv } from './ai-status.ts';
import { prompts } from './prompts.ts';
import { parseCloneAddr, type TmuxSession } from '../../shared/types.ts';

/** tmux exits 1 with one of these when there is simply no session anywhere. Anything else is a real failure. */
const NO_SERVER = /no server running|error connecting to [^\n]*\((?:No such file or directory|Connection refused)\)/;
/** How much of a terminal the judge and the namer read. */
const LOG_LINES = 80;
/** A shell that has only printed its prompt has nothing to be named after. */
const NAMEABLE_LINES = 3;

function tmux(host: string | null, args: string[], reason: string): Promise<string> {
  return host ? ssh(host, ['tmux', ...args].map(shq).join(' '), { reason }) : runCmd('tmux', args, { reason });
}

/** The terminals of the checkout at `addr` (a clone address), oldest first. */
export async function sessions(addr: string): Promise<TmuxSession[]> {
  const { host, path } = parseCloneAddr(addr);
  const fields = ['#{session_id}', '#{session_name}', '#{pane_id}', '#{pane_current_path}', '#{@ghs_checkout}', '#{@ghs_autoname}'];
  const out = await tmux(host, ['list-panes', '-a', '-f', '#{&&:#{window_active},#{pane_active}}', '-F', fields.join('\t')], `terminals in ${addr}`)
    .catch((err: Error) => { if (NO_SERVER.test(err.message)) return ''; throw err; });
  return out.split('\n').filter(Boolean)
    .map((line) => line.split('\t'))
    .filter(([, , , cwd = '', checkout]) => checkout === path || cwd === path || cwd.startsWith(`${path}/`))
    .map(([id = '', name = '', pane = '', , , auto]) => ({ id, name, pane, placeholder: auto === '1' }))
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

async function requireSession(addr: string, id: string): Promise<TmuxSession> {
  const session = (await sessions(addr)).find((entry) => entry.id === id);
  if (!session) throw new Error(`No terminal ${id} in ${addr}. It may have exited; reopen the dialog.`);
  return session;
}

/** A new terminal in the checkout: the user's login shell, under a placeholder name until there is something to name it after. */
export async function createSession(addr: string): Promise<void> {
  const { host, path } = parseCloneAddr(addr);
  const name = `new-terminal-${randomBytes(2).toString('hex')}`;
  const id = await tmux(host, ['new-session', '-d', '-P', '-F', '#{session_id}', '-s', name, '-c', path, '-x', '120', '-y', '32'], `new terminal in ${addr}`);
  await tmux(host, ['set-option', '-t', id, '@ghs_checkout', path, ';', 'set-option', '-t', id, '@ghs_autoname', '1'], 'tag the terminal with its checkout');
}

export async function killSession(addr: string, id: string): Promise<void> {
  const session = await requireSession(addr, id);
  await tmux(parseCloneAddr(addr).host, ['kill-session', '-t', session.id], `kill terminal ${session.name}`);
}

/** The last lines on a terminal, as text. */
async function log(host: string | null, session: TmuxSession): Promise<string> {
  const out = await tmux(host, ['capture-pane', '-p', '-J', '-S', `-${LOG_LINES}`, '-t', session.pane], `read terminal ${session.name}`);
  return out.split('\n').map((line) => line.trimEnd()).filter(Boolean).slice(-LOG_LINES).join('\n');
}

/**
 * What the terminals of a checkout show, for the in-depth judge's prompt. Empty
 * when there are none — and when the machine has no tmux at all, which is an
 * ordinary machine and not a failure of the judgement.
 */
export async function terminalLogs(addr: string): Promise<string> {
  const { host } = parseCloneAddr(addr);
  const installed = await tmux(host, ['-V'], 'is tmux installed').then(() => true, () => false);
  if (!installed) return '';
  const parts: string[] = [];
  for (const session of await sessions(addr)) {
    const text = await log(host, session);
    if (text) parts.push(`## Terminal "${session.name}"\n\n\`\`\`\n${text}\n\`\`\``);
  }
  return parts.join('\n\n');
}

/**
 * Have claude name a terminal after what is going on in it, and rename the
 * session to that. The editable prompt says what a good name is; that the
 * answer is a few words joined by dashes is enforced here, on whatever comes back.
 */
export async function nameSession(addr: string, id: string): Promise<void> {
  const { host } = parseCloneAddr(addr);
  const session = await requireSession(addr, id);
  const text = await log(host, session);
  const raw = await runCmd('claude', ['-p', '--model', 'haiku'], {
    stdin: `${prompts.text('terminalName')}\n\nAnswer with the name alone: 2 to 4 lowercase words joined by "-".\n\n# The terminal\n\n${text || '(nothing on screen yet)'}\n`,
    env: claudeEnv(),
    reason: `name terminal ${session.name}`,
  });
  // tmux itself refuses "." and ":" in a session name.
  const wanted = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!wanted) throw new Error(`claude gave no usable name for terminal ${session.name}: ${raw.slice(0, 200)}`);
  const taken = new Set((await tmux(host, ['list-sessions', '-F', '#{session_name}'], 'names in use')).split('\n'));
  taken.delete(session.name);
  let name = wanted;
  for (let n = 2; taken.has(name); n++) name = `${wanted}-${n}`;
  await tmux(host, ['rename-session', '-t', session.id, name, ';', 'set-option', '-t', session.id, '@ghs_autoname', '0'], `rename terminal to ${name}`);
}

/** Name every terminal of the checkout that still carries its placeholder and has something on it. True when any name changed. */
export async function namePlaceholders(addr: string): Promise<boolean> {
  const { host } = parseCloneAddr(addr);
  let renamed = false;
  for (const session of await sessions(addr)) {
    if (!session.placeholder) continue;
    if ((await log(host, session)).split('\n').length < NAMEABLE_LINES) continue;
    await nameSession(addr, session.id);
    renamed = true;
  }
  return renamed;
}

// ── a live terminal ──────────────────────────────────────────────────────────

/** `%output` data: every byte below 32, and the backslash, arrives as `\ooo`. */
function unescape(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length);
  let n = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 0x5c && i + 3 < data.length) {
      out[n++] = parseInt(data.toString('latin1', i + 1, i + 4), 8);
      i += 3;
    } else {
      out[n++] = data[i]!;
    }
  }
  return out.subarray(0, n);
}

const size = (cols: number, rows: number): string =>
  `${Math.min(Math.max(Math.round(cols) || 80, 20), 500)}x${Math.min(Math.max(Math.round(rows) || 24, 5), 200)}`;

/** One page's hold on one terminal: a control-mode client, and what it is told. */
class Attached {
  readonly sid = randomUUID();
  private readonly child: ChildProcess;
  private readonly pane: string;
  /** What to do with each command's reply, in the order the commands were sent — replies come back in that order. */
  private readonly replies: ((lines: string[], ok: boolean) => void)[] = [];
  private pending = Buffer.alloc(0);
  private block: string[] | null = null;
  /** False until the screen as it stood has been sent: output from before that is already in it. */
  private primed = false;
  private stderr = '';
  private ended = false;
  private readonly onData: (bytes: Buffer) => void;
  private readonly onEnd: (reason: string, failed: boolean) => void;

  constructor(
    host: string | null,
    session: TmuxSession,
    cols: number,
    rows: number,
    onData: (bytes: Buffer) => void,
    onEnd: (reason: string, failed: boolean) => void,
  ) {
    this.onData = onData;
    this.onEnd = onEnd;
    this.pane = session.pane;
    const command = ['tmux', '-C', 'attach-session', '-t', session.id];
    this.child = host
      ? spawn('ssh', [...SSH_OPTIONS, '--', host, command.map(shq).join(' ')], { stdio: 'pipe' })
      : spawn(command[0]!, command.slice(1), { stdio: 'pipe' });
    this.child.stdout!.on('data', (chunk: Buffer) => this.read(chunk));
    this.child.stderr!.on('data', (chunk: Buffer) => { this.stderr += chunk; });
    this.child.on('error', (err) => this.end(`could not start tmux: ${err.message}`, true));
    this.child.on('close', (code) => this.end(this.stderr.trim() || `tmux exited with code ${code}`, code !== 0));
    // A stdin that closes under a write is the child having gone, which `close` reports.
    this.child.stdin!.on('error', () => {});

    // The attach itself answers first, with an empty block.
    this.replies.push(() => {});
    this.command(`refresh-client -C ${size(cols, rows)}`);
    // The screen as it stands, then the cursor: a shell sitting at its prompt
    // prints nothing more, so without these the page would show an empty box.
    this.command(`capture-pane -p -e -t ${this.pane}`, (lines) => {
      this.onData(Buffer.from(`\x1b[2J\x1b[H${lines.join('\r\n')}`));
    });
    this.command(`display-message -p -t ${this.pane} '#{cursor_x} #{cursor_y}'`, (lines) => {
      const [x = 0, y = 0] = (lines[0] ?? '').split(' ').map(Number);
      this.onData(Buffer.from(`\x1b[${y + 1};${x + 1}H`));
      this.primed = true;
    });
  }

  private command(line: string, onReply: (lines: string[]) => void = () => {}): void {
    this.replies.push((lines, ok) => {
      if (ok) onReply(lines);
      else console.error(`tmux refused "${line}":`, lines.join(' '));
    });
    this.child.stdin!.write(`${line}\n`);
  }

  private read(chunk: Buffer): void {
    this.pending = Buffer.concat([this.pending, chunk]);
    for (let at = this.pending.indexOf(0x0a); at !== -1; at = this.pending.indexOf(0x0a)) {
      this.line(this.pending.subarray(0, at));
      this.pending = this.pending.subarray(at + 1);
    }
  }

  private line(line: Buffer): void {
    const text = line.toString('latin1');
    if (this.block) {
      const closing = /^%(end|error) /.exec(text);
      if (!closing) { this.block.push(line.toString('utf8')); return; }
      const lines = this.block;
      this.block = null;
      this.replies.shift()?.(lines, closing[1] === 'end');
    } else if (text.startsWith('%begin ')) {
      this.block = [];
    } else if (text.startsWith(`%output ${this.pane} `)) {
      if (this.primed) this.onData(unescape(line.subarray(`%output ${this.pane} `.length)));
    } else if (text.startsWith('%exit')) {
      // The session is gone — its shell exited, or it was killed. Not a failure.
      this.end(text.slice('%exit'.length).trim() || 'the terminal exited', false);
    }
  }

  private end(reason: string, failed: boolean): void {
    if (this.ended) return;
    this.ended = true;
    attached.delete(this.sid);
    this.onEnd(reason, failed);
  }

  /** What was typed, as the bytes a terminal would send. */
  write(data: Buffer): void {
    for (let at = 0; at < data.length; at += 256) {
      const hex = [...data.subarray(at, at + 256)].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
      this.command(`send-keys -t ${this.pane} -H ${hex}`);
    }
  }

  resize(cols: number, rows: number): void {
    this.command(`refresh-client -C ${size(cols, rows)}`);
  }

  /** The page let go. The session stays; only this client leaves. */
  close(): void {
    this.ended = true;
    attached.delete(this.sid);
    this.child.stdin!.end();
    this.child.kill();
  }
}

/** Every live hold, by the id its page was given. The id is the only thing that lets a request type. */
const attached = new Map<string, Attached>();

/**
 * Attach to a terminal of the checkout. `onData` gets what to draw — first the
 * screen as it stands, then everything printed after; `onEnd` is called once,
 * when the terminal exits or the client fails.
 */
export async function attach(
  addr: string,
  id: string,
  cols: number,
  rows: number,
  onData: (bytes: Buffer) => void,
  onEnd: (reason: string, failed: boolean) => void,
): Promise<{ sid: string; close: () => void }> {
  const session = await requireSession(addr, id);
  const hold = new Attached(parseCloneAddr(addr).host, session, cols, rows, onData, onEnd);
  attached.set(hold.sid, hold);
  return { sid: hold.sid, close: () => hold.close() };
}

function held(sid: string): Attached {
  const hold = attached.get(sid);
  if (!hold) throw new Error('This terminal is no longer attached. Reopen the dialog.');
  return hold;
}

export const typeInto = (sid: string, data: Buffer): void => held(sid).write(data);
export const resize = (sid: string, cols: number, rows: number): void => held(sid).resize(cols, rows);
