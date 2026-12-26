// The dashboard's settings, kept in a secret gist of the active `gh` account,
// so that whichever machine is the main host shows the same thing: what is
// archived, what was marked important, the period, which events the feed
// shows, the edited prompts.
//
// The gist also names the main host: the ONE machine that runs gh, git and
// claude, and the only one with settings. It pushes every change of a setting
// up; nothing is ever merged. A display keeps no settings of its own and never
// reads the gist (peer-link.ts). A display becomes the main host only while its
// main does not answer, and when the user says so: it takes every setting from
// the gist as it is (takeOver) and names itself there.
//
// Two main hosts that meet (the old one comes back) never settle it between
// themselves: the one that finds the gist naming the other writes both names
// as the user's pending pick, and pauses; the other finds itself named there at
// its next round, and pauses too. Neither works until the user picks one
// (decide); the gist then names it, and each paused machine follows.
//
// SETTINGS ONLY. Nothing that can be worked out again goes up: not the AI
// cache, not the AI's "unimportant" verdicts, not the event feed — and nothing
// that is about THIS machine, like its ssh hosts. See SYNCED_FILES;
// bin/check-invariants.mjs holds the list to that.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runCmd } from '../lib/helpers.ts';
import { readJson, writeJson, writeText } from '../lib/json-file.ts';
import { PROMPT_IDS } from '../../shared/types.ts';
import { prompts } from './prompts.ts';

/** Every file that is a setting, relative to data/. A file not named here never leaves this machine. */
export const SYNCED_FILES = [
  'period.json',
  'correspondence-archive.json',
  'correspondence-important.json',
  'event-settings.json',
  'column-widths.json',
  'column-layout.json',
  'models.json',
  'limits.json',
  'ignored-checkouts.json',
  'hidden-checkouts.json',
  'todo-order.json',
  'plugin-periods.json',
  'skills-ignored.json',
  'terminal-keys.json',
  ...PROMPT_IDS.map((id) => `prompts/${id}.json`),
];

/** The gist is found by this file name, so it must not change: a new name is a new, empty gist. */
const GIST_FILE = 'github-ai-dashboard-settings.json';
const GIST_DESCRIPTION = 'github-ai-dashboard settings (written by the dashboard; edit there, not here)';
const SYNC_MS = 30_000;

/** One setting file in the gist. `at` is kept only so the document keeps the shape older dashboards read. */
interface RemoteFile { at: number; content: unknown }
/** The gist's document: the main host, and every setting as the main host last saved it. */
interface RemoteDoc {
  version: 1;
  main?: string;
  /** Two main hosts met: both wait until the user picks one. */
  pick?: [string, string];
  files: Record<string, RemoteFile>;
}

/** Which gist is this machine's, between rounds, and whether this machine was the main host the last time it looked. */
interface LocalState { login: string; gistId: string; wasMain?: boolean }

/** What a round found: this machine is the main host, another is (this one never was), or two mains wait for the user. */
export type Role = { main: true } | { displayOf: string } | { pickWith: string };

export class SettingsSync {
  private readonly dir: string;
  private readonly me: string;
  private running: Promise<Role> | null = null;
  /** The account a token in the environment belongs to. */
  private login = '';

  constructor(dir: string, me: string) { this.dir = dir; this.me = me; }

  private get stateFile(): string { return join(this.dir, 'settings-sync.json'); }

  /** The gist's id for the active account, or '' when it has none yet. */
  private async findGist(): Promise<string> {
    const R = 'find the settings gist';
    return (await runCmd('gh', ['api', 'gists', '--paginate', '--jq', `.[] | select(.files["${GIST_FILE}"]) | .id`], { reason: R }))
      .split('\n').filter(Boolean)[0] ?? '';
  }

  private async readGist(gistId: string): Promise<RemoteDoc> {
    const file = JSON.parse(await runCmd('gh', ['api', `gists/${gistId}`, '--jq', `.files["${GIST_FILE}"]`], { reason: 'read the settings gist' }));
    if (!file) throw new Error(`settings gist ${gistId} has no ${GIST_FILE}`);
    // The API cuts a file off at 1 MB. Settings are a few KB; anything near the
    // limit is a bug, and half a document must not be taken.
    if (file.truncated) throw new Error(`settings gist ${gistId} is too large to read`);
    return JSON.parse(file.content);
  }

  private async writeGist(gistId: string, doc: RemoteDoc): Promise<string> {
    const body = JSON.stringify({ description: GIST_DESCRIPTION, public: false, files: { [GIST_FILE]: { content: JSON.stringify(doc, null, 1) } } });
    const args = gistId ? ['api', '-X', 'PATCH', `gists/${gistId}`] : ['api', '-X', 'POST', 'gists'];
    return (await runCmd('gh', [...args, '--input', '-', '--jq', '.id'], { stdin: body, reason: 'write the settings gist' })).trim();
  }

  /**
   * The active `gh` account, from gh's own file: every round asked GitHub, and that was a quarter of all its calls (7,211 in 75 hours).
   * Without a file (a token in the environment), GitHub says it, once.
   */
  private async account(): Promise<string> {
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
    if (!token) {
      const known = await runCmd('gh', ['config', 'get', '-h', 'github.com', 'user'], { reason: 'whose settings gist' }).then((said) => said.trim(), () => '');
      if (known) return known;
    }
    return this.login ||= (await runCmd('gh', ['api', 'user', '--jq', '.login'], { reason: 'whose settings gist' })).trim();
  }

