// tmux, for the terminals page and for the in-depth judge.
//
// A terminal here is a tmux SESSION tagged `@ghs_checkout`: one this file or the
// VS Code picker (scripts/tmux-picker.sh) created. It belongs to the checkout its tag names and
// to no other, wherever its shell has `cd`-ed since. Any other session, started by hand or by a script,
// is not the dashboard's: never listed, read, named or ended (the user, 2026-12-25). They live in the user's ordinary tmux server, on this
// machine or on the checkout's ssh host, and outlive the dashboard.
//
// The page talks to a session through tmux's CONTROL MODE (`tmux -C attach`):
// a text protocol over plain pipes. That is what lets a browser hold a live
// terminal with no pty and so with no native package — output arrives as
// `%output` lines, keys go back as `send-keys -H`, and `refresh-client -C`
// says how large the page's terminal is.
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { runCmd, runIn, shOn, shq, spawnSsh, ssh } from '../lib/helpers.ts';
import { askClaude } from './claude.ts';
import { models } from './models.ts';
import { prompts } from './prompts.ts';
import { keepPasted } from './checkout-dir.ts';
import { rememberSent, sentSubject } from './sent-prompts.ts';
import { holds, readBox, type Box } from './claude-box.ts';
import { parseCloneAddr, type DraftAside, type TmuxSession } from '../../shared/types.ts';
import type { Look } from './terminal-activity.ts';
import type { Agent } from './cooperation.ts';
import type { ClaudeSession } from './artifacts.ts';

/** Claude Code's classic renderer, in the main screen: tmux keeps what it printed (scripts/tmux-picker.sh says the same). */
const CLASSIC_SCREEN = 'CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1';

/**
 * tmux exits 1 with one of these when there is simply no session anywhere. Anything else is a real failure.
 * "no current target": a server still up with no session left (kept alive by a client attached to a session
 * that has ended) answers every listing with it (tmux 3.6a).
 */
const NO_SERVER = /no server running|no current target|error connecting to [^\n]*\((?:No such file or directory|Connection refused)\)/;
/** How much of a terminal the judge and the namer read. */
const LOG_LINES = 80;
/** How far back a terminal on the page can be scrolled when it is opened. What is printed after that adds to it. */
const SCROLLBACK_LINES = 2000;
/**
 * What a terminal sends with nobody typing: focus in/out (ESC [ I, ESC [ O,
 * when the window gains or loses focus), answers to a program's questions
 * (cursor position, device attributes, modes: CSI … R / c / n / $y) and OSC /
 * DCS replies (colours, clipboard). Not mouse reports: those are a hand.
 */
