// The plugins: code that lives outside this repository, loaded from
// ~/.config/github-ai-dashboard/plugins/<name>/index.ts — see shared/plugin.ts
// for what a plugin is and what it is handed.
//
// This file only loads them and passes events on. What a plugin does is its
// own business, and nothing in this repository names one.
//
// A plugin that throws does not stop the dashboard or the other plugins: the
// error goes to console.error, which the page shows as its error banner.
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ActiveEvent, Plugin, PluginApi, PluginChip } from '../../shared/plugin.ts';

const HOME = join(homedir(), '.config', 'github-ai-dashboard');
const DIR = join(HOME, 'plugins');

/** What the dashboard offers every plugin; `dataDir`, `log` and `setChip` are added per plugin. */
export type SharedApi = Omit<PluginApi, 'dataDir' | 'log' | 'setChip'>;

/** Report what a plugin's call threw, under its name. The call's own result is not waited for elsewhere. */
function reported(plugin: Plugin, what: string, call: () => unknown): void {
  void Promise.resolve().then(call).catch((err: unknown) => { console.error(`plugin ${plugin.name}: ${what} failed —`, err); });
}

export class Plugins {
  private loaded: Plugin[] = [];
  /** By checkout, then by plugin: the chips the plugins set. Read when a row is drawn; no plugin code runs then. */
  private chipsOf = new Map<string, Map<string, PluginChip>>();

  /**
   * Load every plugin in the folder and start it. None under TWIN_SERVERS: an
   * A/B run must not depend on one machine's plugins. `chipChanged` hears a
   * checkout whose chips changed: its row goes out again on every open page.
   */
  async load(api: SharedApi, chipChanged: (checkout: string) => void): Promise<void> {
    if (process.env.TWIN_SERVERS === 'true' || !existsSync(DIR)) return;
    for (const folder of readdirSync(DIR).sort()) {
      const entry = join(DIR, folder, 'index.ts');
      if (!existsSync(entry)) { console.error(`plugin ${folder}: no index.ts in ${join(DIR, folder)}`); continue; }
      const loaded = await import(pathToFileURL(entry).href).then(
        (module: { default?: Plugin }) => module.default,
        (err: unknown) => { console.error(`plugin ${folder}: could not be loaded —`, err); return undefined; },
      );
      if (!loaded?.name) { if (loaded) console.error(`plugin ${folder}: its index.ts exports no plugin with a name`); continue; }
      const dataDir = join(HOME, 'plugin-data', loaded.name);
      mkdirSync(dataDir, { recursive: true });
      this.loaded.push(loaded);
      console.log(`plugin ${loaded.name}: loaded from ${join(DIR, folder)}`);
      const setChip = (checkout: string, chip: PluginChip | null): void => {
        const of = this.chipsOf.get(checkout) ?? new Map<string, PluginChip>();
        if (chip) of.set(loaded.name, chip); else of.delete(loaded.name);
        if (of.size) this.chipsOf.set(checkout, of); else this.chipsOf.delete(checkout);
        chipChanged(checkout);
      };
      reported(loaded, 'start', () => loaded.start?.({ ...api, dataDir, setChip, log: (text) => console.log(`plugin ${loaded.name}: ${text}`) }));
    }
  }

  /** The user is at work on a checkout (see ActiveEvent). */
  active(event: ActiveEvent): void {
    for (const plugin of this.loaded) if (plugin.active) reported(plugin, 'active', () => plugin.active!(event));
  }

  /** The chips the plugins set on a checkout's row. */
  chips(checkout: string): PluginChip[] {
    return [...(this.chipsOf.get(checkout)?.values() ?? [])];
  }
}
