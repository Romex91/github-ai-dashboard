// The "manage archived / unimportant" popup, and the counts that move with it.
// Server-rendered because the server owns the list, its sort order and its counts.
//
// CLOSING is a signal, not a request. The popup lives inside a host element that
// is always in the page and shown by `data-show="$_popupOpen"`, so dismissing it
// is `$_popupOpen = false` — no round-trip to render nothing.
import { escapeHtml } from '../lib/helpers.ts';
import { closeCross, correspondenceRow, correspondenceSection, correspondenceTab, ctxFor, href, infoLine, type CorrespondenceCtx } from './row-render.ts';
import { signals, sortAgain, type Patcher } from './stream-patch.ts';
import type { RepoColorMap } from '../lib/repo-colors.ts';
import type { ColumnLayouts, DashItem, ItemMap, Section, TriageState } from '../../shared/types.ts';

type ManagedKind = 'archive' | 'unimportant';

const MANAGED: Record<ManagedKind, { title: string; endpoint: string; buttonLabel: string }> = {
  archive: { title: 'Archived items', endpoint: '/api/correspondence-archive/restore', buttonLabel: 'unarchive' },
  unimportant: { title: 'Unimportant items', endpoint: '/api/correspondence-unimportant/restore', buttonLabel: 'important' },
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
function sortedUrls(items: ItemMap): string[] {
  const stamp = (url: string): string => items[url]!.updatedAt || items[url]!.lastCommentAt || '';
  return Object.keys(items).sort((a, b) => stamp(b).localeCompare(stamp(a)) || a.localeCompare(b));
}

/** The popup's contents, for patching into #popup-host. */
function managedPopup(kind: ManagedKind, items: ItemMap, query: string): string {
  const view = MANAGED[kind];
  const urls = sortedUrls(items);
  return (
    `<div id="popup-host" data-testid="popup-host" data-show="$_popupOpen">`
      + `<div class="update-overlay" id="archive-overlay" data-testid="popup-overlay"`
        + ` style="display:block" data-on:click="$_popupOpen = false"></div>`
      + `<div class="update-popup" id="archive-popup" data-testid="popup" style="display:block">`
        + `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">`
          + `<span style="color:#c9d1d9;font-size:14px;font-weight:600">${escapeHtml(view.title)} (${urls.length})</span>`
          + closeCross('popup-close', '$_popupOpen = false')
        + `</div>`
        + (urls.length === 0 ? `<div style="color:#8b949e">No items.</div>` : '')
        + urls.map((url) => (
          `<div class="archive-item" data-testid="managed-item">`
            + `<a href="${escapeHtml(url)}" target="_blank">${escapeHtml(items[url]!.title || url)}</a>`
            + `<button class="unarchive-btn" data-testid="managed-action"`
              + ` data-on:click="@post('${href(view.endpoint, { url }, query)}')">${view.buttonLabel}</button>`
          + `</div>`
        )).join('')
      + `</div>`
    + `</div>`
  );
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
  editor: string | null;
  query: string;
  /** How each kind of row lays out its columns. */
  columnLayouts: ColumnLayouts;
  /** Whether the page opens on this tab. */
  open?: boolean;
}

/** The four sections, in page order: where its rows come from, its fold key, and its heading. */
const SECTIONS: { section: Section; key: string; label: (user: string, shown: number) => string }[] = [
  { section: 'mentioned', key: 'mentionedPrs', label: (user, shown) => `@${user} mentioned in PRs (${shown})` },
  { section: 'commented-pr', key: 'commentedPrs', label: (user, shown) => `@${user}'s comments in PRs (${shown})` },
  { section: 'mentioned-issue', key: 'mentionedIssues', label: (user, shown) => `@${user} mentioned in Issues (${shown})` },
  { section: 'commented-issue', key: 'commentedIssues', label: (user, shown) => `@${user}'s comments in Issues (${shown})` },
];
export const CORRESPONDENCE_FOLD_KEYS = SECTIONS.map(({ key }) => key);
/** A PR row names its author and state; an issue row does not. */
const WITH_AUTHOR: Section[] = ['mentioned', 'commented-pr'];

/**
 * Every correspondence row plus all three counts, built from current state —
 * the fragments the page ships with AND the ones a patch replaces, so the two
 * cannot disagree.
 *
 * SECTION at a time, not row at a time. A section's heading states how many
 * rows it has, so archiving one has to move the heading and the list together;
 * sending the rows alone left every heading frozen at its first-paint number.
 */
export function correspondenceFragments(view: CorrespondenceView): { sections: string[]; tab: string; archiveInfo: string; unimportantInfo: string } {
  const { triage, query } = view;
  const ctx: CorrespondenceCtx = {
    repoColor: (repoShort: string) => view.repoColors[repoShort] || '#8b949e',
    archived: new Set(Object.keys(triage.archived)),
    unimportant: new Set(Object.keys(triage.unimportant)),
    markedImportant: new Set(triage.markedImportant),
    autoUnarchived: new Set(triage.autoUnarchived),
  };
  const user = escapeHtml(view.username);
  let visible = 0;
  const sections = SECTIONS.map(({ section, key, label }) => {
    const items = view.items.filter((item) => item.section === section);
    const shown = items.filter((item) => !ctx.archived.has(item.html_url) && !ctx.unimportant.has(item.html_url)).length;
    visible += shown;
    const withAuthor = WITH_AUTHOR.includes(section);
    const rows = items.map((item) => correspondenceRow(item, ctxFor(item, query, view.editor, view.columnLayouts), { includeAuthor: withAuthor, includeState: withAuthor }, ctx));
    return correspondenceSection(key, label(user, shown), rows.join('\n'), query, view.columnLayouts);
  });
  return {
    sections,
    tab: correspondenceTab(visible, view.open),
    archiveInfo: infoLine('archive', ctx.archived.size, '/api/correspondence-archive/popup', query),
    unimportantInfo: infoLine('unimportant', ctx.unimportant.size, '/api/correspondence-unimportant/popup', query),
  };
}

export function patchCorrespondence(patch: Patcher, view: CorrespondenceView): void {
  const { sections, tab, archiveInfo, unimportantInfo } = correspondenceFragments(view);
  for (const fragment of [...sections, tab, archiveInfo, unimportantInfo]) patch.patchElements(fragment);
  sortAgain(patch);
}

/** The manage popup, opened — or closed, once the last item has left it: an empty popup has nothing to manage. */
export function patchPopup(patch: Patcher, kind: ManagedKind, items: ItemMap, query: string): void {
  patch.patchElements(managedPopup(kind, items, query));
  signals(patch, { _popupOpen: Object.keys(items).length > 0 });
}