const TERMINAL_REPLIES = /\x1b\[[IO]|\x1b\[[?>=]?[\d;]*(?:R|c|n|\$y)|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\/g;
/** A shell that has only printed its prompt has nothing to be named after. */
const NAMEABLE_LINES = 3;

/**
 * `-u` on every call: without it tmux decides from LANG / LC_ALL whether its
 * reader can take UTF-8, and when they do not say so — a service, a container,
 * a command over ssh — it prints `_` for every byte it thinks unprintable. That
 * includes the TAB between the fields sessions() asks for, so every session
 * was filtered out and the dialog said "No terminals" for a checkout full of them.
 */
const TMUX_FLAGS = ['-u'];

/**
 * Where tmux is on each machine seen to have it. Only a yes is remembered: a no
 * is asked again, because the answer to it is to install tmux.
 *
 * A PATH and not just a yes, for an ssh host: a command over ssh gets the bare
 * PATH, and a tmux installed by brew (or into ~/.local/bin) is not on it — the
 * user's shell finds it, `ssh host tmux` does not. So the machine is asked once,
 * in a login shell, where its tmux is, and every later call names that file.
 */
const tmuxAt = new Map<string | null, string>();

/** The tmux command for `host`, flags included. Before installed() has found one, the bare name: it fails saying so. */
const tmuxCommand = (host: string | null): string[] => [tmuxAt.get(host) ?? 'tmux', ...TMUX_FLAGS];

function tmux(host: string | null, args: string[], reason: string): Promise<string> {
  const [bin, ...flags] = tmuxCommand(host);
  return host ? ssh(host, [bin!, ...flags, ...args].map(shq).join(' '), { reason }) : runCmd(bin!, [...flags, ...args], { reason });
}

/**
 * Which tmux to call on a machine: the skill's resolver decides, the same file
 * the skill's own scripts call for every tmux command (skills/…/scripts/tmux).
 * A machine may have two tmuxes, and a client of one version cannot talk to a
 * server of another; the resolver finds the one that can. Its text is sent to
 * the machine, so it works before the skill is installed there.
 */
const RESOLVER = readFileSync(new URL('../../skills/github-ai-dashboard-superpowers/scripts/tmux', import.meta.url), 'utf8');
const RESOLVE = `sh -c ${shq(RESOLVER)} tmux --path`;

async function installed(host: string | null): Promise<boolean> {
  if (tmuxAt.has(host)) return true;
  // In a login shell on a host: a bare ssh PATH has none of the user's own folders.
  // The last line: a login shell may greet before it answers. No tmux prints nothing and fails, and that is the answer.
  const where = (host
    ? await ssh(host, `exec "\${SHELL:-sh}" -lc ${shq(`${RESOLVE} || true`)}`, { reason: 'where is tmux' })
    : await runCmd('sh', ['-c', `${RESOLVE} || true`], { reason: 'where is tmux' })).trim().split('\n').pop() ?? '';
  if (!where.startsWith('/')) return false;
  tmuxAt.set(host, where);
  return true;
}

/**
 * One line per package manager: the command that installs tmux with it. The
 * first one the machine has wins — so the system's own come first, and brew,
 * which a Linux machine may have next to them, only wins where it is the only
 * one: a Mac.
 */
const INSTALL: [string, string][] = [
  ['apt-get', 'sudo apt-get install -y tmux'],
  ['dnf', 'sudo dnf install -y tmux'],
  ['yum', 'sudo yum install -y tmux'],
  ['pacman', 'sudo pacman -S --noconfirm tmux'],
  ['zypper', 'sudo zypper install -y tmux'],
  ['apk', 'sudo apk add tmux'],
  ['brew', 'brew install tmux'],
];

/**
 * The one command that installs tmux on the machine of `addr`, or null when
 * tmux is there. The dashboard does not run it: it needs the user's password.
 */
export async function installCommand(addr: string): Promise<string | null> {
  const { host } = parseCloneAddr(addr);
  if (await installed(host)) return null;
  // A login shell: brew is on nobody's bare ssh PATH.
  const probe = `exec "\${SHELL:-sh}" -lc ${shq(`for m in ${INSTALL.map(([manager]) => manager).join(' ')}; do command -v "$m" >/dev/null 2>&1 && { echo "$m"; exit 0; }; done; echo none`)}`;
  const manager = (await shOn(host, probe, { reason: 'which package manager' })).trim().split('\n').pop();
  return INSTALL.find(([name]) => name === manager)?.[1] ?? 'install tmux with its package manager';
}

/**
 * One line of `list-panes -a`: a session, where its active pane is, and the
 * checkout it is tagged with.
 */
interface Pane { id: string; name: string; created: string; pane: string; cwd: string; checkout: string; auto: string; cursorY: number; size: string; typed: number }

/** Starts the lines of the second listing in the same tmux call: who is attached where, and when they last typed. */
const CLIENT = 'client';
/** How long after a client attaches its activity is still the attach itself, in seconds. */
const ATTACH_SECONDS = 5;

/**
 * Every session on a machine. None when it has no tmux, or no tmux server running.
 *
 * With each, when the user last typed in it, in seconds: a VS Code terminal is
 * a tmux client, whose activity time moves on a keystroke and not on output;
 * the dashboard's own terminals type through tmux commands and stamp the
 * session's @ghs_input instead (Attached.input). The skill's `artifact add`
 * reads the same two.
 */
async function panes(host: string | null): Promise<Pane[]> {
  if (!await installed(host)) return [];
  const fields = ['#{session_id}', '#{session_name}', '#{session_created}', '#{pane_id}', '#{pane_current_path}', '#{@ghs_checkout}', '#{@ghs_autoname}', '#{cursor_y}', '#{pane_width}x#{pane_height}', '#{@ghs_input}'];
  const out = await tmux(host, [
    'list-panes', '-a', '-f', '#{&&:#{window_active},#{pane_active}}', '-F', fields.join('\t'),
    // Not the control-mode clients: those are the dashboard's own terminals (Attached), whose activity moves on every command it sends, typed or not.
    ';', 'list-clients', '-F', `${CLIENT}\t#{session_id}\t#{client_activity}\t#{client_control_mode}\t#{client_created}`,
  ], `terminals${host ? ` on ${host}` : ''}`)
    .catch((err: Error) => { if (NO_SERVER.test(err.message)) return ''; throw err; });
  const lines = out.split('\n').filter(Boolean).map((line) => line.split('\t'));
  const clientTyped = new Map<string, number>();
  for (const [kind, session = '', at = '', control = '', created = ''] of lines) {
    // Attaching sets a client's activity to that moment (and its terminal's first replies land just after): a VS Code
    // window reconnecting after sleep is not a keystroke. Only activity after those first seconds counts.
    if (kind === CLIENT && control !== '1' && Number(at) > Number(created) + ATTACH_SECONDS) clientTyped.set(session, Math.max(clientTyped.get(session) ?? 0, Number(at) || 0));
  }
  return lines.filter(([kind]) => kind !== CLIENT).map(([id = '', name = '', created = '', pane = '', cwd = '', checkout = '', auto = '', cursorY = '', size = '', input = '']) =>
    ({ id, name, created, pane, cwd, checkout, auto, cursorY: Number(cursorY) || 0, size, typed: Math.max(Number(input) || 0, clientTyped.get(id) ?? 0) }));
}

/** Does this session belong to the checkout at `path`? Its tag decides; one without a tag belongs to none. */
const belongs = (pane: Pane, path: string): boolean => pane.checkout === path;

/** The terminals of the checkout at `addr` (a clone address), oldest first. */
export async function sessions(addr: string): Promise<TmuxSession[]> {
  const { host, path } = parseCloneAddr(addr);
  return (await panes(host))
    .filter((pane) => belongs(pane, path))
    .map(({ id, name, pane, auto }) => ({ id, name, pane, placeholder: auto === '1', typed: auto === TYPED, agentNamed: auto === AGENT_NAMED }))
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

/** Of `paths` — checkouts on one machine — the ones that have a terminal right now. One command, whatever their number. */
export async function withSessions(host: string | null, paths: string[]): Promise<string[]> {
  const all = await panes(host);
  return paths.filter((path) => all.some((pane) => belongs(pane, path)));
}

/**
 * What the terminals of each of `paths` — checkouts on one machine — show right
 * now, by path: the visible screen of every terminal, one after the other.
 * Only the checkouts that have a terminal are in it. This is what is compared
 * from one look to the next to tell a terminal at work from one standing still
 * (terminal-activity.ts), so it is the screen alone and not the scrollback.
 * With it, from the same look, who is in each checkout's terminals, when the user last typed in one,
 * and the line the cursor is on in that one (typedLine).
 */
export async function screens(host: string | null, paths: string[]): Promise<{ shown: Map<string, Look>; present: Map<string, Present[]>; typed: Map<string, number>; line: Map<string, string>; screen: Map<string, string> }> {
  const all = await panes(host);
  const shown = new Map<string, Look>();
  const screen = new Map<string, string>();
  const present = new Map<string, Present[]>();
  const typed = new Map<string, number>();
  const line = new Map<string, string>();
  for (const path of paths) {
    const mine = all.filter((pane) => belongs(pane, path));
    if (!mine.length) continue;
    present.set(path, mine.map((pane) => ({ id: pane.id, key: `${pane.id}@${pane.created}`, session: pane.name })));
    // When the user last typed in any of them, in ms; 0 when never.
    typed.set(path, Math.max(...mine.map((pane) => pane.typed)) * 1000);
    // One tmux call per checkout, whatever the number of its terminals: their screens, then the cursor's line of the one typed in last.
    const last = mine.reduce((a, b) => (b.typed > a.typed ? b : a));
    const capture = [
      // The one typed in last between two marks: its screen alone is what the user answered (screen).
      ...mine.flatMap((pane, n) => [...(n ? [';'] : []), ...(pane === last ? ['display-message', '-p', SCREEN_MARK, ';'] : []), 'capture-pane', '-p', '-t', pane.pane, ...(pane === last ? [';', 'display-message', '-p', SCREEN_MARK] : [])]),
      ';', 'display-message', '-p', '-t', last.pane, LINE_MARK,
      ';', 'capture-pane', '-p', '-t', last.pane, '-S', String(last.cursorY), '-E', String(last.cursorY),
    ];
    const out = await tmux(host, capture, `watch the terminals of ${path}`);
    const mark = out.lastIndexOf(`${LINE_MARK}\n`);
    const [before = '', typedIn = '', after = ''] = out.slice(0, mark).split(`${SCREEN_MARK}\n`);
    // The marks are not on any screen: what is compared look to look is the screens alone, as before.
    // With their sizes: a screen drawn again at another size (a page opened or closed on it) is not work.
    shown.set(path, { screen: before + typedIn + after, size: mine.map((pane) => pane.size).join(' ') });
    screen.set(path, typedIn);
    line.set(path, typedLine(out.slice(mark + LINE_MARK.length + 1)));
  }
  return { shown, present, typed, line, screen };
}

/** Before and after the screen of the terminal typed in last, in the same tmux call's output: a line no screen shows. */
const SCREEN_MARK = '@@ghs-typed-screen-2c9e@@';

/** Between a look's screens and the line the user typed on, in the output of the one tmux call: a line no screen shows. */
const LINE_MARK = '@@ghs-typed-line-7f3a@@';

/**
 * The line the cursor is on, as the terminal shows it: what the user is typing
 * there — a command, or a message to an agent. Frames drawn around an input box
 * and the prompt sign before it are not what was typed. Input the terminal does
 * not show (a password) is not on it.
 */
export const typedLine = (line: string): string => {
  const text = line.replace(/[│┃╭╮╰╯─━┌┐└┘]/g, ' ').replace(/\s+/g, ' ').trim();
  // The prompt: up to the first prompt sign near the start ("user@mac ~/repo % ", "sh-3.2$ ", an agent's "> ").
  const prompt = /^.{0,80}?[>❯$%#›»➜]\s+/.exec(`${text} `);
  return (prompt ? `${text} `.slice(prompt[0].length) : text).trim();
};

/**
 * A terminal of a checkout. `name`: who works in it, the name its agent last
 * logged under, or the session's own. `session`: the session's own name.
 * `key`: the session's id and when it began, which no later session has
 * (tmux reuses ids once its server restarts) — what `artifact add` records as
 * its `terminal_id`.
 */
export interface Present { id: string; key: string; session: string }

/** End every terminal of the checkout, and whatever runs in them. */
export async function killAll(addr: string): Promise<void> {
  const { host } = parseCloneAddr(addr);
  for (const session of await sessions(addr)) await tmux(host, ['kill-session', '-t', session.id], `kill terminal ${session.name}`);
}

/** A background shell that only puts a decision to the user. Not work going on. */
const WAITS_ON_USER = /scripts\/report ask\b/;

/**
 * How many shells the Claude Code session in terminal `id` left running in the background that do work: a
 * watcher, a build, a server. Its background shells are its children that run through its shell snapshot; the
 * ones that only wait on the user (WAITS_ON_USER) are left out. Read from the process table of the machine.
 */
export async function backgroundWork(addr: string, id: string): Promise<number> {
  const { host } = parseCloneAddr(addr);
  const session = await requireSession(addr, id);
  const pane = (await tmux(host, ['display-message', '-p', '-t', session.pane, '#{pane_pid}'], `find the process of terminal ${session.name}`)).trim();
  const table = await runIn(addr, 'ps', ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'command='], { reason: `list the processes of terminal ${session.name}`, display: `processes of terminal ${session.name}` });
  const rows = table.split('\n').map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter((row): row is RegExpMatchArray => !!row);
  const agents = new Set(rows.filter(([, , ppid]) => ppid === pane).map(([, pid]) => pid));
  return rows.filter(([, , ppid, command]) => agents.has(ppid!) && command!.includes('shell-snapshots') && !WAITS_ON_USER.test(command!)).length;
}

/** The terminal is not there: it exited or was killed. The one failure an attach is not made again for. */
class SessionGone extends Error {}

async function requireSession(addr: string, id: string): Promise<TmuxSession> {
  const session = (await sessions(addr)).find((entry) => entry.id === id);
  if (!session) throw new SessionGone(`No terminal ${id} in ${addr}. It may have exited; reload the terminals page.`);
  return session;
}

/** A new terminal in the checkout: the user's login shell, under a placeholder name until there is something to name it after. Its key (`<session id>@<created>`). */
export async function createSession(addr: string): Promise<string> {
  const { host, path } = parseCloneAddr(addr);
  const name = `new-terminal-${randomBytes(2).toString('hex')}`;
  // Claude Code in it keeps to the main screen, so tmux keeps its scrollback: its fullscreen renderer (alternate screen)
  // left a few lines to scroll back through (2026-12-16, romex-ubuntu). The picker starts its sessions the same way.
  const key = (await tmux(host, ['new-session', '-d', '-P', '-F', '#{session_id}@#{session_created}', '-s', name, '-c', path, '-x', '120', '-y', '32', '-e', CLASSIC_SCREEN,
    // The tag in the same command: the session's shell reads it as it starts (the picker's `code`).
    ';', 'set-option', '-t', `=${name}:`, '@ghs_checkout', path], `new terminal in ${addr}`)).trim();
  const [id = ''] = key.split('@');
  // set-titles: tmux passes the pane's title (Claude Code's status, spinner and
  // task) on to the terminal around it, for a VS Code tab set to show it
  // (terminal.integrated.tabs.title: ${sequence}). A pane nothing titled
  // carries the host name; the session's name says more. mouse: the wheel scrolls tmux's history; without it a VS Code
  // terminal turns the wheel into arrow keys. Per session, so the user's other
  // tmux sessions keep theirs.
  // copy-command: with the mouse on, tmux takes a drag and copies into its own
  // buffer, and Terminal.app ignores the OSC 52 that would pass it on. On this
  // Mac, pbcopy puts it on the clipboard. A server option, so only when the
  // user set none; never on an ssh host, where pbcopy fills that machine's.
  const clipboard = host === null && process.platform === 'darwin' ? [';', 'if-shell', '-F', '#{==:#{copy-command},}', 'set-option -s copy-command pbcopy'] : [];
  await tmux(host, ['set-option', '-t', id, '@ghs_autoname', '1',
    ';', 'set-option', '-t', id, 'set-titles', 'on', ';', 'set-option', '-t', id, 'set-titles-string', '#{?#{==:#{pane_title},#{host}},#S,#T}',
    ';', 'set-option', '-t', id, 'mouse', 'on', ...clipboard], 'set up the terminal');
  return key;
}

/**
 * The new terminal `key` takes the name an ended one had, and goes on with its Claude Code session, where there is one to resume.
 * Typed into the shell, as the user would: their own `claude` (an alias too) runs, its hooks know the terminal
 * (scripts/dashboard-terminal), and the shell stays after it.
 */
export async function reopenAs(addr: string, key: string, wanted: string, claude: ClaudeSession | null): Promise<void> {
  const { host } = parseCloneAddr(addr);
  const session = await requireSession(addr, key.split('@')[0]!);
  const name = await freeName(host, session, wanted);
  await tmux(host, ['rename-session', '-t', session.id, name, ';', 'set-option', '-t', session.id, '@ghs_autoname', claude?.auto || '0', ...(claude?.said ? [';', 'set-option', '-t', session.id, '@ghs_said', claude.said] : []),
    ...(claude?.transcript ? [';', 'send-keys', '-t', session.pane, '-l', `claude --resume ${claude.id}`, ';', 'send-keys', '-t', session.pane, 'Enter'] : [])], `open terminal ${name} again`);
}

export async function killSession(addr: string, id: string): Promise<void> {
  const session = await requireSession(addr, id);
  await tmux(parseCloneAddr(addr).host, ['kill-session', '-t', session.id], `kill terminal ${session.name}`);
}

/** How long Claude Code takes to draw a key, at most, and how often its screen is read meanwhile. */
const DRAWN_MS = 3000;
const LOOK_MS = 100;
const PIECES = /.{1,300}/gu;
/** How many of them go in one tmux command: 10 of 300 letters are at most 12 KB, whatever the alphabet. */
const KEYS_AT_ONCE = 10;

/**
 * Types `text` to the Claude Code of terminal `key` (`<session id>@<created>`) and sends it, as the user would (the
 * user, 2026-12-23): then it is their word, for the agent and for auto mode. A draft of theirs is put aside first
 * (Ctrl+S), and Claude Code puts it back once the message is sent. False, with nothing sent, when that is not safe:
 * no input box (a permission question, a shell), a second draft put aside already, or the user typing right now.
 * The outbox (outbox.ts) then tries again.
 */
export async function typeToAgent(addr: string, key: string, text: string): Promise<boolean> {
  const { host } = parseCloneAddr(addr);
  const found = (await panes(host)).find((each) => `${each.id}@${each.created}` === key);
  return found ? drawn(host, found, () => typeInBox(host, found.pane, text)) : false;
}

/** `act` on the input box of a terminal, whose screen is sure to be drawn meanwhile. One at a time in a terminal, or two mix in its box. */
function drawn<T>(host: string | null, { id, pane }: Pick<Pane, 'id' | 'pane'>, act: () => Promise<T>): Promise<T> {
  const at = paneKey(host, pane);
  const turn = (inBox.get(at) ?? Promise.resolve()).then(async () => {
    // A client that reads, for as long as this acts: with only stuck ones (a laptop asleep) the screen is an old one.
    const reader = controlClient(host, id);
    // eslint-disable-next-line no-restricted-syntax -- no catch: an error goes on up, only the client is closed first.
    try {
      await new Promise<void>((resolve, reject) => {
        reader.stdout!.once('data', () => resolve()).resume();
        reader.once('error', reject).once('close', () => resolve());
      });
      return await act();
    } finally {
      reader.stdin!.end();
      reader.kill();
    }
  });
  // Claude Code puts a draft back a moment after the message was sent: until then its warning would only flash.
  const over = turn.then(() => {}, () => {}).then(() => new Promise<void>((resolve) => { setTimeout(resolve, SETTLED_MS).unref(); }));
  const last = over.then(() => { if (inBox.get(at) === last) inBox.delete(at); });
  inBox.set(at, last);
  return turn;
}

const paneKey = (host: string | null, pane: string): string => `${host ?? ''} ${pane}`;
/** The terminals whose input box the dashboard is working in, each until the last such act is over. */
const inBox = new Map<string, Promise<void>>();
const SETTLED_MS = 1500;

/** What the input box of a terminal shown on a page was last seen to hold. */
interface SeenBox extends Box {
  /** What the draft put aside says; '' when it was put aside unseen. */
  draft: string;
  /** What a Ctrl+S would put aside: the box as it was before it went empty. */
  next: string;
  /** The page sent a Ctrl+S with text in the box, or any other key, since the box was last seen. */
  put: boolean;
  keys: boolean;
}
const seenBoxes = new Map<string, SeenBox>();
const UNSEEN: SeenBox = { text: '', stashed: false, draft: '', next: '', put: false, keys: false };

/** Claude Code shows that a draft is put aside, never what it says: that is what the box held right before. */
function noteBox(at: string, box: Box | null): void {
  if (!box || inBox.has(at)) return;
  const was = seenBoxes.get(at) ?? UNSEEN;
  const draft = !box.stashed ? '' : !was.stashed || was.put ? was.next
    // The box went empty with no key from here: cleared in another program, or a Ctrl+S there put its text in the draft's place.
    : was.text && !box.text && !was.keys ? '' : was.draft;
  seenBoxes.set(at, { ...box, draft, next: box.stashed ? '' : box.text || (was.put ? was.next : ''), put: false, keys: false });
}

/** The drafts put aside in the terminals of a checkout that a page shows, by session id: null for none. */
export function draftsAside(addr: string): Record<string, DraftAside | null> {
  return Object.fromEntries([...attached].filter(([sid]) => checkouts.get(sid) === addr).map(([, { session, at }]) => {
    const seen = seenBoxes.get(at);
    return [session, seen?.stashed ? { text: seen.draft, room: !seen.text } : null];
  }));
}

/**
 * Puts the draft put aside in a terminal back into its input box, or drops it. Ctrl+S in an empty box brings it back; with
 * text in the box it takes the draft's place. So a draft is dropped by putting the box's text aside, and taking that back.
 */
export async function settleDraft(addr: string, id: string, drop: boolean): Promise<void> {
  const { host } = parseCloneAddr(addr);
  const session = await requireSession(addr, id);
  await drawn(host, session, async () => {
    const { look, until, press } = await boxIn(host, session.pane);
    const step = async (keys: string, seen: BoxLook, ready: (box: Box) => boolean): Promise<BoxLook> => {
      await press(keys, seen);
      const next = await until(ready);
      if (!next) throw new Error('The input box changed meanwhile. Look at the terminal, and try again.');
      return next;
    };
    const now = await look();
    if (!now.box?.stashed) throw new Error('No draft is put aside in this terminal any more.');
    if (!drop) {
      if (now.box.text) throw new Error('There is text in the input box. Send or clear it first: it would take the place of the draft.');
      await step('C-s', now, (box) => !!box.text && !box.stashed);
      return;
    }
    const empty = !now.box.text;
    const held = empty ? await step('x', now, (box) => box.text === 'x') : now;
    const aside = await step('C-s', held, (box) => !box.text && box.stashed);
    const back = await step('C-s', aside, (box) => !!box.text && !box.stashed);
    if (empty) await step('BSpace', back, (box) => !box.text);
  });
  seenBoxes.delete(paneKey(host, session.pane));
}

/** The input box of the Claude Code in `pane`: read, waited for, and pressed on. */
interface BoxLook { box: Box | null; cursor: string }
async function boxIn(host: string | null, pane: string): Promise<{ look: () => Promise<BoxLook>; until: (ready: (box: Box) => boolean) => Promise<BoxLook | null>; press: (keys: string, seen: BoxLook) => Promise<string> }> {
  // Scrolled up, tmux takes the keys itself: back to the bottom first.
  await tmux(host, ['if-shell', '-t', pane, '-F', '#{pane_in_mode}', `send-keys -t ${pane} -X cancel`], 'leave the scrollback of an agent');
  const look = async (): Promise<BoxLook> => {
    const [cursor = '', ...screen] = (await tmux(host, ['display-message', '-p', '-t', pane, '#{cursor_x},#{cursor_y}', ';', 'capture-pane', '-e', '-p', '-t', pane], 'read the input box of an agent')).split('\n');
    return { box: readBox(screen.join('\n')), cursor };
  };
  const until = async (ready: (box: Box) => boolean): Promise<BoxLook | null> => {
    for (const end = Date.now() + DRAWN_MS; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, LOOK_MS))) {
      const now = await look();
      if (now.box && ready(now.box)) return now;
    }
    return null;
  };
  // Pressed only while the cursor is where the look found it: tmux checks and presses in one go, so a key of the user's in between stops it.
  const press = (keys: string, { cursor }: BoxLook): Promise<string> =>
    tmux(host, ['if-shell', '-t', pane, '-F', `#{==:#{cursor_x}-#{cursor_y},${cursor.replace(',', '-')}}`, `send-keys -t ${pane} ${keys}`], `press ${keys} for an agent`);
  return { look, until, press };
}

/** typeToAgent, once the screen of `pane` is sure to be drawn. */
async function typeInBox(host: string | null, pane: string, text: string): Promise<boolean> {
  const { look, until, press } = await boxIn(host, pane);
  let now = await look();
  if (!now.box) return false;
  // All of it is there from a try that a restart cut off: only the Enter is missing.
  if (holds(now.box, text)) {
    await press('Enter', now);
    return !!await until((box) => !holds(box, text));
  }
  if (now.box.text && now.box.stashed) return false;
  const aside = !!now.box.text;
  // Not sent after all: the draft comes back, unless the box is in use.
  const giveUp = async (): Promise<false> => {
    const left = await look();
    if (aside && left.box && !left.box.text) await press('C-s', left);
    return false;
  };
  if (aside) {
    await press('C-s', now);
    // An empty box is enough: the hint that says so is worded in many ways, and missing it once put a draft aside and back every 20 s (2026-12-24).
    const empty = await until((box) => !box.text);
    if (!empty) return giveUp();
    now = empty;
  }
  // In pieces with a pause between: Claude Code takes a long burst for a paste, which is text from elsewhere and not the user's words. Ctrl+J is a new line.
  const send = ['send-keys', '-t', pane];
  const keys = text.split('\n').flatMap((line, n) => [...(n ? [[...send, 'C-j']] : []), ...(line.match(PIECES) ?? []).map((piece) => [...send, '-l', '--', piece.replace(/;$/, '\\;')])]);
  // tmux refuses a command of more than 16 KB: a long answer goes in several.
  for (let at = 0; at < keys.length; at += KEYS_AT_ONCE) {
    const some = keys.slice(at, at + KEYS_AT_ONCE);
    await tmux(host, some.flatMap((command, n) => [...(n ? [';', 'run-shell', 'sleep 0.03', ';'] : []), ...command]), 'type the user\'s answer to an agent');
  }
  const typed = await until((box) => holds(box, text));
  if (!typed) return giveUp();
  await press('Enter', typed);
  return !!await until((box) => !holds(box, text));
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
  const parts: string[] = [];
  for (const session of await sessions(addr)) {
    const text = await log(host, session);
    if (text) parts.push(`## Terminal "${session.name}"\n\n\`\`\`\n${text}\n\`\`\``);
  }
  return parts.join('\n\n');
}

/** What each terminal showed when newLines() last read it, by machine and session. */
const lastRead = new Map<string, string[]>();

/**
 * What the terminals of a checkout printed since this was last called for it,
 * for the status update: under each terminal's name, the lines now on it that
 * were not on it then. Empty when nothing is new.
 *
 * Compared line by line and not by position: a full-screen program redraws
 * what it already showed, and only what reads differently is news. No session
 * is held open for it — tmux keeps the lines, and reading them again is one
 * command per terminal.
 *
 * At most `budget` characters, shared out equally among the terminals with
 * news, each keeping its newest lines. Not the tail of all of them together:
 * that kept the last terminal or two in session order, and the news of the
 * first — an agent done, or asking — never reached the status (2026-12-08).
 */
export async function newLines(addr: string, budget: number): Promise<string> {
  const { host } = parseCloneAddr(addr);
  const news: { name: string; fresh: string[] }[] = [];
  for (const session of await sessions(addr)) {
    const key = `${host ?? ''}\0${session.id}`;
    const now = (await log(host, session)).split('\n');
    const before = new Set(lastRead.get(key) ?? []);
    lastRead.set(key, now);
    const fresh = now.filter((line) => line && !before.has(line));
    if (fresh.length) news.push({ name: session.name, fresh });
  }
  const share = Math.floor(budget / Math.max(1, news.length));
  return news.map(({ name, fresh }) => `## Terminal "${name}"\n\n\`\`\`\n${newest(fresh, share)}\n\`\`\``).join('\n\n');
}

/** The newest of `lines` that fit in `chars`, whole lines; the newest line alone, cut to its end, when even it does not. */
export function newest(lines: string[], chars: number): string {
  const kept: string[] = [];
  let used = 0;
  for (const line of [...lines].reverse()) {
    if (used + line.length + 1 > chars) break;
    kept.unshift(line);
    used += line.length + 1;
  }
  return kept.length ? kept.join('\n') : (lines.at(-1) ?? '').slice(-chars);
}

/** The whole naming prompt: the fixed frame around the editable `instructions`, the name the AI gave it before (none: a first name) and what the terminal shows. */
function namePrompt(instructions: string, screen: string, current: string | null): string {
  return `${instructions}\n\nAnswer with the name alone: 2 to 4 lowercase words joined by "-".\n\n# Its name now\n\n${current ?? '(none yet)'}\n\n# The terminal\n\n${screen}\n`;
}

/** The naming prompt as it is sent, with `slot` where its editable text goes — around `screen`, or a line saying what stands there. */
export function nameFrame(slot: string, screen?: string, current?: string | null): string {
  return namePrompt(slot, screen ?? '‹the last lines on the terminal\'s screen›', current === undefined ? '‹the name the AI gave it before, if any›' : current);
}

/** What one terminal shows right now, as the naming prompt carries it. */
export async function screenOf(addr: string, id: string): Promise<string> {
  return await log(parseCloneAddr(addr).host, await requireSession(addr, id)) || '(nothing on screen yet)';
}

/**
 * Have claude name a terminal after what is going on in it, and rename the
 * session to that. The editable prompt says what a good name is; that the
 * answer is a few words joined by dashes is enforced here, on whatever comes back.
 */
export async function nameSession(addr: string, id: string): Promise<void> {
  const { host } = parseCloneAddr(addr);
  const session = await requireSession(addr, id);
  // The AI's own earlier name, which the prompt keeps while it fits: not a placeholder, nor a name the user typed and took off.
  const current = session.placeholder || session.typed ? null : session.name;
  const prompt = namePrompt(prompts.text('terminalName'), await screenOf(addr, id), current);
  const raw = (await askClaude({ model: models.of('terminalName'), prompt, reason: `name terminal ${session.name}` })).result ?? '';
  // tmux itself refuses "." and ":" in a session name.
  const wanted = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!wanted) throw new Error(`claude gave no usable name for terminal ${session.name}: ${raw.slice(0, 200)}`);
  rememberSent(sentSubject.terminal(addr, id), prompt, wanted);
  if (wanted === session.name && !session.placeholder && !session.typed) return;
  // Naming takes seconds: a terminal ended meanwhile (its × pressed) has nothing left to name, and one the user or its agent named meanwhile keeps that name.
  const now = (await sessions(addr)).find((entry) => entry.id === id);
  if (!now || now.name !== session.name || now.typed !== session.typed || now.agentNamed !== session.agentNamed) return;
  const name = await freeName(host, session, wanted);
  await tmux(host, ['rename-session', '-t', session.id, name, ';', 'set-option', '-t', session.id, '@ghs_autoname', '0'], `rename terminal to ${name}`);
}

