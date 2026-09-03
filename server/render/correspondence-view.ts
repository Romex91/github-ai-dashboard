// The "manage archived / unimportant" popup, and the counts that move with it.
// Server-rendered because the server owns the list, its sort order and its counts.
//
// CLOSING is a signal, not a request. The popup lives inside a host element that
// is always in the page and shown by `data-show="$_popupOpen"`, so dismissing it
// is `$_popupOpen = false` — no round-trip to render nothing.
import { escapeHtml } from '../lib/helpers.ts';
import { href } from './row-render.ts';
import type { ItemMap } from '../../shared/types.ts';

export type ManagedKind = 'archive' | 'unimportant';

interface ManagedView {
  title: string;
  endpoint: string;
  buttonLabel: string;
}

export const MANAGED: Record<ManagedKind, ManagedView> = {
  archive: {
    title: 'Archived items',
    endpoint: '/api/correspondence-archive/restore',
    buttonLabel: 'unarchive',
  },
  unimportant: {
    title: 'Unimportant items',
    endpoint: '/api/correspondence-unimportant/restore',
    buttonLabel: 'important',
  },
};

/**
 * Sort, never insertion order.
 *
 * Insertion order is the order THIS server's AI stream happened to judge each
 * row, which differs between the A/B twins (independent caches, concurrency 8),
 * so an unsorted list makes two identical dashboards diff on pixels. updatedAt
 * is GitHub's own timestamp and is the same on both sides; lastCommentAt covers
 * entries written before updatedAt was stored, and the URL breaks ties that
 * a stable sort would otherwise leave in insertion order.
 */
export function sortedUrls(items: ItemMap): string[] {
  const key = (url: string): string => {
    const entry = items[url];
    if (!entry || typeof entry === 'string') return '';
    return entry.updatedAt || entry.lastCommentAt || '';
  };
  return Object.keys(items).sort((a, b) => key(b).localeCompare(key(a)) || a.localeCompare(b));
}

/** The popup's contents, for patching into #popup-host. */
export function managedPopup(kind: ManagedKind, items: ItemMap, query = ''): string {
  const view = MANAGED[kind];
  const urls = sortedUrls(items);
  const rows = urls.length === 0
    ? '<div style="color:#8b949e">No items.</div>'
    : urls.map(url => {
      const entry = items[url];
      const title = entry && typeof entry !== 'string' && entry.title ? entry.title : url;
      return `<div class="archive-item" data-testid="managed-item">`
        + `<a href="${escapeHtml(url)}" target="_blank">${escapeHtml(title)}</a>`
        + `<button class="unarchive-btn" data-testid="managed-action"`
        + ` data-on:click="@post('${href(view.endpoint, { url }, query)}')">${view.buttonLabel}</button>`
        + `</div>`;
    }).join('');

  return `<div id="popup-host" data-testid="popup-host" data-show="$_popupOpen">
    <div class="update-overlay" id="archive-overlay" data-testid="popup-overlay"
         style="display:block" data-on:click="$_popupOpen = false"></div>
    <div class="update-popup" id="archive-popup" data-testid="popup" style="display:block">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
            <span style="color:#c9d1d9;font-size:14px;font-weight:600">${escapeHtml(view.title)} (${urls.length})</span>
            <span style="cursor:pointer;color:#8b949e;font-size:18px" data-testid="popup-close"
                  data-on:click="$_popupOpen = false">×</span>
        </div>
        ${rows}
    </div>
</div>`;
}

/** The empty host the page ships with, so there is always something to patch. */
export function popupHost(): string {
  return `<div id="popup-host" data-testid="popup-host" data-show="$_popupOpen"></div>`;
}
