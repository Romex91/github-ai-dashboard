// A machine as every page draws it: its name in its own colour, and the line
// that says how busy it is.
//
// The colour: one per machine name, the same in every element that names a
// machine (a checkout's path, the hosts dialog, the checkout dialogs). Each
// page carries the rules for the machines it knows (hostColorCss), and an
// element only says which machine it is (hostClass).
//
// The load: one `_hostLoad` signal per machine, the text already written, sent
// again by the page's stream when it reads differently. Every place that shows
// a machine's load is a `data-text` of that signal, so one patch moves them all,
// in a dialog drawn long before as well.
import { escapeHtml } from '../lib/helpers.ts';
import type { HostLoad, SshHost } from '../../shared/types.ts';

/**
 * Easy to tell apart on the dark page, and none of them red, which says
 * something failed. More machines than colours share them again.
 */
const PALETTE = ['#d2a8ff', '#79c0ff', '#ffa657', '#7ee787', '#f2cc60', '#56d4dd', '#ffbedd', '#a5a5ff', '#b6e3a1'];

/** Letters, digits and `_` only: safe in a class, an attribute and a signal's name as it is. */
const slug = (name: string): string => name.replace(/[^A-Za-z0-9]/g, '_');

/** The class that colours an element as the machine `name`. */
export function hostClass(name: string): string {
  return `host-${slug(name)}`;
}

/** A machine's name, in its colour. */
export function hostName(name: string): string {
  return `<span class="host-name ${hostClass(name)}" data-testid="host-name">${escapeHtml(name)}</span>`;
}

/** The name a machine goes by on the page: the one paths are written with. */
export function shownName(entry: SshHost): string {
  return entry.machine || entry.host;
}

/**
 * The colour rules for these machines. A name starts at the colour its hash
 * picks and moves on to the next one still free, the names taken in order, so
 * two machines on one page differ while there are colours enough. The class is
 * doubled to win over an element's own colour, whatever comes first in the CSS.
 */
export function hostColorCss(hosts: SshHost[]): string {
  const names = [...new Set(hosts.map(shownName))].sort();
  const taken = new Set<number>();
  return names.map((name) => {
    let at = [...name].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7) % PALETTE.length;
    for (let tries = 0; taken.has(at) && tries < PALETTE.length; tries++) at = (at + 1) % PALETTE.length;
    taken.add(at);
    return `.${hostClass(name)}.${hostClass(name)} { color: ${PALETTE[at]}; }`;
  }).join(' ');
}

/** A machine's key in `_hostLoad`: its ssh alias, or `here`. */
function loadKey(host: string | null): string {
  return host === null ? 'here' : `s_${slug(host)}`;
}

/** kB as GB: one decimal under 10. */
const gb = (kb: number): string => {
  const value = kb / 1024 / 1024;
  return value < 10 ? value.toFixed(1) : String(Math.round(value));
};

/** How full a measure is, as the page draws it: `v` percent used, its words, and green / yellow / red. */
interface Gauge { v: number; text: string; tone: 'ok' | 'warn' | 'bad' | 'none' }

const gauge = (used: number, text: string): Gauge =>
  ({ v: Math.round(used), text, tone: used < 70 ? 'ok' : used < 90 ? 'warn' : 'bad' });
const NONE: Gauge = { v: 0, text: '–', tone: 'none' };

/** A machine's `_hostLoad` entry: its terminals, and a gauge per measure. */
interface LoadSignal {
  active: number;
  frozen: number;
  total: number;
  cpu: Gauge;
  ram: Gauge;
  swap: Gauge;
  disk: Gauge;
}

/** A measure of `free` out of `total` kB. */
const space = (free: number, total: number): Gauge =>
  (total ? gauge(100 * (1 - free / total), `${gb(free)}/${gb(total)} GB free`) : NONE);

function loadSignal({ terminals, load }: HostLoad): LoadSignal {
  return {
    ...terminals,
    cpu: load?.cpu === null || !load ? NONE : gauge(load.cpu, `${load.cpu}%`),
    ram: load ? space(load.memFree, load.memTotal) : NONE,
    swap: load ? space(load.swapFree, load.swapTotal) : NONE,
    disk: load ? space(load.diskFree, load.diskTotal) : NONE,
  };
}