/** `@ghs_autoname` of a terminal the user named by hand: the AI never names it again, until the user clears the name. */
const TYPED = 'typed';
/** `@ghs_autoname` of a terminal its agent named after itself (the skill's scripts/agents/who.sh): the AI namer leaves it alone. */
const AGENT_NAMED = 'agent';

/** The name the user typed for a terminal. tmux refuses "." and ":" in a session name, and two sessions with one name. */
export async function renameSession(addr: string, id: string, typed: string): Promise<void> {
  const { host } = parseCloneAddr(addr);
  const session = await requireSession(addr, id);
  const wanted = typed.replace(/[.:]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!wanted) throw new Error(`An empty name for terminal ${session.name}.`);
  const name = await freeName(host, session, wanted);
  await tmux(host, ['rename-session', '-t', session.id, name, ';', 'set-option', '-t', session.id, '@ghs_autoname', TYPED], `rename terminal to ${name}`);
}

/** The user's name taken off a terminal: the AI names it again, now, from what is on it. */
export async function clearTypedName(addr: string, id: string): Promise<void> {
  await nameSession(addr, id);
}

/** `wanted`, or `wanted-2`, `-3`… when another session on the machine has it. */
async function freeName(host: string | null, session: TmuxSession, wanted: string): Promise<string> {
  const taken = new Set((await tmux(host, ['list-sessions', '-F', '#{session_name}'], 'names in use')).split('\n'));
  taken.delete(session.name);
  let name = wanted;
  for (let n = 2; taken.has(name); n++) name = `${wanted}-${n}`;
  return name;
}

