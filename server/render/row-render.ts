// The dashboard's row fragments, rendered in ONE place. The first page load
// (dashboard-html.ts) and the live AI stream (ai-status.ts) put the same cells
// on screen; when each built its own, the chip palette, the state->tone map and
// the diverge labels drifted apart.
//
// GOTCHA, verified in a browser against v1.0.3: inside a `data-on:` expression
// the current element is `el`, NOT `$el`. `$el` parses as a signal named "el",
// evaluates to undefined and fails SILENTLY — no error, the handler just does
// nothing. (The community datastar-skills repo documents `$el`; it is wrong for
// this version.) Same class of trap as a boolean `data-attr:aria-*`.
//
// EVERY exported function returns a COMPLETE element carrying its own id.
// Datastar's default `outer` mode matches on the id, so `statusCell(12, ...)`
// replaces exactly `#status-12`. A fragment without its id has nowhere to land.
import { escapeHtml, daysClass } from '../lib/helpers.ts';
import type { ChipColors, ChipTone, DivergeStatus, FailingCheck, CorrespondenceEntry } from '../../shared/types.ts';

/**
 * Everything a callback URL needs to resolve back to the page that emitted it.
 *
 * `sid` names the SNAPSHOT the row indices are positions in; `test_run_id` names
 * the data directory an A/B run writes into. Threaded as ONE opaque string so a
 * URL cannot carry one and forget the other.
 */
export function pageQuery(sid: string, testRunId = ''): string {
  return `sid=${encodeURIComponent(sid)}`
    + (testRunId ? `&test_run_id=${encodeURIComponent(testRunId)}` : '');
}

/**
 * The attributes every AI-bearing `<tr>` carries.
 *
 * `data-on-intersect__once` IS the lazy loader: a row asks for its own AI status
 * the first time it scrolls into view. Indices arriving before the row's stream
 * is registered are buffered server-side, so there is no handshake to lose.
 * `data-idx` is read by ab-tests/shared.ts settleAi, which forces every visible
 * row in rather than scrolling for them.
 */
export function rowAttrs(index: number, query: string): string {
  return ` data-idx="${index}" data-on-intersect__once="@post('/api/ai-enqueue?index=${index}&${query}')"`;
}

export const GREY_CHIP: ChipColors = { color: '#8b949e', bg: '#1c2128', border: '#30363d' };

export const CHIP_PALETTE: Record<string, ChipColors> = {
  green:  { color: '#3fb950', bg: '#1a3a1a', border: '#238636' },
  yellow: { color: '#d29922', bg: '#3d1f00', border: '#9e6a03' },
  blue:   { color: '#58a6ff', bg: '#0c2d6b', border: '#1f6feb' },
  red:    { color: '#f85149', bg: '#3d0a0a', border: '#da3633' },
  purple: { color: '#a371f7', bg: '#271c4d', border: '#8957e5' },
  muted:  { color: '#484f58', bg: '#161b22', border: '#30363d' },
  grey:   GREY_CHIP,
};

export const STATE_TONES: Record<string, ChipTone> = { open: 'green', merged: 'purple', closed: 'red' };

export const DIVERGE_LABELS: Record<string, [string, ChipTone]> = {
  ahead: ['ahead of remote', 'blue'],
  behind: ['behind remote', 'yellow'],
  diverged: ['diverged', 'red'],
  'no-remote': ['no remote', 'muted'],
};

/**
 * A chip. NO leading space — the caller decides whether there is a gap.
 *
 * Emitting one cost a 13% pixel diff on the Checkouts tab: it silently added a
 * space to every chip the browser used to draw, which shifted the branch column,
 * changed where it wrapped, and left the page 17px shorter than control — so
 * every row below compared against the wrong one. An explicit gap at each call
 * site is also the only way to see it in a diff; an invisible character is not a
 * detail when it moves a whole page.
 */
