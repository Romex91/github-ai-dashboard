// A plugin's tab (shared/plugin.ts, PluginTab): a calendar where time runs
// down, one column per day of the period picked on the tab, each day split in
// two — the events, a narrow column per lane, each a box at its own time, and the
// spans as bars, with a gear and `bad` on every bar an AI wrote for. All there is
// to know about a box or a bar is on the card its hover opens (CSS only: no script). The user zooms with `$_ptZoom` (pixels
// an hour, the page's own signal): every position is a multiple of it in CSS,
// so a zoom redraws nothing. Pure: the plugin's data in, HTML out.
// Nothing here knows what a plugin does; its texts are escaped like any other data.
import { escapeHtml } from '../lib/helpers.ts';
import type { PluginEvent, PluginSpan, PluginTab } from '../../shared/plugin.ts';
import { PLUGIN_PERIODS, type PluginPeriod } from '../../shared/types.ts';
import { attr, href, navTab, promptGear, tabPanel } from './row-render.ts';

/** A plugin's tab as the page holds it: whose, what, and the period picked on it. */
export interface PluginTabView { plugin: string; tab: PluginTab; period: PluginPeriod }

/** The tab name a plugin's tab goes by in `$_tab`, its ids and localStorage: letters and digits of the plugin's name. */
export const pluginTabName = (plugin: string): string => `plugin-${plugin.replace(/[^A-Za-z0-9]/g, '')}`;

const HOUR_MS = 60 * 60 * 1000;
/** Hover text, as an attribute: the plugin's text escaped, its lines kept as lines (an entity, so no line break is in the markup). */
const tip = (text: string): string => escapeHtml(text).replace(/\n/g, '&#10;');
/** Pixels an hour down the calendar, at first; the zoom buttons scale it by ZOOM_STEP between ZOOM_MIN and ZOOM_MAX. */
const PX = 44;
const ZOOM_STEP = 1.5;
const ZOOM_MIN = 12;
const ZOOM_MAX = 400;
/** `hours` hours down the calendar, at the zoom the page is at. */
const down = (hours: number): string => `calc(var(--pt-px) * ${hours.toFixed(3)})`;

const PERIOD_LABELS: Record<PluginPeriod, string> = { today: 'Today', yesterday: 'Yesterday', '7d': 'Last 7 days', '30d': 'Last 30 days' };

const clock = (at: number): string => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const dayName = (at: number): string => new Date(at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const duration = (ms: number): string => {
  const minutes = Math.round(ms / 60000);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
};

/** Local midnight `back` days before the one `now` is in. Built from the date, so a DST day is still one day. */
function midnight(now: number, back: number): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - back).getTime();
}

/** The days the period shows, oldest first, as [start, end) — none before the data starts, but always one. */
function daysOf(period: PluginPeriod, now: number, from: number): [number, number][] {
  const backs = period === 'today' ? [0] : period === 'yesterday' ? [1] : [...Array(period === '7d' ? 7 : 30).keys()].reverse();
  const days = backs.map((back): [number, number] => [midnight(now, back), midnight(now, back - 1)]);
  const covered = days.filter(([, end]) => end > from);
  return covered.length ? covered : days.slice(-1);
}

/** The pieces of each span inside one day. */
function piecesIn(spans: PluginSpan[], [start, end]: [number, number], now: number): { span: PluginSpan; from: number; to: number }[] {
  return spans.flatMap((span) => {
    const from = Math.max(span.start, start);
    const to = Math.min(span.stop ?? now, end);
    return to > from ? [{ span, from, to }] : [];
  });
}

/** The hours the calendar shows: from the first thing in the period to the last, an hour either side; a working day when there is nothing. */
function hoursOf(days: [number, number][], events: PluginEvent[], spans: PluginSpan[], now: number): [number, number] {
  const hours: number[] = [];
  for (const day of days) {
    for (const event of events) if (event.at >= day[0] && event.at < day[1]) hours.push((event.at - day[0]) / HOUR_MS);
    for (const piece of piecesIn(spans, day, now)) hours.push((piece.from - day[0]) / HOUR_MS, (piece.to - day[0]) / HOUR_MS);
  }
  if (!hours.length) return [9, 18];
  let first = Math.max(0, Math.floor(Math.min(...hours)) - 1);
  let last = Math.min(24, Math.ceil(Math.max(...hours)) + 1);
  // At least six hours: a short day still reads as a day.
  if (last - first < 6) { last = Math.min(24, first + 6); first = Math.max(0, last - 6); }
  return [first, last];
}