/**
 * Name again every terminal of the checkout the AI names: one with its
 * placeholder and something on it, and one the AI named before, which keeps
 * that name while it still fits (the prompt says so). A name the user typed
 * stays.
 */
export async function renameAutoNamed(addr: string): Promise<void> {
  const { host } = parseCloneAddr(addr);
  for (const session of await sessions(addr)) {
    if (session.typed || session.agentNamed) continue;
    if (session.placeholder && (await log(host, session)).split('\n').length < NAMEABLE_LINES) continue;
    await nameSession(addr, session.id);
  }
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

/**
 * Runs its arguments, a tmux client, on an ssh host, and ends it once the ssh is gone. By itself a client with output
 * nobody took stays there for good, and while no other client reads, tmux stops drawing the machine's terminals
 * (romex-ubuntu, 2026-12-24: answers typed to an agent were never sent). The client's own exit
 * ends the ssh too, by a signal: `wait` on its pid would wait for `cat` as well.
 */
const ENDS_WITH_SSH = 'exec 3<&0; trap "exit 0" TERM; trap "exit 1" USR1; { cat <&3; sleep 2; pkill -g 0 tmux; } 2>/dev/null | { "$@" && kill $$ || kill -USR1 $$; } & wait';

/** A control-mode client on terminal `id`. */
function controlClient(host: string | null, id: string): ChildProcess {
  const command = [...tmuxCommand(host), '-C', 'attach-session', '-t', id];
  return host
    ? spawnSsh(host, [], ['sh', '-c', ENDS_WITH_SSH, 'sh', ...command].map(shq).join(' '))
    : spawn(command[0]!, command.slice(1), { stdio: 'pipe' });
}

/** One page's hold on one terminal: a control-mode client, and what it is told. */
/** How long the screen may go on changing before the input box on it is read. */
const BOX_LOOK_MS = 300;
const CTRL_S = 0x13;

class Attached {
  readonly sid = randomUUID();
  private readonly child: ChildProcess;
  /** The tmux pane it shows (`%3`). */
  readonly pane: string;
  /** Its session, and its key in seenBoxes. */
  readonly session: string;
  readonly at: string;
  /** The session's name when this attached: what the cooperation log calls the terminal. */
  private readonly name: string;
  /** What to do with each command's reply, in the order the commands were sent — replies come back in that order. */
  private readonly replies: ((lines: string[], ok: boolean) => void)[] = [];
  private pending = Buffer.alloc(0);
  private block: string[] | null = null;
  /** What its %begin carried, which its %end repeats. */
  private blockMark = '';
  /** False until the screen as it stood has been sent: output from before that is already in it. */
  private primed = false;
  private stderr = '';
  private ended = false;
  private boxLook: NodeJS.Timeout | undefined;
  /** The second this page last typed, as last told to tmux. */
  private typedAt = 0;
  private readonly onData: (bytes: Buffer) => void;
  private readonly onSize: (cols: number, rows: number) => void;
  private readonly onEnd: (reason: string, failed: boolean) => void;

  constructor(
    host: string | null,
    session: TmuxSession,
    cols: number,
    rows: number,
    onData: (bytes: Buffer) => void,
    onSize: (cols: number, rows: number) => void,
    onEnd: (reason: string, failed: boolean) => void,
  ) {
    this.onData = onData;
    this.onSize = onSize;
    this.onEnd = onEnd;
    this.pane = session.pane;
    this.session = session.id;
    this.at = paneKey(host, session.pane);
    this.name = session.name;
    this.child = controlClient(host, session.id);
    this.child.stdout!.on('data', (chunk: Buffer) => this.read(chunk));
    this.child.stderr!.on('data', (chunk: Buffer) => { this.stderr += chunk; });
    this.child.on('error', (err) => this.end(`could not start tmux: ${err.message}`, true));
    this.child.on('close', (code) => this.end(this.stderr.trim() || `tmux exited with code ${code}`, code !== 0));
    // A stdin that closes under a write is the child having gone, which `close` reports.
    this.child.stdin!.on('error', () => {});

    // The attach itself answers first, with an empty block.
    this.replies.push(() => {});
    // A session shown here and attached in a terminal app at once is as wide as
    // the NARROWER of the two: each can be made narrower or wider, and the other
    // follows down to it.
    this.command(`set-option -w -t ${session.id} window-size smallest`);
    this.command(`refresh-client -C ${size(cols, rows)}`);
    this.prime();
  }

  /**
   * The pane's size, then the screen as it stands, then the cursor: a shell
   * sitting at its prompt prints nothing more, so without these the page would
   * show an empty box. With the lines that already scrolled off it (`-S`): they
   * become the page's scrollback, so the wheel has something to scroll. The
   * screen itself is the last rows of what comes back.
   *
   * Again on every layout change: the window is as small as its smallest
   * client (VS Code's, say), and a program draws for THAT size. The page draws
   * its terminal at the pane's size, from a fresh copy of the screen — what it
   * held was drawn for the old size, and the new drawing would land on it askew.
   */
  private prime(): void {
    this.primed = false;
    this.command(`display-message -p -t ${this.pane} '#{pane_width} #{pane_height}'`, (lines) => {
      const [cols = 0, rows = 0] = (lines[0] ?? '').split(' ').map(Number);
      if (cols && rows) this.onSize(cols, rows);
    });
    // Home, clear the screen and the scrollback: the copy replaces all of it.
    this.command(`capture-pane -p -e -S -${SCROLLBACK_LINES} -t ${this.pane}`, (lines) => {
      this.onData(Buffer.from(`\x1b[H\x1b[2J\x1b[3J${lines.join('\r\n')}`));
    });
    // The two modes that change what the page sends, which the screen's text does not say: whether a paste is marked as one
    // (without it a shell runs every pasted line at once) and what the arrow keys send. A tmux too old to know a flag leaves it empty.
    this.command(`display-message -p -t ${this.pane} '#{cursor_x},#{cursor_y},#{bracket_paste_flag},#{keypad_cursor_flag}'`, (lines) => {
      const [x = 0, y = 0, paste = '', arrows = ''] = (lines[0] ?? '').split(',');
      const mode = (code: string, flag: string): string => (flag === '1' ? `\x1b[?${code}h` : flag === '0' ? `\x1b[?${code}l` : '');
      this.onData(Buffer.from(`\x1b[${Number(y) + 1};${Number(x) + 1}H${mode('2004', paste)}${mode('1', arrows)}`));
      this.primed = true;
    });
    this.lookAtBox();
  }

  /** A moment after the screen changed, what the input box holds (noteBox). */
  private lookAtBox(): void {
    this.boxLook ??= setTimeout(() => {
      this.boxLook = undefined;
      this.command(`capture-pane -p -e -t ${this.pane}`, (lines) => noteBox(this.at, readBox(lines.join('\n'))));
    }, BOX_LOOK_MS);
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
      // With the numbers its %begin had: a screen may show a line that starts with "%end " itself.
      const closing = /^%(end|error) (.*)$/.exec(text);
      if (!closing || closing[2] !== this.blockMark) { this.block.push(line.toString('utf8')); return; }
      const lines = this.block;
      this.block = null;
      this.replies.shift()?.(lines, closing[1] === 'end');
    } else if (text.startsWith('%begin ')) {
      this.block = [];
      this.blockMark = text.slice('%begin '.length);
    } else if (text.startsWith(`%output ${this.pane} `)) {
      if (this.primed) this.onData(unescape(line.subarray(`%output ${this.pane} `.length)));
      this.lookAtBox();
    } else if (text.startsWith('%layout-change ')) {
      // Another client resized the window, or this one did: the page follows (prime).
      this.prime();
    } else if (text.startsWith('%exit')) {
      // The session is gone — its shell exited, or it was killed. Not a failure.
      this.end(text.slice('%exit'.length).trim() || 'the terminal exited', false);
    }
  }

  private end(reason: string, failed: boolean): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.boxLook);
    attached.delete(this.sid);
    checkouts.delete(this.sid);
    this.onEnd(reason, failed);
  }

  /**
   * What was typed, as the bytes a terminal would send. On an Enter, `entered`
   * gets the line it sent: the cursor's line as the screen shows it just before
   * the Enter lands (tmux runs this client's commands in order), cleaned as the
   * watch cleans it (typedLine). Read off the screen, not the bytes: what was
   * recalled or completed is there, and a password typed blind is not. Plus
   * the text sent WITH the Enter (a paste): the shell has not echoed it yet.
   */
  write(data: Buffer, entered: (terminal: Agent, line: string) => void): void {
    const seen = seenBoxes.get(this.at);
    if (seen) seen.keys = true;
    // Read in the same go, right before the key lands: the whole draft, also when it was typed a moment ago.
    if (data.includes(CTRL_S)) this.command(`capture-pane -p -e -t ${this.pane}`, (lines) => {
      const text = readBox(lines.join('\n'))?.text;
      if (text) seenBoxes.set(this.at, { ...(seenBoxes.get(this.at) ?? UNSEEN), next: text, put: true });
    });
    const enter = data.indexOf(0x0d);
    if (enter < 0) { this.send(data); } else {
      this.send(data.subarray(0, enter));
      // The cursor too: capture-pane drops a line's trailing spaces, the one after the prompt among them.
      let [x, y] = [0, -1];
      this.command(`display-message -p -t ${this.pane} '#{cursor_x} #{cursor_y}'`, (lines) => { [x = 0, y = -1] = (lines[0] ?? '').split(' ').map(Number); });
      const sentWith = data.subarray(0, enter).toString('utf8').replace(/\x1b\[[0-9;]*[~A-Za-z]/g, '').replace(/[\x00-\x1f\x7f]/g, '');
      // The terminal as it is now: renamed since this attached, its line still goes to its agent.
      let terminal: Agent = { key: '', name: this.name };
      this.command(`display-message -p -t ${this.pane} '#{session_id}@#{session_created}\t#S'`, (lines) => { const [key = '', name = this.name] = (lines[0] ?? '').split('\t'); terminal = { key, name }; });
      this.command(`capture-pane -p -t ${this.pane}`, (lines) => entered(terminal, typedLine((lines[y] ?? '').padEnd(x) + sentWith)));
      this.send(data.subarray(enter));
    }
    // The user typed here: `artifact add` reads this to tell which artifacts
    // they have already seen. A terminal tmux owns has that in its client's
    // activity time; this client's does not move on send-keys. Once a second.
    // Not for what the terminal answers by itself (TERMINAL_REPLIES): those
    // come with nobody at the keyboard, e.g. when the screen locks.
    const now = Math.floor(Date.now() / 1000);
    if (now !== this.typedAt && data.toString('latin1').replace(TERMINAL_REPLIES, '') !== '') {
      this.typedAt = now;
      this.command(`set-option -t ${this.pane} @ghs_input ${now}`);
    }
  }

  private send(data: Buffer): void {
    for (let at = 0; at < data.length; at += 256) {
      const hex = [...data.subarray(at, at + 256)].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
      this.command(`send-keys -t ${this.pane} -H ${hex}`);
    }
  }

  /** The page's terminal changed size. A hidden page holds no client at all (public/terminal.ts), so it never sizes the window. */
  resize(cols: number, rows: number): void {
    this.command(`refresh-client -C ${size(cols, rows)}`);
  }

  /** The page let go. The session stays; only this client leaves. */
  close(): void {
    this.ended = true;
    clearTimeout(this.boxLook);
    attached.delete(this.sid);
    checkouts.delete(this.sid);
    this.child.stdin!.end();
    this.child.kill();
  }
}

