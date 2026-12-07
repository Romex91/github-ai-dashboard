// The other dashboard, when an ssh host runs one too. What it says about
// itself arrives two ways:
//
//   - through the host watch (host-watch.ts): the script on the host asks the
//     dashboard there for `/api/peer` every round and prints a `peer` line
//     when the answer changes. That is the side that holds the ssh link.
//   - through a hello (`/api/peer/hello`): the side holding the link posts
//     its own info and settings to the other, over that link. That is how a
//     machine that connects nobody learns of the one that connects it.
//
// Settings go both ways in the hello, by the same rule as the gist
// (SettingsSync.merge: the newer file wins), so a choice made on either
// machine reaches the other within a round of the watch.
import { join } from 'node:path';
import { ssh } from '../lib/helpers.ts';
import { readJson, writeJson } from '../lib/json-file.ts';
import { NO_CHOICE, pairKey, pairing, roleOf, type MainHostSetting, type Pairing, type PeerInfo } from './peer-role.ts';
import type { RemoteFile, SettingsSync } from './settings-sync.ts';

/** The port the dashboard on a host listens on: the same as this one's, unless a test says otherwise. */
export const PEER_PORT = process.env.GHD_PEER_PORT || process.env.PORT || '7777';

/** What a hello carries, both ways. */
export interface Hello { info: PeerInfo; files: Record<string, RemoteFile> }

/** What a hello says about its sender, short of the settings: a change is news to the other. */
const stamp = ({ name, version, startedAt, port, connects }: PeerInfo): string => JSON.stringify({ name, version, startedAt, port, connects });

/** One other dashboard, and the ssh alias this one reaches it by (null: it reached us). */
interface Other { info: PeerInfo; alias: string | null }

export class Peering {
  private readonly others = new Map<string, Other>();
  /** Exchanges under way, by alias: one at a time per host, a change during one is sent after it. */
  private readonly sending = new Map<string, Promise<void>>();
  private readonly again = new Set<string>();
  /** The stamp of the last hello from each other dashboard, by name. */
  private readonly heard = new Map<string, string>();
  /**
   * The other dashboards this run has swapped settings with (a hello, either
   * way). Until then an answer given on the other machine may simply not have
   * arrived, so nothing is asked.
   */
  private readonly met = new Set<string>();
  private readonly dir: string;
  private readonly settings: SettingsSync;
  private readonly me: () => Omit<PeerInfo, 'files' | 'knows'>;
  /** Run after anything that may change the pairing: what the other said, a hello, a choice. */
  onChange: () => void = () => undefined;

  constructor(dir: string, settings: SettingsSync, me: () => Omit<PeerInfo, 'files' | 'knows'>) {
    this.dir = dir;
    this.settings = settings;
    this.me = me;
  }

  /** What `/api/peer` answers: this dashboard, as the other sees it. */
  info(): PeerInfo {
    return {
      ...this.me(),
      files: Object.fromEntries(Object.entries(this.settings.files()).map(([name, { at }]) => [name, at])),
      knows: Object.fromEntries(this.heard),
    };
  }

  private get settingFile(): string { return join(this.dir, 'main-host.json'); }

  setting(): MainHostSetting {
    return { ...NO_CHOICE, ...readJson<Partial<MainHostSetting>>(this.settingFile, {}) };
  }

  private writeSetting(next: MainHostSetting): void {
    writeJson(this.settingFile, next);
    // The other learns at once rather than at its next look.
    for (const { alias } of this.others.values()) if (alias) this.exchange(alias);
    this.onChange();
  }

  /** The user picked the main host in the dialog or in Settings. */
  choose(main: string): void {
    const known = [this.me().name, ...this.others.keys()];
    if (!known.includes(main)) throw new Error(`"${main}" is neither this machine nor a dashboard it sees.`);
    this.writeSetting({ ...this.setting(), main });
  }

  /** "Not now": this pair stays on its own, and is not asked again until askAgain(). */
  decline(other: string): void {
    const key = pairKey(this.me().name, other);
    this.writeSetting({ main: null, declined: [...new Set([...this.setting().declined, key])] });
  }

  /** Settings' "ask again": forget the choice and every "Not now". */
  askAgain(): void {
    this.writeSetting({ ...NO_CHOICE });
  }