/** The page's `_hostLoad`: every machine's entry, by its key. Declared with the page, patched by its stream. */
export function hostLoadSignals(loads: HostLoad[]): { _hostLoad: Record<string, LoadSignal> } {
  return { _hostLoad: Object.fromEntries(loads.map((entry) => [loadKey(entry.host), loadSignal(entry)])) };
}

const MEASURES = [['cpu', 'CPU'], ['ram', 'RAM'], ['swap', 'swap'], ['disk', 'disk']] as const;

/** Its terminals, with the row's own icons: the turning circle for those at work, the snowflake for those standing still. */
function terminalsPart(at: string): string {
  return `<span class="hl-term" title="terminals: at work, standing still, all">`
    + `<span class="term-active"></span><b data-text="${at}.active"></b>`
    + ` <span class="term-frozen">❄</span><b data-text="${at}.frozen"></b>`
    + ` <span class="hl-of">of</span> <b data-text="${at}.total"></b> terminals</span>`;
}

/**
 * A machine's load, wherever a dialog names a machine: its terminals, then a
 * bar per measure, filled as far as the measure is used, in its tone, with the
 * words inside. Read from its `_hostLoad` entry, so the stream moves every bar.
 * Only for a machine the page was drawn with (this one, a connected host): a
 * key the page never declared is an error to read.
 */
export function hostLoadLine(host: string | null): string {
  const at = `$_hostLoad.${loadKey(host)}`;
  const measure = ([m, label]: readonly [string, string]): string =>
    `<span class="hl-bar hl-${m}">`
      + `<span class="hl-fill" data-style:width="${at}.${m}.v + '%'" data-attr:data-tone="${at}.${m}.tone"></span>`
      + `<span class="hl-in">${label} <b data-text="${at}.${m}.text"></b></span>`
    + `</span>`;
  return `<span class="host-load" data-testid="host-load">${terminalsPart(at)}${MEASURES.map(measure).join('')}</span>`;
}

/** What a page that names machines is drawn with: the machines it knows (their colours) and their loads now. */
export interface PageHosts {
  hosts: SshHost[];
  loads: HostLoad[];
}

/** The page's `_hostLoad` as its body's data-signals declares it: `_hostLoad: ${hostLoadValue(…)}`. */
export function hostLoadValue({ loads }: PageHosts): string {
  return escapeHtml(JSON.stringify(hostLoadSignals(loads)._hostLoad));
}

/** In a page's head: the load line's look and every known machine's colour. */
export function hostStyle({ hosts }: PageHosts): string {
  return `<style>${HOST_CSS} ${hostColorCss(hosts)}</style>`;
}

const HOST_CSS = `
        /* A grid, so the measures stand in the same place on every machine: terminals, CPU, RAM; swap and disk under CPU and RAM. */
        .host-load { display: inline-grid; grid-template-columns: 150px max-content max-content; gap: 6px 18px; align-items: center; font-size: 11px; color: #8b949e; font-weight: 400; }
        .host-load b { color: #c9d1d9; font-weight: 600; }
        .host-load .hl-swap { grid-column: 2; }
        .hl-term { display: inline-flex; align-items: center; gap: 4px; }
        .hl-term .term-active { width: 9px; height: 9px; }
        .hl-of { color: #6e7681; }
        .hl-bar { position: relative; display: inline-block; width: 200px; height: 18px; border-radius: 4px; background: #21262d; overflow: hidden; }
        .hl-fill { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 4px; opacity: .45; background: #3fb950; transition: width .6s ease; }
        .hl-fill[data-tone=warn] { background: #715a28; opacity: 1; } .hl-fill[data-tone=bad] { background: #f85149; } .hl-fill[data-tone=none] { background: transparent; }
        .hl-in { position: relative; display: block; line-height: 18px; padding: 0 7px; white-space: nowrap; color: #c9d1d9; }`;
