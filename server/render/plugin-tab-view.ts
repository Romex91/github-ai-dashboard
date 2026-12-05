// A plugin's tab (shared/plugin.ts, PluginTab): a timeline of its lanes from
// `from` up to now, and a table of its rows, with a gear and `bad` next to
// every cell an AI wrote. Pure: the plugin's data in, HTML out. Nothing here
// knows what a plugin does; its texts are escaped like any other data.
import { escapeHtml } from '../lib/helpers.ts';
import type { PluginLane, PluginRow, PluginTab } from '../../shared/plugin.ts';
import { attr, navTab, promptGear, tabPanel } from './row-render.ts';

/** A plugin's tab as the page holds it: whose, and what. */
export interface PluginTabView { plugin: string; tab: PluginTab }

/** The tab name a plugin's tab goes by in `$_tab`, its ids and localStorage: letters and digits of the plugin's name. */
export const pluginTabName = (plugin: string): string => `plugin-${plugin.replace(/[^A-Za-z0-9]/g, '')}`;

const HOUR_MS = 60 * 60 * 1000;

const clock = (at: number): string => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** Where `at` lies between `from` and `to`, in percent of the track, kept on it. */
const percent = (at: number, from: number, to: number): number => Math.min(100, Math.max(0, ((at - from) / Math.max(1, to - from)) * 100));

function lane(each: PluginLane, from: number, now: number): string {
  const spans = each.spans.map((span) => {
    const left = percent(span.start, from, now);
    const width = Math.max(0.15, percent(span.stop ?? now, from, now) - left);
    const until = span.stop === null ? 'now' : clock(span.stop);
    return `<div class="pt-span" data-testid="plugin-span" style="left:${left.toFixed(3)}%;width:${width.toFixed(3)}%${span.color ? `;background:${attr(span.color)}` : ''}"`
      + ` title="${attr(`${clock(span.start)}–${until} ${span.label}`)}"></div>`;
  }).join('');
  const marks = each.marks.map((mark) =>
    `<div class="pt-mark" data-testid="plugin-mark" style="left:${percent(mark.at, from, now).toFixed(3)}%${mark.color ? `;background:${attr(mark.color)}` : ''}"`
      + ` title="${attr(`${clock(mark.at)} ${mark.label}`)}"></div>`).join('');
  return `<div class="pt-lane" data-testid="plugin-lane"><div class="pt-label" title="${attr(each.label)}">${escapeHtml(each.label)}</div><div class="pt-track">${spans}${marks}</div></div>`;
}

/** The hour lines and their labels, over every lane. */
function ruler(from: number, now: number): string {
  const ticks: string[] = [];
  for (let at = Math.ceil(from / HOUR_MS) * HOUR_MS; at <= now; at += HOUR_MS) {
    ticks.push(`<div class="pt-hour" style="left:${percent(at, from, now).toFixed(3)}%"><span>${escapeHtml(clock(at))}</span></div>`);
  }
  return `<div class="pt-lane pt-ruler"><div class="pt-label"></div><div class="pt-track">${ticks.join('')}</div></div>`;
}

function row(each: PluginRow, plugin: string, query: string): string {
  const cells = each.cells.map((text, cell) => {
    const output = each.outputs?.find((out) => out.cell === cell);
    return `<td>${escapeHtml(text)}${output ? promptGear({ plugin, row: each.id, cell }, query) : ''}</td>`;
  }).join('');
  return `<tr data-testid="plugin-row"${each.dim ? ' class="pt-dim"' : ''}>${cells}</tr>`;
}

const PLUGIN_TAB_CSS = `
        .pt-timeline { margin: 8px 0 16px; }
        .pt-lane { display: flex; align-items: center; height: 22px; }
        .pt-label { width: 260px; flex: none; color: #8b949e; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: 8px; }
        .pt-track { position: relative; flex: 1; height: 16px; background: #161b22; border-radius: 3px; }
        .pt-ruler .pt-track { background: none; }
        .pt-hour { position: absolute; top: 0; height: 16px; border-left: 1px solid #30363d; }
        .pt-hour span { position: absolute; left: 3px; top: 1px; font-size: 10px; color: #6e7681; }
        .pt-span { position: absolute; top: 2px; height: 12px; background: #1f6feb; border-radius: 2px; min-width: 2px; }
        .pt-mark { position: absolute; top: 0; width: 2px; height: 16px; background: #d29922; }
        .pt-empty { color: #8b949e; padding: 6px 0; }
        .pt-legend { color: #8b949e; font-size: 12px; margin: 4px 0 12px; }
        .pt-table { width: 100%; border-collapse: collapse; }
        .pt-table th, .pt-table td { text-align: left; padding: 4px 8px; border-bottom: 1px solid #21262d; font-size: 13px; }
        .pt-table th { color: #8b949e; font-weight: 600; }
        .pt-dim td { color: #6e7681; }`;

/** The tab's button, for the tab bar. */
export function pluginNavTab({ plugin, tab }: PluginTabView): string {
  return navTab(pluginTabName(plugin), escapeHtml(tab.title), false);
}

/** The tab's panel, whole: what the page draws and what a change to the tab patches. */
export function pluginPanel({ plugin, tab }: PluginTabView, now: number, query: string): string {
  const from = Math.min(tab.from, now - HOUR_MS);
  return tabPanel(pluginTabName(plugin), false,
    // Its styles travel with it: a page without plugins carries none of them.
    `<style>${PLUGIN_TAB_CSS}</style>`
      + `<h1 class="section-heading">${escapeHtml(tab.title)}</h1>`
      + `<div class="pt-timeline" data-testid="plugin-timeline">`
        + ruler(from, now)
        + (tab.lanes.length ? tab.lanes.map((each) => lane(each, from, now)).join('') : `<div class="pt-empty">Nothing yet.</div>`)
      + `</div>`
      + (tab.legend ? `<p class="pt-legend">${escapeHtml(tab.legend)}</p>` : '')
      + `<table class="pt-table" data-testid="plugin-table">`
        + `<thead><tr>${tab.columns.map((name) => `<th>${escapeHtml(name)}</th>`).join('')}</tr></thead>`
        + `<tbody>${tab.rows.map((each) => row(each, plugin, query)).join('')}</tbody>`
      + `</table>`);
}
