import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';
import { PLUGIN_PERIODS, type PluginPeriod } from '../../shared/types.ts';

/**
 * Which period each plugin's tab shows (today, yesterday, the last 7 or 30
 * days), as picked on the tab. One file per data directory, like the
 * Correspondence period, so a redraw of the tab — a reload, or a change the
 * plugin sends to an open page — keeps what was picked.
 */
export class PluginPeriods {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'plugin-periods.json'); }

  of(plugin: string): PluginPeriod {
    const picked = readJson<Record<string, string>>(this.file, {})[plugin];
    return (PLUGIN_PERIODS as readonly string[]).includes(picked ?? '') ? picked as PluginPeriod : 'today';
  }

  set(plugin: string, period: string): PluginPeriod {
    if (!(PLUGIN_PERIODS as readonly string[]).includes(period)) throw new Error(`Unknown period: ${period}`);
    writeJson(this.file, { ...readJson<Record<string, string>>(this.file, {}), [plugin]: period });
    return period as PluginPeriod;
  }
}