/** Every live hold, by the id its page was given. The id is the only thing that lets a request type. */
const attached = new Map<string, Attached>();
/** The checkout (clone address) of each live hold, by the same id. */
const checkouts = new Map<string, string>();

/** What a kept terminal tells its page, in the order it happens. */
export interface KeptTerminal {
  /** An attach is being made: the first (`attempt` 0), or a retry, with why the last one failed. */
  connecting(attempt: number, lastReason: string): void;
  /** Attached: the id the page types and resizes with. Again after each retry. */
  sid(sid: string): void;
  /** What to draw: first the screen as it stands, then everything printed after. */
  data(bytes: Buffer): void;
  /** The pane's size, which the page draws its terminal at: first on attach, then after every change. */
  size(cols: number, rows: number): void;
  /** The attach failed or dropped, and is made again after `waitMs`. */
  failed(attempt: number, reason: string, waitMs: number): void;
  /** Over for good: the terminal exited (`gone` false) or is not there (`gone` true). Called once. */
  end(reason: string, gone: boolean): void;
}

/** The wait before retry `attempt`: 1s, doubling, at most 30s. */
const retryWait = (attempt: number): number => Math.min(30_000, 1000 * 2 ** Math.min(attempt - 1, 5));

/**
 * Attach to a terminal of the checkout, and keep it attached. On a poor
 * connection the ssh under an attach fails to connect, or drops later. Then the
 * attach is made again, with growing waits, and the page is told each step,
 * so it shows why its terminal is empty instead of an empty box. Not when the
 * terminal itself is gone: that is the end. A retry counts from 1 again once
 * an attach draws something. Returns the way to let go.
 */
