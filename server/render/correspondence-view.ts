// The "manage archived / unimportant" popup, and the counts that move with it.
// Server-rendered because the server owns the list, its sort order and its counts.
//
// CLOSING is a signal, not a request. The popup lives inside a host element that
// is always in the page and shown by `data-show="$_popupOpen"`, so dismissing it
// is `$_popupOpen = false` — no round-trip to render nothing.
import { escapeHtml } from '../lib/helpers.ts';
import { correspondenceRow, correspondenceSection, correspondenceTab, ctxFor, href, infoLine, type CorrespondenceCtx } from './row-render.ts';
import { signals, type Patcher } from './stream-patch.ts';
import type { RepoColorMap } from '../lib/repo-colors.ts';
import type { DashItem, Ide, ItemMap, Section, TriageState } from '../../shared/types.ts';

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

/** Everything the correspondence rows and their counts are rendered from. */
export interface CorrespondenceView {
  items: DashItem[];
  username: string;
  triage: TriageState;
  repoColors: RepoColorMap;
  ides: Ide[];
  query: string;
}

const WITH_AUTHOR: Section[] = ['mentioned', 'commented-pr'];
const SECTION_OF: Partial<Record<Section, string>> = {
  mentioned: 'mentionedPrs',
  'commented-pr': 'commentedPrs',
  'mentioned-issue': 'mentionedIssues',
  'commented-issue': 'commentedIssues',
};

/**
 * Every correspondence row plus all three counts, rebuilt from current state.
 *
 * SECTION at a time, not row at a time. A section's heading states how many
 * rows it has, so archiving one has to move the heading and the list together;
 * sending the rows alone left every heading frozen at its first-paint number.
 * Same fragment the page ships with — see correspondenceSection().
 */
export function patchCorrespondence(patch: Patcher, view: CorrespondenceView): void {
  const { triage, query } = view;
  const ctx: CorrespondenceCtx = {
    repoColor: (repoShort: string) => view.repoColors[repoShort] || '#8b949e',
    archived: new Set(Object.keys(triage.archived)),
    unimportant: new Set(Object.keys(triage.unimportant)),
    markedImportant: new Set(triage.markedImportant),
    autoUnarchived: new Set(triage.autoUnarchived),
  };
  const user = escapeHtml(view.username);
  const LABEL_OF = (key: string, n: number): string => ({
    mentionedPrs: `@${user} mentioned in PRs (${n})`,
    commentedPrs: `@${user}'s comments in PRs (${n})`,
    mentionedIssues: `@${user} mentioned in Issues (${n})`,
    commentedIssues: `@${user}'s comments in Issues (${n})`,
  }[key] ?? '');

  const rows: Record<string, string[]> = {
    mentionedPrs: [], commentedPrs: [], mentionedIssues: [], commentedIssues: [],
  };
  const shown: Record<string, number> = {
    mentionedPrs: 0, commentedPrs: 0, mentionedIssues: 0, commentedIssues: 0,
  };
  let visible = 0;
  for (const item of view.items) {
    const key = SECTION_OF[item.section];
    if (!key) continue;
    const hidden = ctx.archived.has(item.html_url) || ctx.unimportant.has(item.html_url);
    if (!hidden) { visible++; shown[key]! += 1; }
    rows[key]!.push(correspondenceRow(item, ctxFor(item, query, view.ides), {
      includeAuthor: WITH_AUTHOR.includes(item.section),
      includeState: WITH_AUTHOR.includes(item.section),
    }, ctx));
  }
  for (const key of Object.keys(rows)) {
    patch.patchElements(correspondenceSection(key, LABEL_OF(key, shown[key]!), rows[key]!.join('\n')));
  }
  patch.patchElements(correspondenceTab(visible));
  patch.patchElements(infoLine('archive', ctx.archived.size, '/api/correspondence-archive/popup', query));
  patch.patchElements(infoLine('unimportant', ctx.unimportant.size, '/api/correspondence-unimportant/popup', query));
}

/** The manage popup, opened — or closed, once the last item has left it: an empty popup has nothing to manage. */
export function patchPopup(patch: Patcher, kind: ManagedKind, items: ItemMap, query: string): void {
  patch.patchElements(managedPopup(kind, items, query));
  signals(patch, { _popupOpen: Object.keys(items).length > 0 });
}
