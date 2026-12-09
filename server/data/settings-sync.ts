// The dashboard's settings, kept in a secret gist of the active `gh` account,
// so that whichever machine is the main host shows the same thing: what is
// archived, what was marked important, the period, which events the feed
// shows, the edited prompts.
//
// The gist also names the main host: the ONE machine that runs gh, git and
// claude, and the only one with settings. It pushes every change of a setting
// up; nothing is ever merged. A display keeps no settings of its own and never
// reads the gist (peer-link.ts). When a machine becomes the main host, it takes
// every setting from the gist as it is (takeOver) and names itself there; the
// old main reads that at its next round and becomes a display.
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
interface RemoteDoc { version: 1; main?: string; files: Record<string, RemoteFile> }

/** Which gist is this machine's, between rounds. */
interface LocalState { login: string; gistId: string }

export class SettingsSync {
  private readonly dir: string;
  private readonly me: string;
  private running: Promise<string> | null = null;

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

  /** The gist of the active account and its document (empty when there is none yet). */
  private async remote(): Promise<{ state: LocalState; doc: RemoteDoc }> {
    const login = (await runCmd('gh', ['api', 'user', '--jq', '.login'], { reason: 'whose settings gist' })).trim();
    const known = readJson<LocalState>(this.stateFile, { login: '', gistId: '' });
    const gistId = known.login === login && known.gistId ? known.gistId : await this.findGist();
    const doc: RemoteDoc = gistId ? await this.readGist(gistId) : { version: 1, files: {} };
    return { state: { login, gistId }, doc };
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
   * One round of the main host, coalesced: the machine the gist names as the
   * main host, and, when that is this one, every setting changed here pushed
   * up. A gist that names nobody yet is claimed.
   */
  round(): Promise<string> {
    this.running ??= this.push().finally(() => { this.running = null; });
    return this.running;
  }

  private async push(): Promise<string> {
    const { state, doc } = await this.remote();
    if (doc.main && doc.main !== this.me) return doc.main;
    const files = { ...doc.files };
    let changed = doc.main !== this.me;
    for (const [name, content] of Object.entries(this.files())) {
      if (JSON.stringify(doc.files[name]?.content) === JSON.stringify(content)) continue;
      files[name] = { at: Date.now(), content };
      changed = true;
    }
    if (changed) {
      await this.save(state, { version: 1, main: this.me, files });
      console.log(`settings: saved to gist ${state.gistId}`);
    }
    return this.me;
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
    await this.save(state, { ...doc, version: 1, main: this.me });
    console.log(`settings: ${this.me} took over as the main host`);
  }

  /** A round every SYNC_MS; `displaced` hears of a gist that names another main host. A round that fails is reported. */
  start(displaced: (main: string) => void): void {
    setInterval(() => {
      this.round().then((main) => { if (main !== this.me) displaced(main); }, (err: Error) => { console.error('settings sync failed —', err.message); });
    }, SYNC_MS).unref();
  }
}