const EVENT_COLOR = '#d29922';

/** An event's card: its tag (or lane), when, what happened, and what came of it. */
function eventCard(event: PluginEvent): string {
  return `<div class="pt-pop" data-testid="plugin-pop">`
    + `<div class="pt-pop-head"><span class="pt-pop-chip" style="background:${attr(event.color ?? EVENT_COLOR)}"></span>`
      + `<span class="pt-pop-title">${escapeHtml(event.tag ?? event.lane)}</span>${event.tag ? `<span class="pt-pop-lane">${escapeHtml(event.lane)}</span>` : ''}`
      + `<span class="pt-pop-when">${clock(event.at)}${event.until && clock(event.until) !== clock(event.at) ? `–${clock(event.until)}` : ''}</span></div>`
    + `<div class="pt-pop-note">${escapeHtml(event.label)}${event.detail ? `<span class="pt-pop-detail">${escapeHtml(event.detail)}</span>` : ''}</div>`
  + `</div>`;
}

/** `pt-left`: the card opens to the left — for an element in the right half of the calendar, so the card stays on the screen. */
const side = (left: boolean): string => (left ? ' pt-left' : '');

/** One lane of one day: each event a box at its time, as tall as it lasted (a moment: the thinnest that still shows). */
function laneColumn(events: PluginEvent[], top: (at: number) => number, left: boolean): string {
  return events.map((event) => {
    const y = top(event.at);
    return `<div class="pt-event${side(left)}" data-testid="plugin-event" style="top:${down(y)};height:max(4px, ${down(top(event.until ?? event.at) - y)});background:${attr(event.color ?? EVENT_COLOR)}">`
      + `<div class="pt-event-text">${escapeHtml(event.label)}</div>${eventCard(event)}</div>`;
  }).join('');
}

/** A bar's card: what it was, when, for how long, and the plugin's facts about it. */
function spanCard(span: PluginSpan, now: number): string {
  const facts = span.facts ?? [];
  return `<div class="pt-pop" data-testid="plugin-pop">`
    + `<div class="pt-pop-head"><span class="pt-pop-chip" style="background:${attr(span.color ?? '#1f6feb')}"></span><span class="pt-pop-title">${escapeHtml(span.title)}</span></div>`
    + `<div class="pt-pop-time"><span>${escapeHtml(dayName(span.start))} · ${clock(span.start)}–${span.stop === null ? 'now' : clock(span.stop)}</span>`
      + `<span class="pt-pop-dur">${duration((span.stop ?? now) - span.start)}</span></div>`
    + (facts.length ? `<div class="pt-pop-facts">${facts.map((fact) =>
      `<span class="pt-pop-name">${escapeHtml(fact.name)}</span><span${fact.tone ? ` class="pt-tone-${fact.tone}"` : ''}>${escapeHtml(fact.value)}</span>`).join('')}</div>` : '')
  + `</div>`;
}

function spanColumn(pieces: { span: PluginSpan; from: number; to: number }[], top: (at: number) => number, plugin: string, query: string, now: number, left: boolean): string {
  return pieces.map(({ span, from, to }) => {
    const y = top(from);
    return `<div class="pt-bar${side(left)}" data-testid="plugin-span" style="top:${down(y)};height:max(3px, ${down(top(to) - y)})${span.color ? `;background:${attr(span.color)}` : ''}">`
      // Its name and times on the bar itself, as much as fits; the card has the rest.
      + `<div class="pt-bar-text"><div class="pt-bar-title">${escapeHtml(span.title)}</div>`
        + `<div class="pt-bar-when">${clock(span.start)}–${span.stop === null ? 'now' : clock(span.stop)} · ${duration((span.stop ?? now) - span.start)}</div></div>`
      + (span.output ? `<span class="pt-bar-tools">${promptGear({ plugin, span: span.id }, query)}</span>` : '')
      + spanCard(span, now)
    + `</div>`;
  }).join('');
}

