// The TV page (`/tv`): the dashboard on a TV's own browser, made for a 4K
// screen seen from across the room. Four parts, each the same drawing as where
// it comes from: the Checkouts tab, the tray's notifications and its TODO
// list, and the plugins' tabs (plugin-tab-view.ts). Only looked at: every
// button and gear of those drawings is hidden here, its rows ask the server
// for nothing (rowAttrs), and the page keeps itself current over
// `/api/tv-live`, as the tray does. It is the only page a device on the local
// network is served (server.ts, NETWORK_PATHS).
import { escapeHtml } from '../lib/helpers.ts';
import type { DashItem } from '../../shared/types.ts';
import { attr, columnWidthStyle, ctxFor, href, terminalActivitySignals } from './row-render.ts';
import { checkoutWithArtifacts } from './artifact-view.ts';
import { trayTodos, tvFeed, TRAY_CSS, type TrayView } from './tray-html.ts';
import { pluginTvPane, type PluginTabView } from './plugin-tab-view.ts';

export interface TvView {
  /** What the tray draws its notifications and TODO list from. */
  tray: TrayView;
  /** Every checkout, as the Checkouts tab holds them. */
  checkouts: DashItem[];
  /** The plugins' tabs, each at the period the dashboard shows it for. */
  plugins: PluginTabView[];
  /** How much bigger than on a computer the parts draw everything; null: the page picks by its width. */
  zoom: number | null;
}

/** A part of the screen: its title, with a count when it has one, over what it shows. */
const pane = (id: string, title: string, count: number | null, body: string): string =>
  `<section class="tv-pane" data-testid="tv-${id}"><div class="tv-body">`
    + (title ? `<h2 class="tv-title">${escapeHtml(title)}${count === null ? '' : ` <span class="tv-count">${count}</span>`}</h2>` : '')
    + body
  + `</div></section>`;

/** The four parts, under one id: what `/api/tv-live` patches whenever it reads differently. */
export function tvLive({ tray, checkouts, plugins }: TvView): string {
  // The checkout worked in last on top: on a screen that cannot scroll, the bottom is what falls off.
  const recent = [...checkouts].sort((a, b) => (b._lastEditAt ?? 0) - (a._lastEditAt ?? 0));
  const color = (repo: string) => tray.repoColors[repo.split('/').pop() ?? repo] || '#8b949e';
  return (
    `<main id="tv-grid" data-testid="tv-grid">`
      + pane('checkouts', 'Checkouts', checkouts.length,
        `<table class="feed cw-view tv-checkouts"><tbody>${recent.map((item) => checkoutWithArtifacts(item, ctxFor(item, tray.query, false, tray.columnLayouts, 'tv'), color(item.repo), tray.artifacts, tray.artifactsOrigin)).join('')}</tbody></table>`)
      + pane('feed', 'Notifications', tray.fresh.length, tvFeed(tray))
      + pane('todo', 'TODO', tray.todos?.length ?? null, trayTodos(tray))
      // Each plugin tab gets an equal share of its part's height (--pt-count).
      + pane('plugins', '', null, plugins.length
        ? `<div class="tv-plugins" style="--pt-count:${plugins.length}">${plugins.map((view) => pluginTvPane(view, tray.now, tray.query)).join('')}</div>`
        : `<h2 class="tv-title">Plugins</h2><p class="empty">No plugin shows a tab.</p>`)
    + `</main>`
  );
}

