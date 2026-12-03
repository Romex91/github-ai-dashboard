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
import type { Plugin, PluginApi, PluginChip, TypedEvent } from '../../shared/plugin.ts';

const HOME = join(homedir(), '.config', 'github-ai-dashboard');
const DIR = join(HOME, 'plugins');

/** What the dashboard offers every plugin; `dataDir` and `log` are added per plugin. */
export type SharedApi = Omit<PluginApi, 'dataDir' | 'log'>;

/** Report what a plugin's call threw, under its name. The call's own result is not waited for elsewhere. */
function reported(plugin: Plugin, what: string, call: () => unknown): void {
  void Promise.resolve().then(call).catch((err: unknown) => { console.error(`plugin ${plugin.name}: ${what} failed —`, err); });
}

export class Plugins {
  private loaded: Plugin[] = [];

  /** Load every plugin in the folder and start it. None under TWIN_SERVERS: an A/B run must not depend on one machine's plugins. */
  async load(api: SharedApi): Promise<void> {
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
      reported(loaded, 'start', () => loaded.start?.({ ...api, dataDir, log: (text) => console.log(`plugin ${loaded.name}: ${text}`) }));
    }
  }

  /** The user typed in a checkout's terminal. */
  typed(event: TypedEvent): void {
    for (const plugin of this.loaded) if (plugin.typed) reported(plugin, 'typed', () => plugin.typed!(event));
  }

  /** The chips of a checkout's row. A plugin whose chip() throws shows none, and says why in the console. */
  chips(checkout: string): PluginChip[] {
    return this.loaded.flatMap((plugin) => {
      if (!plugin.chip) return [];
      // eslint-disable-next-line no-restricted-syntax -- chip() runs while a row is drawn: one plugin's throw reaches the console, and the row is drawn without its chip
      try {
        const chip = plugin.chip(checkout);
        return chip ? [chip] : [];
      } catch (err) {
        console.error(`plugin ${plugin.name}: chip failed —`, err);
        return [];
      }
    });
  }
}