function calendar(tab: PluginTab, plugin: string, period: PluginPeriod, now: number, query: string, fit = false): string {
  const days = daysOf(period, now, tab.from);
  const [first, last] = hoursOf(days, tab.events, tab.spans, now);
  const hours = last - first;
  // The lanes of the period, in the order they first come up, the same lanes every day; and the key: each tag's colour.
  const inPeriod = [...tab.events].sort((a, b) => a.at - b.at).filter((event) => event.at >= days[0]![0] && event.at < days.at(-1)![1]);
  const lanes = [...new Set(inPeriod.map((event) => event.lane))];
  const tags = new Map<string, string>();
  for (const event of inPeriod) if (event.tag && !tags.has(event.tag)) tags.set(event.tag, event.color ?? EVENT_COLOR);
  const wide = days.length <= 7;
  const columns = days.map((day, at) => {
    // Hours from the top of the calendar.
    const top = (moment: number): number => Math.min(hours, Math.max(0, (moment - day[0]) / HOUR_MS - first));
    const pieces = piecesIn(tab.spans, day, now);
    const total = pieces.reduce((sum, piece) => sum + piece.to - piece.from, 0);
    const boxes = lanes.map((lane) => {
      const mine = inPeriod.filter((event) => event.lane === lane && event.at >= day[0] && event.at < day[1] && top(event.at) < hours);
      return `<div class="pt-lane" data-testid="plugin-lane">${laneColumn(mine, top, (at + 0.25) / days.length > 0.5)}</div>`;
    }).join('');
    const nowLine = now >= day[0] && now < day[1] ? `<div class="pt-now" style="top:${down(top(now))}" title="${tip(`now, ${clock(now)}`)}"></div>` : '';
    return `<div class="pt-day" data-testid="plugin-day">`
      + `<div class="pt-day-head" title="${tip(`${dayName(day[0])}: ${duration(total)} of ${tab.spansTitle}`)}">${escapeHtml(wide ? dayName(day[0]) : String(new Date(day[0]).getDate()))}${total ? `<span class="pt-total">${escapeHtml(duration(total))}</span>` : ''}</div>`
      // Over each lane its name, as much as fits.
      + (wide ? `<div class="pt-sub"><span class="pt-sub-lanes">${lanes.length ? lanes.map((lane) =>
        `<span>${escapeHtml(lane)}</span>`).join('') : escapeHtml(tab.eventsTitle)}</span><span>${escapeHtml(tab.spansTitle)}</span></div>` : '')
      + `<div class="pt-body" style="height:${down(hours)}">`
        // Where each column's middle is, across the calendar: past half, its cards open to the left.
        + `<div class="pt-col pt-lanes">${boxes}</div>`
        + `<div class="pt-col">${spanColumn(pieces, top, plugin, query, now, (at + 0.75) / days.length > 0.5)}</div>`
        + nowLine
      + `</div>`
    + `</div>`;
  }).join('');
  const axis = [...Array(hours).keys()].map((n) => `<div class="pt-hour" style="top:${down(n)}">${String(first + n).padStart(2, '0')}:00</div>`).join('');
  // --pt-px: the zoom, set by the page and kept across a redraw of the panel (the signal is only created when missing).
  // `fit` (the TV page): no zoom; an hour is what makes every hour fit the height the page gives in --pt-fit.
  return (fit
    ? `<div class="pt-cal" data-testid="plugin-timeline" style="--pt-px:calc(var(--pt-fit) / ${hours})">`
    : `<div class="pt-cal" data-testid="plugin-timeline" data-signals__ifmissing="{_ptZoom: ${PX}}" data-style="{'--pt-px': $_ptZoom + 'px'}" style="--pt-px:${PX}px"`
      + ` data-on:wheel="${attr(WHEEL_ZOOM)}">`)
      + `<div class="pt-axis"><div class="pt-day-head"></div>${wide ? '<div class="pt-sub"></div>' : ''}<div class="pt-axis-body" style="height:${down(hours)}">${axis}</div></div>`
      + `<div class="pt-days">${columns}</div>`
    + `</div>`
    + (tags.size ? `<div class="pt-lane-keys" data-testid="plugin-tag-keys">${[...tags].map(([tag, color]) =>
      `<span class="pt-lane-key"><span class="pt-pop-chip" style="background:${attr(color)}"></span>${escapeHtml(tag)}</span>`).join('')}</div>` : '');
}