export function buildTvHtml(view: TvView): string {
  const { tray } = view;
  const activity = terminalActivitySignals(tray.activity);
  return '<!DOCTYPE html>\n' + (
    `<html lang="en">`
      + `<head>`
        + `<script src="/public/error-banner.ts"></script>`
        + `<meta charset="UTF-8"/>`
        + `<meta name="viewport" content="width=device-width, initial-scale=1"/>`
        + `<title>GitHub AI Dashboard — TV</title>`
        + `<style>${TRAY_CSS}${TV_CSS}</style>`
        + columnWidthStyle(tray.columnWidths)
      + `</head>`
      // The signals the drawings it borrows read, as on the tray page.
      + `<body class="tv"${view.zoom ? ` style="--tv-zoom:${view.zoom}"` : ''} data-signals="{_reload: false, _promptOpen: false, _termOpen: false, _artOpen: false, _dialogOpen: false, _dialogFor: '', _dialogReady: false, _newClone: false, clonePath: '', _coOpen: false, _coFor: '', _coReady: false, _coBusy: false, coBranch: '', _toastAt: '', _toastText: '', _toastN: 0, _streamError: null, _termActive: '${attr(activity._termActive)}', _termFrozen: '${attr(activity._termFrozen)}'}">`
        + `<div hidden data-effect="$_streamError && console.error($_streamError)"></div>`
        + `<div hidden data-effect="$_reload && location.reload()"></div>`
        + (tray.live ? `<div hidden data-testid="tv-live" data-init="@get('${href('/api/tv-live', { build: tray.build }, tray.query)}', {retryMaxCount: Infinity})"></div>` : '')
        + `<div id="_err" style="display:none">There are errors in dev console!!!</div>`
        + tvLive(view)
        + `<div class="tv-size" data-testid="tv-size" data-text="innerWidth + '×' + innerHeight + ' · dpr ' + devicePixelRatio + ' · zoom ' + getComputedStyle(document.body).getPropertyValue('--tv-zoom').trim()"></div>`
        + `<script type="module" src="/public/vendor/datastar-1.0.3.js"></script>`
      + `</body>`
    + `</html>`
  );
}

/**
 * --tv-zoom: everything in a part is drawn that much bigger, about the width
 * the browser says it has over 2500 (the user's TV asked for it this small), so the text is the same size on the glass
 * whatever a TV's browser claims: 3840, 1920, or (often) 1280 — a 4K TV's own
 * browser says 1280×720 and scales that up. The corner says what it claims, its
 * pixel ratio (3: drawn at 4K and sharp; 1: drawn at 720p and stretched) and the zoom it got; `?zoom=` on the link overrides it.
 */
const TV_CSS = `
        body.tv { --tv-zoom: 0.4; height: 100vh; overflow: hidden; }
        @media (min-width: 1100px) { body.tv { --tv-zoom: 0.5; } }
        @media (min-width: 1500px) { body.tv { --tv-zoom: 0.6; } }
        @media (min-width: 1800px) { body.tv { --tv-zoom: 0.75; } }
        @media (min-width: 2500px) { body.tv { --tv-zoom: 1.05; } }
        @media (min-width: 3000px) { body.tv { --tv-zoom: 1.55; } }
        .tv-size { position: fixed; right: 8px; bottom: 4px; z-index: 50; font-size: 11px; color: #484f58; }
        #tv-grid { display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; gap: 6px; height: 100vh; padding: 6px; }
        .tv-pane { min-width: 0; min-height: 0; overflow: hidden; border: 1px solid #30363d; border-radius: 8px; background: #0d1117; }
        /* Zoomed inside the part only: the grid keeps its halves of the screen. */
        .tv-body { zoom: var(--tv-zoom); height: 100%; overflow: hidden; }
        .tv-title { margin: 0; padding: 6px 12px; font-size: 15px; font-weight: 600; color: #e6edf3; background: #161b22; border-bottom: 1px solid #30363d; }
        .tv-count { color: #8b949e; font-weight: 400; }
        .tv-old { opacity: .6; border-top: 1px solid #30363d; }
        .tv-checkouts td { border-bottom: 1px solid #21262d; }
        /* A part is half the screen: the repo's name gets room enough not to break inside a word. */
        @media (min-width: 901px) { .tv .cw-view .repo-col { flex-grow: 12; } }
        .tv-plugins { padding: 0 8px; }
        /* The calendar's hours share the part's height: half the screen, unzoomed, less the title and the day heads. */
        .tv-plugins .pt-cal { --pt-fit: calc((50vh - 24px) / var(--tv-zoom) / var(--pt-count) - 90px); }
        /* Looked at, never pressed: every button, gear and checkbox of the borrowed drawings. */
        .tv .prompt-tools, .tv .action-btn, .tv .inline-action, .tv .todo-check, .tv .feed-bar, .tv .event-read,
        .tv [data-testid="archive-btn"], .tv .event-convo { display: none !important; }
        /* And nothing answers the pointer: a link or a hover card is as much control as a button. */
        body.tv * { pointer-events: none; }`;
