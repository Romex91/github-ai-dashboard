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
import type { ActiveEvent, Plugin, PluginApi, PluginChip, PluginOutput, PluginTab, SystemEvent } from '../../shared/plugin.ts';
import type { PluginPromptId } from '../../shared/types.ts';
import { guarded, prompts, registerPluginPrompt } from './prompts.ts';

const HOME = join(homedir(), '.config', 'github-ai-dashboard');
const DIR = join(HOME, 'plugins');

/** Every plugin's folder (a link to one is followed by the caller), by its name under the plugins folder. None under TWIN_SERVERS. */
export function pluginFolders(): { name: string; dir: string }[] {
  if (process.env.TWIN_SERVERS === 'true' || !existsSync(DIR)) return [];
  return readdirSync(DIR).sort().map((name) => ({ name, dir: join(DIR, name) }));
}

/** What the dashboard offers every plugin; the rest is added per plugin. */
export type SharedApi = Omit<PluginApi, 'dataDir' | 'log' | 'setChip' | 'setTab' | 'prompt'>;

/** The id a plugin's prompt has in the dashboard's prompt store: letters and digits of both names, so it is a signal key. */
export function pluginPromptId(plugin: string, id: string): PluginPromptId {
  const clean = (name: string): string => name.replace(/[^A-Za-z0-9]/g, '');
  return `plugin_${clean(plugin)}_${clean(id)}`;
}

/** A plugin's tab, as the dashboard keeps it: whose, and when it last changed. */
export interface HeldTab { plugin: string; tab: PluginTab; at: number }

/** Report what a plugin's call threw, under its name. The call's own result is not waited for elsewhere. */
function reported(plugin: Plugin, what: string, call: () => unknown): void {
  void Promise.resolve().then(call).catch((err: unknown) => { console.error(`plugin ${plugin.name}: ${what} failed —`, err); });
}

export class Plugins {
  private loaded: Plugin[] = [];
  /** By checkout, then by plugin: the chips the plugins set. Read when a row is drawn; no plugin code runs then. */
  private chipsOf = new Map<string, Map<string, PluginChip>>();
  /** By plugin: the tab it set. Read when a page is drawn; no plugin code runs then. */
  private tabsOf = new Map<string, HeldTab>();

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
      for (const declared of loaded.prompts ?? []) {
        const { id: _, ...definition } = declared;
        registerPluginPrompt(pluginPromptId(loaded.name, declared.id), definition);
      }
      const setTab = (tab: PluginTab | null): void => {
        if (tab) this.tabsOf.set(loaded.name, { plugin: loaded.name, tab, at: Date.now() });
        else this.tabsOf.delete(loaded.name);
        this.tabsChangedAt = Date.now();
      };
      const prompt = (id: string): string => guarded(prompts.text(pluginPromptId(loaded.name, id)));
      reported(loaded, 'start', () => loaded.start?.({ ...api, dataDir, setChip, setTab, prompt, log: (text) => console.log(`plugin ${loaded.name}: ${text}`) }));
    }
  }

  /** The user is at work on a checkout (see ActiveEvent). */
  active(event: ActiveEvent): void {
    for (const plugin of this.loaded) if (plugin.active) reported(plugin, 'active', () => plugin.active!(event));
  }

  happened(event: SystemEvent): void {
    for (const plugin of this.loaded) if (plugin.happened) reported(plugin, 'happened', () => plugin.happened!(event));
  }

  /** When a tab last appeared, changed or went away. */
  tabsChangedAt = 0;

  /** Every tab the plugins hold now, in the order they loaded. */
  tabs(): HeldTab[] {
    return [...this.tabsOf.values()];
  }

  /** The AI output a gear or `bad` on a plugin's span names; a span gone meanwhile is a page to reload. */
  output(plugin: string, span: string): PluginOutput {
    const found = this.tabsOf.get(plugin)?.tab.spans.find((each) => each.id === span)?.output;
    if (!found) throw new Error(`The ${plugin} tab has no such entry any more. Reload the page.`);
    return found;
  }

  /** The chips the plugins set on a checkout's row. */
  chips(checkout: string): PluginChip[] {
    return [...(this.chipsOf.get(checkout)?.values() ?? [])];
  }
}