/**
 * Ctrl + wheel (a trackpad pinch sends the same) zooms, about the point under
 * the mouse: the page scrolls by as much as that point moved. A plain wheel
 * still scrolls the page.
 */
const WHEEL_ZOOM = `if (evt.ctrlKey) { evt.preventDefault();`
  + ` const was = $_ptZoom;`
  + ` $_ptZoom = Math.min(${ZOOM_MAX}, Math.max(${ZOOM_MIN}, was * Math.exp(-evt.deltaY * 0.01)));`
  // Measured from the hour grid's top: the day headers above it do not scale.
  + ` const by = (evt.clientY - el.querySelector('.pt-axis-body').getBoundingClientRect().top) * ($_ptZoom / was - 1);`
  // On the next frame: the calendar has its new height by then, so a page that just grew taller can scroll.
  + ` requestAnimationFrame(() => window.scrollBy(0, by)) }`;

/** Zoom out and in: the page's own signal, no request. */
const zoomButtons = (): string => `<span class="pt-zoom">`
  + `<button type="button" class="pt-zoom-btn" data-testid="plugin-zoom-out" title="Zoom out (or Ctrl + scroll)" data-on:click="$_ptZoom = Math.max(${ZOOM_MIN}, $_ptZoom / ${ZOOM_STEP})">−</button>`
  + `<button type="button" class="pt-zoom-btn" data-testid="plugin-zoom-in" title="Zoom in (or Ctrl + scroll)" data-on:click="$_ptZoom = Math.min(${ZOOM_MAX}, $_ptZoom * ${ZOOM_STEP})">+</button>`
+ `</span>`;

const PLUGIN_TAB_CSS = `
        .pt-head { display: flex; align-items: center; gap: 12px; }
        .pt-cal { display: flex; margin: 8px 0 6px; }
        .pt-axis { width: 44px; flex: none; }
        .pt-axis-body { position: relative; }
        .pt-hour { position: absolute; right: 6px; font-size: 10px; color: #6e7681; transform: translateY(-1px); }
        .pt-zoom { display: inline-flex; gap: 2px; }
        .pt-zoom-btn { width: 26px; height: 24px; background: #21262d; color: #c9d1d9; border: 1px solid #30363d; border-radius: 4px; cursor: pointer; font-size: 15px; line-height: 1; }
        .pt-zoom-btn:hover { background: #30363d; }
        .pt-bar-text { position: absolute; inset: 0; overflow: hidden; padding: 2px 6px; color: #fff; font-size: 11px; line-height: 1.3; }
        .pt-bar-title { font-weight: 600; overflow-wrap: anywhere; }
        .pt-bar-when { opacity: 0.85; white-space: nowrap; }
        .pt-bar:has(.pt-bar-tools) .pt-bar-title { padding-right: 52px; }
        .pt-bar-tools { position: absolute; top: 1px; right: 2px; display: inline-flex; gap: 2px; font-size: 11px; padding: 0 2px; background: rgba(13, 17, 23, 0.8); border-radius: 3px; }
        .pt-days { display: flex; flex: 1; gap: 3px; min-width: 0; }
        .pt-day { flex: 1; min-width: 0; }
        .pt-day-head { height: 18px; font-size: 11px; color: #8b949e; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .pt-total { color: #58a6ff; margin-left: 6px; }
        .pt-sub { display: flex; gap: 2px; height: 16px; font-size: 10px; color: #6e7681; }
        .pt-sub span { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
        .pt-sub-lanes { display: flex; gap: 1px; }
        .pt-sub-lanes > span { flex: 1; min-width: 0; padding-top: 1px; }
        .pt-body { position: relative; display: flex; gap: 2px; background-color: #0d1117; background-image: linear-gradient(to bottom, #21262d 1px, transparent 1px); background-size: 100% var(--pt-px); border: 1px solid #21262d; border-radius: 3px; }
        .pt-col { position: relative; flex: 1; }
        .pt-event { position: absolute; left: 1px; right: 1px; border-radius: 2px; box-shadow: 0 0 0 1px #0d1117; }
        .pt-lanes { display: flex; gap: 1px; }
        .pt-lane { position: relative; flex: 1; min-width: 0; }
        .pt-lane-keys { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 4px 0 0 44px; font-size: 11px; color: #8b949e; }
        .pt-lane-key { display: inline-flex; align-items: center; gap: 5px; }
        .pt-pop-detail { display: block; color: #6e7681; font-size: 11px; }
        .pt-bar { position: absolute; left: 1px; right: 1px; background: #1f6feb; border-radius: 3px; }
        .pt-event:hover, .pt-bar:hover { outline: 1px solid #c9d1d9; z-index: 30; }
        .pt-pop { display: none; position: absolute; top: 0; left: calc(100% + 8px); width: 340px; z-index: 30; pointer-events: none;
          background: #161b22; border: 1px solid #30363d; border-radius: 8px; box-shadow: 0 8px 24px rgba(1, 4, 9, 0.8);
          padding: 10px 12px; color: #c9d1d9; font-size: 12px; line-height: 1.45; white-space: normal; text-align: left; }
        .pt-left > .pt-pop { left: auto; right: calc(100% + 8px); }
        .pt-event-text { position: absolute; inset: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; padding: 0 4px; color: #0d1117; font-size: 10px; line-height: 12px; }
        .pt-pop-note { padding-top: 2px; }
        .pt-pop-lane { color: #8b949e; font-size: 11px; }
        .pt-event { container-type: size; }
        @container (max-height: 11px) { .pt-event-text { display: none; } }
        .pt-event:hover > .pt-pop, .pt-bar:hover > .pt-pop { display: block; }
        .pt-pop-head { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
        .pt-pop-chip { flex: none; width: 10px; height: 10px; border-radius: 3px; }
        .pt-pop-title { font-size: 13px; font-weight: 600; color: #f0f6fc; }
        .pt-pop-when { margin-left: auto; color: #8b949e; }
        .pt-pop-time { display: flex; justify-content: space-between; align-items: baseline; color: #8b949e; padding-bottom: 8px; margin-bottom: 8px; border-bottom: 1px solid #21262d; }
        .pt-pop-dur { font-size: 16px; font-weight: 600; color: #58a6ff; }
        .pt-pop-facts { display: grid; grid-template-columns: max-content 1fr; gap: 3px 12px; }
        .pt-pop-name { color: #8b949e; }
        .pt-tone-good { color: #3fb950; } .pt-tone-bad { color: #f85149; } .pt-tone-muted { color: #6e7681; }
        .pt-now { position: absolute; left: 0; right: 0; height: 0; border-top: 2px solid #f85149; }
        .pt-legend { color: #8b949e; font-size: 12px; margin: 4px 0 12px; }`;