export function chip(label: string, tone: string, extraClass?: string): string {
  const p = CHIP_PALETTE[tone] ?? GREY_CHIP;
  return `<span class="chip${extraClass ? ' ' + extraClass : ''}" style="color:${p.color};background:${p.bg};border-color:${p.border}">${label}</span>`;
}

/** The open/merged/closed badge. Leads with a space: it follows inline text. */
export function stateBadge(state?: string): string {
  if (!state) return '';
  return ` ${chip(state, STATE_TONES[state] ?? 'grey')}`;
}

export interface CloneChipInput {
  dirty?: boolean;
  changedCount?: number;
  changedFiles?: unknown[];
  divergeStatus?: DivergeStatus | null;
}

/** The clean/N-changed chip plus the ahead/behind chip, in that order. */
export function cloneChips(clone: CloneChipInput): string {
  const count = clone.changedFiles ? clone.changedFiles.length : (clone.changedCount ?? 0);
  let html = clone.dirty ? chip(`${count} changed`, 'yellow') : chip('clean', 'green');
  const label = clone.divergeStatus ? DIVERGE_LABELS[clone.divergeStatus] : undefined;
  if (label) html += chip(label[0], label[1]);
  return html;
}

/**
 * The transient "copied!" / "opened terminal window" label.
 *
 * `$_toastAt` names the ONE place a toast is showing, `$_toastText` says what it
 * reads. Rendered hidden rather than created on click, so a stream patch that
 * replaces the cell cannot destroy a toast mid-life.
 *
 * `.copy-toast` is `position:absolute; bottom:100%`, so its offset parent has to
 * be the CELL: `.branch-col` and `.status-col` are `position:relative` in the
 * stylesheet for exactly that reason.
 */
export function toastSlot(at: string): string {
  return `<span class="copy-toast" data-testid="copy-toast" style="display:none"`
    + ` data-show="$_toastAt === '${at}'" data-text="$_toastText"></span>`;
}

/** Show a toast at `at`, then clear it. */
function showToast(at: string, text: string): string {
  return `$_toastAt = '${at}'; $_toastText = '${text}'; setTimeout(() => $_toastAt = '', 1500)`;
}

/**
 * `<span class="branch-name">`, click-to-copy. The clipboard is one of exactly
 * two things on this page Datastar has no action for in v1.0.3 (the other is the
 * error banner's console.error patch), so the call is written inline.
 */
export function branchName(index: number, branch: string): string {
  return `<span class="branch-name" data-testid="branch-name" title="Click to copy"`
    + ` data-on:click="navigator.clipboard.writeText(el.textContent); ${showToast(`b${index}`, 'copied!')}"`
    + `>${escapeHtml(branch)}</span>${toastSlot(`b${index}`)}`;
}

export function branchCell(index: number, inner: string, loading = false): string {
  return `<td class="branch-col${loading ? ' status-loading' : ''}" id="branch-${index}" data-testid="branch">${inner}</td>`;
}

export function ciCell(index: number, failing?: FailingCheck[] | null, loading = false): string {
  if (loading) return `<td class="ci-col status-loading" id="ci-${index}" data-testid="ci">queued...</td>`;
  const inner = (failing ?? []).map(check => {
    const name = escapeHtml((check.name || check.context || 'ci').replace(/^ci\/circleci:\s*/i, ''));
    const url = check.detailsUrl || check.targetUrl || '';
    return url ? `<a class="ci-link" href="${escapeHtml(url)}">${name}</a>` : `<span class="ci-link">${name}</span>`;
  }).join('<br>');
  return `<td class="ci-col" id="ci-${index}" data-testid="ci">${inner}</td>`;
}

export function daysCell(index: number, days?: number): string {
  if (days === undefined) return `<td class="days-col" id="days-${index}" data-testid="days"></td>`;
  return `<td class="days-col days-${daysClass(days)}" id="days-${index}" data-testid="days">${days}d</td>`;
}