  /** The gist of the active account and its document (empty when there is none yet). */
  private async remote(): Promise<{ state: LocalState; doc: RemoteDoc }> {
    const login = await this.account();
    const known = readJson<LocalState>(this.stateFile, { login: '', gistId: '' });
    const gistId = known.login === login && known.gistId ? known.gistId : await this.findGist();
    const doc: RemoteDoc = gistId ? await this.readGist(gistId) : { version: 1, files: {} };
    return { state: { login, gistId, wasMain: known.wasMain }, doc };
  }

  private async save(state: LocalState, doc: RemoteDoc): Promise<void> {
    state.gistId = await this.writeGist(state.gistId, doc);
    writeJson(this.stateFile, state, 1);
  }

  /** Every setting file here, parsed. */
  private files(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const name of SYNCED_FILES) {
      const path = join(this.dir, name);
      if (existsSync(path)) out[name] = JSON.parse(readFileSync(path, 'utf8'));
    }
    return out;
  }

  /**
   * One round, coalesced: who is the main host. When it is this machine,
   * every setting changed here is pushed up, and a gist that names nobody yet
   * is claimed. A main that finds another named writes the pick for the user.
   */
  round(): Promise<Role> {
    this.running ??= this.push().finally(() => { this.running = null; });
    return this.running;
  }

  private async push(): Promise<Role> {
    const { state, doc } = await this.remote();
    const other = (pick: [string, string]) => pick.find((name) => name !== this.me)!;
    if (doc.pick?.includes(this.me)) return { pickWith: other(doc.pick) };
    if (doc.main && doc.main !== this.me) {
      // A machine that never was the main host joins as a display; one that was, and meets another, asks the user.
      if (!state.wasMain) return { displayOf: doc.main };
      const pick: [string, string] = [doc.main, this.me];
      await this.save(state, { ...doc, pick });
      console.log(`settings: ${doc.main} and ${this.me} are both main hosts — waiting for the user to pick one`);
      return { pickWith: doc.main };
    }
    const files = { ...doc.files };
    let changed = doc.main !== this.me;
    for (const [name, content] of Object.entries(this.files())) {
      if (JSON.stringify(doc.files[name]?.content) === JSON.stringify(content)) continue;
      files[name] = { at: Date.now(), content };
      changed = true;
    }
    state.wasMain = true;
    if (changed) {
      await this.save(state, { version: 1, main: this.me, files });
      console.log(`settings: saved to gist ${state.gistId}`);
    } else writeJson(this.stateFile, state, 1);
    return { main: true };
  }

  /** This main host met `other`, another one, over ssh: both wait for the user's pick, which the gist carries. */
  async meet(other: string): Promise<void> {
    const { state, doc } = await this.remote();
    await this.save(state, { ...doc, version: 1, pick: [other, this.me] });
    console.log(`settings: ${other} and ${this.me} are both main hosts — waiting for the user to pick one`);
  }

  /** A paused machine: the user's pick, once it is made (the main host it names), or null while both still wait. */
  async picked(): Promise<string | null> {
    const { doc } = await this.remote();
    return doc.pick?.includes(this.me) || !doc.main ? null : doc.main;
  }

  /** The user picked `main` of two main hosts: the gist names it, and the pick is made. This machine is no longer a main unless it is `main`. */
  async decide(main: string): Promise<void> {
    if (main === this.me) { await this.takeOver(); return; }
    const { state, doc } = await this.remote();
    delete doc.pick;
    state.wasMain = false;
    await this.save(state, { ...doc, version: 1, main });
    console.log(`settings: the user picked ${main} as the main host`);
  }

  /**
   * This machine becomes the main host: every setting as the gist has it
   * (one the gist lacks is removed here, so nothing of this machine's own is
   * left), and the gist names this machine.
   */
  async takeOver(): Promise<void> {
    const { state, doc } = await this.remote();
    for (const name of SYNCED_FILES) {
      const path = join(this.dir, name);
      if (doc.files[name]) writeText(path, JSON.stringify(doc.files[name].content));
      else rmSync(path, { force: true });
    }
    // The prompt store keeps what it read in memory.
    prompts.forget();
    delete doc.pick;
    state.wasMain = true;
    await this.save(state, { ...doc, version: 1, main: this.me });
    console.log(`settings: ${this.me} took over as the main host`);
  }

  /** A round every SYNC_MS; `met` hears of another main host, the two now waiting for the user. A round that fails is reported. */
  start(met: (other: string) => void, displayOf: (main: string) => void): void {
    setInterval(() => {
      this.round().then((role) => { if ('pickWith' in role) met(role.pickWith); else if ('displayOf' in role) displayOf(role.displayOf); }, (err: Error) => { console.error('settings sync failed —', err.message); });
    }, SYNC_MS).unref();
  }

  /**
   * A paused machine asks every SYNC_MS whether the user picked; `picked` hears
   * the main host they named, once. The function returned asks now: the other
   * machine says when the pick was made on its page.
   */
  waitForPick(picked: (main: string) => void): () => void {
    let done = false;
    const ask = () => {
      this.picked().then((main) => { if (main && !done) { done = true; clearInterval(timer); picked(main); } }, (err: Error) => { console.error('settings gist unreadable —', err.message); });
    };
    const timer = setInterval(ask, SYNC_MS);
    return ask;
  }
}