/** The tab on the TV page: its title, its period, and the calendar fitted to the pane (the page sets --pt-fit). */
export function pluginTvPane({ plugin, tab, period }: PluginTabView, now: number, query: string): string {
  return `<style>${PLUGIN_TAB_CSS}</style>`
    + `<h2 class="tv-title">${escapeHtml(tab.title)} <span class="tv-count">${PERIOD_LABELS[period]}</span></h2>`
    + calendar(tab, plugin, period, now, query, true);
}

/** The tab's button, for the tab bar. */
export function pluginNavTab({ plugin, tab }: PluginTabView, open = false): string {
  return navTab(pluginTabName(plugin), escapeHtml(tab.title), open);
}

/** The tab's panel, whole: what the page draws, and what a change to the tab or its period patches. */
export function pluginPanel({ plugin, tab, period }: PluginTabView, now: number, query: string, open = false): string {
  return tabPanel(pluginTabName(plugin), open,
    // Its styles travel with it: a page without plugins carries none of them.
    `<style>${PLUGIN_TAB_CSS}</style>`
      + `<h1 class="section-heading pt-head">${escapeHtml(tab.title)} `
        + `<select class="period-select" data-testid="plugin-period"`
          + ` data-on:change="@post('${attr(href('/api/plugin-period', { plugin }, query))}&period=' + evt.target.value)">`
          + PLUGIN_PERIODS.map((value) => `<option value="${attr(value)}"${value === period ? ' selected' : ''}>${PERIOD_LABELS[value]}</option>`).join('')
        + `</select>`
        + zoomButtons()
      + `</h1>`
      + calendar(tab, plugin, period, now, query)
      + (tab.legend ? `<p class="pt-legend">${escapeHtml(tab.legend)}</p>` : ''));
}