export function citations(index: number, entries?: CorrespondenceEntry[] | null): string {
  const inner = (entries ?? []).map(entry => {
    const author = escapeHtml(entry.author ?? '');
    const text = escapeHtml(entry.text ?? '');
    const body = entry.url ? `<a href="${escapeHtml(entry.url)}" target="_blank">${text}</a>` : text;
    return `<div class="corr-entry"><span class="corr-author">@${author}:</span> ${body}</div>`;
  }).join('');
  return `<div class="correspondence-citations" id="corr-${index}" data-testid="citations">${inner}</div>`;
}

/**
 * A row is in exactly one of three states. That is the whole vocabulary.
 *
 * With the service prefetching on the refresh tiers, 'loading' should be rare:
 * on most visits every row already has an answer.
 */
export type StatusPhase =
  | { kind: 'loading' }
  | { kind: 'done'; text: string; statusClass: string }
  | { kind: 'failed'; text: string };

export interface StatusCellParts {
  /**
   * The page's callback query — `sid=<snapshot>` plus, under TWIN_SERVERS, the
   * run's `test_run_id`. Already encoded; interpolate it, do not rebuild it.
   *
   * REQUIRED wherever a part of this cell links back to the server:
   *   - /api/repo-picker resolves the row through requireItems(), which reads
   *     ?sid=. Without it the checkout button 500s in 22ms with "No PR data for
   *     sid=(none)" and NOTHING is ever patched in — the dialog simply never
   *     appears, and a test waiting on it burns its whole budget looking like a
   *     timeout.
   *   - the write endpoints resolve their DATA DIRECTORY from ?test_run_id, so a
   *     URL missing it writes an A/B run's archive into the container's real
   *     data/ and the run reads back something it never wrote.
   */
  query?: string;
  /** Rendered actions (chat / IDE buttons); preserved across patches. */
  actions?: string;
  /** Correspondence rows get citations and an ARCHIVE button. */
  correspondence?: { entries?: CorrespondenceEntry[] | null; url?: string; enabled?: boolean };
  /** Non-issue, non-checkout rows get the "checkout" button. */
  showCheckout?: boolean;
  /** Accumulated claude output. Re-sent on every patch so a morph cannot lose it. */
  log?: string;
}

/**
 * The AI-Status cell, in every state it can be in. `status-text` and the literal
 * `queued...` are load-bearing beyond the UI: ab-tests/shared.ts `settleAi` waits
 * on them, so a fragment that drops either hangs the whole AB suite to timeout
 * instead of failing fast.
 */
export function statusCell(index: number, phase: StatusPhase, parts: StatusCellParts = {}): string {
  const cls = phase.kind === 'done' ? ` status-${phase.statusClass}` : phase.kind === 'failed' ? ' status-bad' : '';
  const textCls = phase.kind === 'loading' ? 'status-text loading' : 'status-text';
  const text = phase.kind === 'loading' ? 'loading...' : phase.text;
  const query = parts.query ?? '';
  const corr = parts.correspondence;
  const archiveBtn = corr
    ? `<span class="action-btn action-btn-archive${corr.enabled ? '' : ' action-btn-disabled'}" id="archive-btn-${index}" data-testid="archive-btn"${
        corr.enabled
          ? ` data-on:click="@post('/api/correspondence-archive/archive?index=${index}&${query}')"`
          : ''
      }>ARCHIVE${corr.enabled ? '<span class="archive-tooltip">YOU WILL NOT SEE UPDATES FOR THIS PR!!!</span>' : ''}</span>`
    : '';
  return `<td class="status-col${cls}" id="status-${index}" data-testid="status">
                    <span class="${textCls}" data-testid="status-text">${escapeHtml(text)}</span>
                    ${corr ? citations(index, corr.entries) : ''}
                    <br>
                    <span id="inline-actions-${index}" data-testid="inline-actions">${parts.actions ?? ''}</span>
                    ${archiveBtn}
                    ${parts.showCheckout ? `<span class="action-btn action-btn-accent" data-testid="checkout-btn" data-on:click="$_dialogOpen = true; @get('/api/repo-picker?index=${index}&${query}')">checkout</span>` : ''}
                    <span class="copy-prompt" data-testid="copy-prompt" data-on:click="navigator.clipboard.writeText(document.getElementById('ai-log-${index}').textContent); ${showToast(`p${index}`, 'copied!')}">
                        copy prompt for debugging
                        <div class="prompt-tooltip" id="prompt-tooltip-${index}">${escapeHtml(parts.log ?? '')}</div>
                    </span>
                    ${toastSlot(`p${index}`)}
                    <div class="ai-log" id="ai-log-${index}" style="display:none">${escapeHtml(parts.log ?? '')}</div>
                </td>`;
}