export function keepAttached(addr: string, id: string, cols: number, rows: number, on: KeptTerminal): () => void {
  let closed = false;
  let attempt = 0;
  let lastReason = '';
  let hold: Attached | null = null;
  let timer: NodeJS.Timeout | undefined;
  const again = (reason: string): void => {
    if (closed) return;
    attempt += 1;
    lastReason = reason;
    const wait = retryWait(attempt);
    on.failed(attempt, reason, wait);
    timer = setTimeout(connect, wait);
  };
  const connect = (): void => {
    on.connecting(attempt, lastReason);
    requireSession(addr, id).then((session) => {
      if (closed) return;
      hold = new Attached(parseCloneAddr(addr).host, session, cols, rows, (bytes) => { attempt = 0; on.data(bytes); }, (cols, rows) => on.size(cols, rows), (reason, failed) => {
        hold = null;
        if (failed) again(reason);
        else { closed = true; on.end(reason, false); }
      });
      attached.set(hold.sid, hold);
      checkouts.set(hold.sid, addr);
      on.sid(hold.sid);
    }, (err: Error & { said?: string }) => {
      if (closed) return;
      // What the command said, not its message: that starts with the whole tmux script.
      if (err instanceof SessionGone) { closed = true; on.end(err.message, true); } else again(err.said ?? err.message);
    });
  };
  connect();
  return () => {
    closed = true;
    clearTimeout(timer);
    hold?.close();
  };
}