  /**
   * The watch of `alias` printed its dashboard's answer (or nothing: there is
   * none, or the watch ended). A dashboard of the same version whose settings
   * differ from ours gets a hello.
   */
  seen(alias: string, json: string | null): void {
    for (const [name, other] of this.others) if (other.alias === alias) this.others.delete(name);
    if (json) {
      const info = JSON.parse(json) as PeerInfo;
      this.others.set(info.name, { info, alias });
      this.tell(alias, info);
    }
    this.onChange();
  }

  /**
   * A hello to `alias` if it is behind: what it last heard of this machine is
   * not what this machine is now (it may connect nobody, and so never ask), or,
   * on the same version, its settings differ. Across versions too: a display
   * whose main was updated learns it from this, and stops waiting on a main
   * that no longer pairs with it.
   */
  private tell(alias: string, info: PeerInfo): void {
    const mine = this.info();
    const sameVersion = info.version === mine.version;
    if (info.knows?.[mine.name] !== stamp(mine) || (sameVersion && JSON.stringify(info.files) !== JSON.stringify(mine.files))) this.exchange(alias);
  }

  /** Something about this machine changed (a host walked): every other dashboard this one reaches is told if it is behind. */
  poke(): void {
    for (const { info, alias } of this.others.values()) if (alias) this.tell(alias, info);
  }

  /** A hello from the other side: remember it, take its newer settings, hand ours back. */
  hello(from: Hello, aliasOf: (name: string) => string | null): Hello {
    const mine = this.me();
    this.others.set(from.info.name, { info: from.info, alias: aliasOf(from.info.name) });
    this.heard.set(from.info.name, stamp(from.info));
    if (from.info.version === mine.version) this.met.add(from.info.name);
    const newer = from.info.version === mine.version ? this.settings.merge(from.files, from.info.name) : {};
    this.onChange();
    return { info: this.info(), files: newer };
  }

  /** Post a hello to the dashboard on `alias`, over ssh, and take what it hands back. One at a time per host. */
  private exchange(alias: string): void {
    if (this.sending.has(alias)) { this.again.add(alias); return; }
    const run = this.post(alias)
      .catch((err: Error) => console.error(`peer ${alias}: settings exchange failed —`, err.message))
      .finally(() => {
        this.sending.delete(alias);
        if (this.again.delete(alias)) this.exchange(alias);
      });
    this.sending.set(alias, run);
  }

  private async post(alias: string): Promise<void> {
    const body = Buffer.from(JSON.stringify({ info: this.info(), files: this.settings.files() } satisfies Hello)).toString('base64');
    // The body rides as base64, so nothing in a prompt's text is ever a word of the script.
    const script = `printf '%s' '${body}' | base64 -d | curl -sf -m 10 -X POST -H 'Content-Type: application/json' --data-binary @- http://localhost:${PEER_PORT}/api/peer/hello`;
    const answer = JSON.parse(await ssh(alias, 'sh', { stdin: script, reason: `peer hello: ${alias}`, display: `ssh ${alias} <peer hello>`, timeout: 20000 })) as Hello;
    this.others.set(answer.info.name, { info: answer.info, alias });
    this.heard.set(answer.info.name, stamp(answer.info));
    // Settings only between the same version: a file's shape may differ across them.
    if (answer.info.version === this.me().version) {
      this.settings.merge(answer.files, answer.info.name);
      this.met.add(answer.info.name);
    }
    this.onChange();
  }

  /** The pairing with the other dashboard, if there is one (the first by name, should there be several). */
  state(): Pairing | null {
    const [other] = [...this.others.values()].sort((a, b) => (a.info.name < b.info.name ? -1 : 1));
    if (!other) return null;
    const state = pairing(this.info(), other.info, this.setting());
    // Asked only once the two have swapped settings: then a choice made anywhere is known here.
    return state.kind === 'ask' && !this.met.has(other.info.name) ? null : state;
  }

  role(): 'main' | 'display' | 'alone' {
    return roleOf(this.me().name, this.state());
  }

  /** What the dashboard on `name` last said about itself. */
  other(name: string): PeerInfo | null {
    return this.others.get(name)?.info ?? null;
  }

  /** The ssh alias this machine reaches the other by, or null when only the other holds a link. */
  aliasOf(name: string): string | null {
    return this.others.get(name)?.alias ?? null;
  }
}
