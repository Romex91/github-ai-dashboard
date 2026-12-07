// The dashboard's settings, kept in a secret gist of the active `gh` account,
// so that a second machine running the dashboard shows the same thing: what is
// archived, what was marked important, the period, which events the feed
// shows, the edited prompts.
//
// SETTINGS ONLY. Nothing that can be worked out again goes up: not the AI
// cache, not the AI's "unimportant" verdicts, not the event feed — and nothing
// that is about THIS machine, like its ssh hosts. See
// SYNCED_FILES; bin/check-invariants.mjs holds the list to that.
//
// It works on the FILES under data/, from outside: the code that reads and
// writes a setting does not know this exists. Every SYNC_MS the files are
// compared with the gist, one file at a time, and the NEWER side wins — a file
// edited here goes up, a file edited elsewhere comes down. "Newer" is the time
// the file was last changed, on whichever machine changed it.
//
// Whole files, so two machines changing the SAME file within one interval
// lose the older change. One person at one machine at a time does not do that.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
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
  // Which of two paired dashboards is the main host (peer-role.ts).
  'main-host.json',
  ...PROMPT_IDS.map((id) => `prompts/${id}.json`),
];

/** The gist is found by this file name, so it must not change: a new name is a new, empty gist. */
const GIST_FILE = 'github-ai-dashboard-settings.json';
const GIST_DESCRIPTION = 'github-ai-dashboard settings (written by the dashboard; edit there, not here)';
const SYNC_MS = 30_000;

/** One setting file, in the gist or from a paired dashboard: its parsed content and when it was last changed, in ms. */
export interface RemoteFile { at: number; content: unknown }
interface RemoteDoc { version: 1; files: Record<string, RemoteFile> }

/** What this machine remembers between syncs: per file, the content it last agreed on with the gist. */
interface LocalState {
  /** Whose gist `gistId` is. Another `gh` account means another gist. */
  login: string;
  gistId: string;
  files: Record<string, { hash: string; at: number }>;
}

const hash = (text: string) => createHash('sha1').update(text).digest('hex');

export class SettingsSync {
  private readonly dir: string;
  private running: Promise<void> | null = null;

  constructor(dir: string) { this.dir = dir; }

  private get stateFile(): string { return join(this.dir, 'settings-sync.json'); }

  private state(): LocalState {
    return readJson(this.stateFile, { login: '', gistId: '', files: {} });
  }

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
    // limit is a bug, and half a document must not be merged.
    if (file.truncated) throw new Error(`settings gist ${gistId} is too large to read`);
    return JSON.parse(file.content);
  }

  private async writeGist(gistId: string, doc: RemoteDoc): Promise<string> {
    const body = JSON.stringify({ description: GIST_DESCRIPTION, public: false, files: { [GIST_FILE]: { content: JSON.stringify(doc, null, 1) } } });
    const args = gistId ? ['api', '-X', 'PATCH', `gists/${gistId}`] : ['api', '-X', 'POST', 'gists'];
    return (await runCmd('gh', [...args, '--input', '-', '--jq', '.id'], { stdin: body, reason: 'write the settings gist' })).trim();
  }

  /** One round, coalesced: pull what is newer in the gist, push what is newer here. */
  sync(): Promise<void> {
    this.running ??= this.round().finally(() => { this.running = null; });
    return this.running;
  }

  private async round(): Promise<void> {
    const login = (await runCmd('gh', ['api', 'user', '--jq', '.login'], { reason: 'whose settings gist' })).trim();
    const known = this.state();
    const gistId = known.login === login && known.gistId ? known.gistId : await this.findGist();
    const remote: RemoteDoc = gistId ? await this.readGist(gistId) : { version: 1, files: {} };
    const newer = this.merge(remote.files, 'the gist');
    // The state is read again: merge() wrote it.
    const state = { ...this.state(), login, gistId };
    if (Object.keys(newer).length) {
      state.gistId = await this.writeGist(gistId, { version: 1, files: { ...remote.files, ...newer } });
      console.log(`settings: saved to gist ${state.gistId}`);
    }
    writeJson(this.stateFile, state, 1);
  }

  /**
   * Every setting file here, with when it last changed. A file that still
   * hashes to what was last agreed on keeps that agreement's time — only an
   * edit made on this machine gets this machine's clock.
   */
  files(): Record<string, RemoteFile> {
    const state = this.state();
    const out: Record<string, RemoteFile> = {};
    for (const name of SYNCED_FILES) {
      const path = join(this.dir, name);
      if (!existsSync(path)) continue;
      const text = readFileSync(path, 'utf8');
      const agreed = state.files[name];
      out[name] = { at: agreed?.hash === hash(text) ? agreed.at : Math.round(statSync(path).mtimeMs), content: JSON.parse(text) };
    }
    return out;
  }

  /**
   * THE rule, for the gist and for a paired dashboard alike: per file, the
   * newer side wins. What `incoming` has newer is written here; what is newer
   * here (or missing there) is returned, for the caller to send back.
   * Synchronous, so two merges never interleave.
   */
  merge(incoming: Record<string, RemoteFile>, from: string): Record<string, RemoteFile> {
    const state = this.state();
    const here = this.files();
    const newer: Record<string, RemoteFile> = {};
    let pulledPrompt = false;
    for (const name of SYNCED_FILES) {
      const mine = here[name];
      const there = incoming[name];
      if (there && (!mine || there.at > mine.at)) {
        const text = JSON.stringify(there.content);
        writeText(join(this.dir, name), text);
        state.files[name] = { hash: hash(text), at: there.at };
        pulledPrompt ||= name.startsWith('prompts/');
        console.log(`settings: ${name} updated from ${from}`);
      } else if (mine) {
        state.files[name] = { hash: hash(readFileSync(join(this.dir, name), 'utf8')), at: mine.at };
        if (!there || mine.at > there.at) newer[name] = mine;
      }
    }
    // The prompt store keeps what it read in memory.
    if (pulledPrompt) prompts.forget();
    writeJson(this.stateFile, state, 1);
    return newer;
  }

  /** Sync now, then every SYNC_MS. A round that fails is reported and the next one tries again. */
  start(): void {
    const tick = () => this.sync().then(undefined, (err: Error) => { console.error('settings sync failed —', err.message); });
    void tick();
    setInterval(tick, SYNC_MS).unref();
  }
}