/** Single-quote-safe for embedding inside a data-on expression. */
const expr = (s: string): string => escapeHtml(s).replace(/'/g, '&#39;');

/**
 * A row's chat / open-in-IDE buttons.
 *
 * The toast waits for the response instead of racing it. It is shown from
 * .then(), so 'opened terminal window' is only ever claimed after the server
 * says it opened one.
 */
export function inlineActions(
  index: number,
  ides: { name: string; cmd: string }[],
  clonePath = '',
  query = '',
): string {
  const chat = `<span class="inline-action" data-testid="chat-action"`
    + ` data-on:click="@post('/api/chat?index=${index}&${query}&clonePath=${expr(encodeURIComponent(clonePath))}').then(() => { ${showToast(`i${index}`, 'opened terminal window')} })">chat</span>`;
  const ideButtons = ides.map(ide =>
    `<span class="inline-action" data-testid="ide-action"`
    + ` data-on:click="@post('/api/open-ide?cmd=${expr(encodeURIComponent(ide.cmd))}&clonePath=${expr(encodeURIComponent(clonePath))}')"`
    + `>${escapeHtml(ide.name)}</span>`,
  ).join('');
  return `${chat}${ideButtons}${toastSlot(`i${index}`)}`;
}

export function inlineActionsCell(index: number, inner: string): string {
  return `<span id="inline-actions-${index}" data-testid="inline-actions">${inner}</span>`;
}

/**
 * One tab in the tablist. Lives here, not in dashboard-html.ts, because the
 * COUNT changes: archiving a row moves "Correspondence (17)" to (16) and the
 * server patches this element to say so. Rendering it in two places is how that
 * count silently went stale.
 *
 * `aria-selected` is a ternary yielding STRINGS, not the bare boolean it reads
 * like: Datastar renders a boolean the way HTML renders `disabled` —
 * present-but-empty for true, absent for false — and `aria-selected=""` is not
 * valid ARIA. The bare form produced a silently unlabelled tablist.
 */
export function navTab(tab: string, label: string, isDefault = tab === 'prs'): string {
  // A ROLE IS A PROMISE: `role="tab"` without aria-controls (names the panel),
  // tabindex="0" (a span is not keyboard-reachable) and an explicit keydown (a
  // span has no implicit activation) is half a tablist, WORSE than the plain
  // span this replaced. None of them are styled, so none move a pixel.
  //
  // COMMAS, not semicolons. This same string is interpolated into the keydown
  // handler inside parentheses — `(evt.preventDefault(), ...)` — and a
  // parenthesised expression cannot contain a statement separator. With
  // semicolons Datastar failed to compile the whole handler
  // ("Unexpected token ';'"), so Enter did nothing and only the console said so.
  const select = `sessionStorage.setItem('scrollY.' + $_tab, scrollY), $_tab = '${tab}',`
    + ` scrollTo(0, +sessionStorage.getItem('scrollY.${tab}') || 0)`;
  return `<span class="nav-tab${isDefault ? ' active' : ''}" role="tab" id="nav-tab-${tab}"
            data-testid="nav-tab-${tab}" aria-controls="tab-${tab}" tabindex="0"
            data-class:active="$_tab === '${tab}'"
            data-attr:aria-selected="$_tab === '${tab}' ? 'true' : 'false'"
            data-on:keydown="(evt.key === 'Enter' || evt.key === ' ') && (evt.preventDefault(), ${select})"
            data-on:click="${select}">${label}</span>`;
}

/** The correspondence tab, with its live count. Patched when the count moves. */
export function correspondenceTab(visibleCount: number): string {
  return navTab('correspondence', `Correspondence (${visibleCount})`);
}

/** What a correspondence row needs that is not on the item itself. */
export interface CorrespondenceCtx {
  repoColor(repoShort: string): string;
  archived: Set<string>;
  unimportant: Set<string>;
  markedImportant: Set<string>;
  autoUnarchived: Set<string>;
}

export function correspondenceRow(
  item: { repo: string; html_url: string; number: number; title: string; author?: string; state?: string; days: number;
    /** Set by the background prefetch; present means the row renders finished. */
    aiStatus?: string; aiStatusClass?: string; aiCorrespondence?: CorrespondenceEntry[] | null },
  index: number,
  opts: { includeAuthor: boolean; includeState: boolean },
  ctx: CorrespondenceCtx,
  query = '',
): string {
  const repoShort = item.repo.split('/').pop() ?? item.repo;
  const url = item.html_url;
  const isArchived = ctx.archived.has(url);
  const isUnimportant = !isArchived && ctx.unimportant.has(url);
  const isImportant = ctx.markedImportant.has(url);
  const hidden = isArchived || isUnimportant;

  const author = opts.includeAuthor ? ` <span class="author">@${escapeHtml(item.author ?? '')}</span>` : '';
  const state = opts.includeState ? stateBadge(item.state) : '';
  // Both follow the title text inline, so both keep the gap explicitly.
  const unarchivedBadge = ctx.autoUnarchived.has(url) ? ' ' + chip('unarchived: new comments', 'yellow', 'unarchived-badge') : '';
  const importantBadge = isImportant ? ' ' + chip('marked as important', 'blue', 'important-badge') : '';
  const attrs = isArchived ? ' data-archived="1"' : isUnimportant ? ' data-unimportant="1"' : '';
  const mi = isImportant ? ' data-marked-important="1"' : '';

  // A hidden row never intersects, so it never asks for an AI status — which is
  // also what makes RESTORING one work: the server patches the row back with
  // display cleared, it scrolls into view, and it enqueues itself.
  return `            <tr id="row-${index}" data-url="${escapeHtml(url).replace(/"/g, '&quot;')}"${attrs}${mi}${hidden ? ' style="display:none"' : ''} data-testid="correspondence-row"${rowAttrs(index, query)}>
                <td class="repo-col" style="color:${ctx.repoColor(repoShort)}" data-testid="repo">${escapeHtml(repoShort)}</td>
                <td class="title-col" colspan="2" data-testid="title">
                    <a href="${escapeHtml(url)}">#${item.number} ${escapeHtml(item.title)}</a>
                    ${author}${state}${unarchivedBadge}${importantBadge}
                </td>
                ${statusCell(index, item.aiStatus
                  ? { kind: 'done', text: item.aiStatus, statusClass: item.aiStatusClass ?? 'warning' }
                  : { kind: 'loading' }, { query, correspondence: {
                      url,
                      // ARCHIVE is enabled once the row HAS an answer — control
                      // enables it on ai-done, and a prefetched row is already
                      // in that state.
                      enabled: Boolean(item.aiStatus),
                      entries: item.aiCorrespondence,
                    } })}
                <td class="ci-col" data-testid="ci"></td>
                <td class="days-col days-${daysClass(item.days)}" data-testid="days">${item.days}d</td>
            </tr>`;
}

/**
 * A foldable section heading.
 *
 * The `id` is what makes it patchable. Its count changes whenever a row is
 * archived or judged unimportant, and the old dashboard edits the number in
 * place from the browser. Here the server has to send a new heading, and
 * Datastar morphs by id — without one the heading kept its FIRST-PAINT number
 * for the life of the page ("mentioned in PRs (2)" against control's "(1)").
 */
export function sectionHeading(tab: string, key: string, label: string): string {
  return `<h2 id="section-${key}" data-testid="section-${key}"
         data-class:folded="$_fold.${tab}.${key}"
         data-on:click="$_fold.${tab}.${key} = !$_fold.${tab}.${key}">${label}</h2>`;
}

/**
 * One Correspondence section: its heading and the table under it, as a single
 * patchable element.
 *
 * Heading and rows TOGETHER because the heading's number describes the rows —
 * archiving one has to move both, and they can only stay consistent if one
 * fragment carries them. Re-rendering the section is ordinary content patching;
 * the count is part of that content rather than something patched on its own.
 */
export function correspondenceSection(key: string, label: string, rowsHtml: string): string {
  return `<div id="corr-${key}">
    ${sectionHeading('correspondence', key, label)}
    <table>
        <thead>
            <tr>
                <th class="repo-col">Repo</th>
                <th class="title-col" colspan="2">Title</th>
                <th class="status-col">AI-Status</th>
                <th class="ci-col"></th>
                <th class="days-col">Days</th>
            </tr>
        </thead>
        <tbody>
${rowsHtml}
        </tbody>
    </table>
</div>`;
}

/** The "N archived — manage" / "N unimportant — manage" line. */
export function infoLine(prefix: 'archive' | 'unimportant', count: number, endpoint: string, query = ''): string {
  return `<div id="${prefix}-info" data-testid="${prefix}-info" style="display:${count > 0 ? '' : 'none'}">
        <span id="${prefix}-count">${count}</span> ${prefix === 'archive' ? 'archived' : 'unimportant'} — <a data-testid="manage-${prefix}" data-on:click="@get('${endpoint}?${query}')">manage</a>
    </div>`;
}

/**
 * A hidden element that runs the background repo scan for one row.
 *
 * The trick is `data-init`: Datastar runs it on elements it MORPHS IN, not just
 * on first paint. So the server patches this alongside `pr-details` and the
 * scan fires itself — no queue in the browser, no fetch, no code that knows
 * a scan exists. The response is more element patches.
 *
 * The URL stays /api/repo-scan deliberately: ab-tests/shared.ts intercepts that
 * exact path (holdRepoScanOpen) to hold the picker in its scanning state.
 */
export function scanTrigger(index: number, query: string): string {
  // `sid` is REQUIRED: /api/repo-scan resolves the row through the page's
  // snapshot, and without it every trigger 500s with "No PR data for sid=(none)".
  //
  // No `data-indicator` here on purpose (see the $_scanning notes in server.ts):
  // an indicator is per-REQUEST, so it falls false in the gap between one row's
  // scan finishing and the next row's trigger arriving, and settleAi samples
  // exactly that window.
  return `<div id="scan-${index}" data-testid="scan-trigger" hidden`
    + ` data-init="@post('/api/repo-scan?index=${index}&${query}')"></div>`;
}

/**
 * The clone path badge under a row's title, added once a scan finds one.
 *
 * The leading `<br>` is load-bearing: the badge belongs on its OWN line under
 * the title. Without it the badge sits inline after the title, every row below
 * shifts up, and the narrow viewports — where a title already wraps — diverge
 * by ~2.4M pixels while desktop stays close enough to pass.
 */
export function cloneBadge(path: string, homePath: string): string {
  return `<br><span class="clone-badge" data-testid="clone-badge" title="${escapeHtml(path)}">${escapeHtml(homePath)}</span>`;
}