function held(sid: string): Attached {
  const hold = attached.get(sid);
  if (!hold) throw new Error('This terminal is no longer attached. Reload the terminals page.');
  return hold;
}

export const typeInto = (sid: string, data: Buffer, entered: (terminal: Agent, line: string) => void): void => held(sid).write(data, entered);
/** The checkout a page's terminal belongs to. */
export const checkoutOfTerminal = (sid: string): string => { held(sid); return checkouts.get(sid)!; };
export const resize = (sid: string, cols: number, rows: number): void => held(sid).resize(cols, rows);

/**
 * A file pasted or dropped onto the page's terminal `sid`: kept on the
 * terminal's machine (keepPasted), and attached as an artifact of that
 * terminal, so it shows in the terminal's artifacts and the checkout's and
 * opens from there. The skill's own `artifact` script writes it, run as from
 * inside the terminal (its TMUX and TMUX_PANE): the one writer of artifacts.
 * The file's path, which the page pastes into the terminal.
 */
export async function pasteFile(sid: string, name: string, bytes: Buffer): Promise<string> {
  const pane = held(sid).pane;
  const addr = checkouts.get(sid)!;
  const path = await keepPasted(addr, name, bytes);
  const skill = '"$HOME/.claude/skills/github-ai-dashboard-superpowers/scripts"';
  const reason = `attach a pasted file in ${addr}`;
  await runIn(addr, 'sh', ['-c', `TMUX="$(sh ${skill}/tmux display-message -p -t ${shq(pane)} '#{socket_path}'),0,0" TMUX_PANE=${shq(pane)} sh ${skill}/artifact add ${shq(path)} ${shq(`Pasted: ${name}`)}`], { reason, display: reason });
  return path;
}
