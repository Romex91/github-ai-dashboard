// The dashboard's row fragments, rendered in ONE place. The first page load
// (dashboard-html.ts) and a row's own request (stream-patch.ts) put the same
// cells on screen; when each built its own, the chip palette, the state->tone
// map and the diverge labels drifted apart.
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
import { createHash } from 'node:crypto';
import { escapeHtml, daysClass } from '../lib/helpers.ts';
import { parseCloneAddr, rowKey, type ChipColors, type ChipTone, type DashItem, type DivergeStatus, type FailingCheck, type CorrespondenceEntry, type Ide, type RowClone } from '../../shared/types.ts';

/**
 * Everything a row's cells need beyond the row itself.
 *
 * `key` is rowKey(item), which every callback URL carries and the server
 * resolves back to the row. `i` is the row's slot — the number in every one of
 * its cell ids. `query` is the page query, which every URL has to carry back;
 * see pageQuery().
 */
export interface RowCtx {
  i: number;
  key: string;
  query: string;
  ides: Ide[];
}

/**
 * A row's slot, derived from its key: the same number on every page and in
 * every patch, whatever the lists did in between. Numeric because the AB suite
 * reads it back out of `title-<n>` with a digits-only regex.
 */
export function rowSlot(key: string): number {
  return parseInt(createHash('md5').update(key).digest('hex').slice(0, 8), 16);
}

export function ctxFor(item: DashItem, query: string, ides: Ide[]): RowCtx {
  const key = rowKey(item);
  return { i: rowSlot(key), key, query, ides };
}

/**
 * The query every URL this page renders has to carry back.
 *
 * `test_run_id` names the data directory an A/B run writes into: the write
 * endpoints resolve their directory from it, so a URL missing it writes an A/B
 * run's archive into the container's real data/.
 */
export function pageQuery(testRunId = ''): string {
  return testRunId ? `test_run_id=${encodeURIComponent(testRunId)}` : '';
}

/** A callback URL: `path?a=1&b=2` plus the page query. Safe inside a single-quoted data-* expression. */
export function href(path: string, params: Record<string, string | number>, query: string): string {
  const parts = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(String(v)).replace(/'/g, '%27')}`);
  if (query) parts.push(query);
  return `${path}?${parts.join('&')}`;
}

/** Remember how far the open tab is scrolled. Run on every tab switch AND on leaving the page. */
export const SAVE_SCROLL = `sessionStorage.setItem('scrollY.' + $_tab, scrollY)`;

/**
 * Ask for a row's checkout dialog.
 *
 * ONE URL for every row, with the row in a header. Datastar 1.0.3 cancels an
 * older request only when a newer one has the same method and URL — so with the
 * row in the URL, two dialogs asked for in a row could be answered in either
 * order, and the earlier row's clones overwrote the later one's.
 */
function pickerGet(key: string, query: string): string {
  return `@get('${href('/api/repo-picker', {}, query)}', {headers: {'x-row-key': '${encodeURIComponent(key).replace(/'/g, '%27')}'}})`;
}

/** A string as a JavaScript literal that is safe inside a `data-*="..."` attribute. */
export function jsString(value: string): string {
  return escapeHtml(JSON.stringify(value));
}

/**
 * The attributes every AI-bearing `<tr>` carries.
 *
 * `data-on-intersect__once` IS the lazy loader: a row asks for its own verdict
 * the first time it scrolls into view. `data-idx` is read by ab-tests/shared.ts
 * settleAi, which walks every visible row through the viewport.
 */
export function rowAttrs(ctx: RowCtx): string {
  return ` data-idx="${ctx.i}" data-on-intersect__once="@get('${href('/api/ai-row', { key: ctx.key }, ctx.query)}')"`;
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
 * reads. Rendered hidden rather than created on click, so a patch that replaces
 * the cell cannot destroy a toast mid-life.
 *
 * `.copy-toast` is `position:absolute; bottom:100%`, so its offset parent has to
 * be the CELL: `.branch-col` and `.status-col` are `position:relative` in the
 * stylesheet for exactly that reason.
 */
export function toastSlot(at: string): string {
  return `<span class="copy-toast" data-testid="copy-toast" style="display:none"`
    + ` data-show="$_toastAt === '${at}'" data-text="$_toastText"></span>`;
}

/**
 * Show a toast at `at`. One effect in dashboard-html.ts clears it 1.5s later.
 *
 * `$_toastN` changes on EVERY toast, and it is what that effect watches: a
 * second click 0.7s after the first must get its own full 1.5s, and watching
 * `$_toastAt` gave it the first click's timer (or none, on the same row).
 */
function showToast(at: string, text: string): string {
  return `$_toastAt = '${at}'; $_toastText = '${text}'; $_toastN = Date.now()`;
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
  return `<td class="branch-col${loading ? ' status-loading' : ''}" id="branch-${index}" data-testid="branch">${inner}${cloneSlot('chips', index, '')}</td>`;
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
 * The four sections that get citations and an ARCHIVE button.
 *
 * Listed explicitly because NONE of them is named "correspondence" — a
 * `startsWith('correspondence')` test matches nothing, so the button silently
 * stayed disabled forever and clicking it timed out.
 */
export const CORRESPONDENCE_SECTIONS = ['mentioned', 'commented-pr', 'mentioned-issue', 'commented-issue'];

/** A row is in exactly one of three states. That is the whole vocabulary. */
export type StatusPhase =
  | { kind: 'loading' }
  | { kind: 'done'; text: string; statusClass: string }
  | { kind: 'failed'; text: string };

/**
 * The AI-Status cell for a row, in whichever state the row is in. First paint
 * and every later patch come through here, so they cannot disagree.
 *
 * `status-text` and the literal `queued...` are load-bearing beyond the UI:
 * ab-tests/shared.ts `settleAi` waits on them, so a fragment that drops either
 * hangs the whole AB suite to timeout instead of failing fast.
 */
export function statusCell(item: DashItem, ctx: RowCtx, failed = false): string {
  const { i, key, query } = ctx;
  const ai = item.ai;
  const phase: StatusPhase = failed || (!ai && item.aiFailed) ? { kind: 'failed', text: 'failed — see dev console' }
    : ai ? { kind: 'done', text: ai.statusText, statusClass: ai.statusClass }
      : { kind: 'loading' };
  const cls = phase.kind === 'done' ? ` status-${phase.statusClass}` : phase.kind === 'failed' ? ' status-bad' : '';
  const textCls = phase.kind === 'loading' ? 'status-text loading' : 'status-text';
  const text = phase.kind === 'loading' ? 'loading...' : phase.text;
  // Control enables ARCHIVE once the row HAS an answer; a judged row is already in that state.
  const corr = CORRESPONDENCE_SECTIONS.includes(item.section) ? { enabled: !!ai && !failed } : undefined;
  const archiveBtn = corr
    ? `<span class="action-btn action-btn-archive${corr.enabled ? '' : ' action-btn-disabled'}" id="archive-btn-${i}" data-testid="archive-btn"${
        corr.enabled
          ? ` data-on:click="@post('${href('/api/correspondence-archive/archive', { key }, query)}')"`
          : ''
      }>ARCHIVE${corr.enabled ? '<span class="archive-tooltip">YOU WILL NOT SEE UPDATES FOR THIS PR!!!</span>' : ''}</span>`
    : '';
  const showCheckout = item.section === 'mine' || item.section === 'review';
  return `<td class="status-col${cls}" id="status-${i}" data-testid="status">
                    <span class="${textCls}" data-testid="status-text">${escapeHtml(text)}</span>
                    ${corr ? citations(i, ai?.correspondence) : ''}
                    <br>
                    <span id="inline-actions-${i}" data-testid="inline-actions">${rowActions(item, ctx)}</span>
                    ${archiveBtn}
                    ${showCheckout ? `<span class="action-btn action-btn-accent" data-testid="checkout-btn" data-on:click="$_dialogFor = ${jsString(key)}; $_dialogReady = false; $_dialogOpen = true; ${pickerGet(key, query)}">checkout</span>` : ''}
                    ${copyPrompt(ctx)}
                    ${toastSlot(`p${i}`)}
                </td>`;
}

/** The hover preview of a row's prompt. Empty on the page; /api/ai-log fills it on demand. */
export function promptTooltip(i: number, log: string): string {
  return `<div class="prompt-tooltip" id="prompt-tooltip-${i}">${escapeHtml(log)}</div>`;
}

/**
 * "copy prompt for debugging". The prompt is NOT shipped with the row — 107 of
 * them, twice each, was 90% of a 4MB page. Hovering fetches it into the
 * tooltip; a click fetches it again, copies it, and only then says "copied!".
 *
 * The copy takes its text from the `$_logText` signal, not from the tooltip: a
 * signal travels as JSON and arrives byte-exact, where element text loses every
 * carriage return. It also carries the AI's answer after the prompt.
 *
 * An `@get` resolves whether or not it worked, so the click checks that the
 * signal holds THIS row's log before copying: a failed fetch used to put an
 * empty string on the clipboard and say "copied!".
 */
function copyPrompt({ i, key, query }: RowCtx): string {
  const fetchLog = `@get('${href('/api/ai-log', { key }, query)}')`;
  return `<span class="copy-prompt" data-testid="copy-prompt" data-on:mouseenter="${fetchLog}" data-on:click="${fetchLog}.then(() => $_logAt === 'p${i}' && $_logText && navigator.clipboard.writeText($_logText).then(() => { ${showToast(`p${i}`, 'copied!')} }))">
                        copy prompt for debugging
                        ${promptTooltip(i, '')}
                    </span>`;
}

/** The chat / IDE buttons a row earns: a checkout row's own path, or wherever the scan found the PR checked out. */
export function rowActions(item: DashItem, ctx: RowCtx): string {
  if (item._checkoutPath) return inlineActions(ctx, item._checkoutPath);
  return cloneDecorations(ctx, item.clones ?? []).actions;
}

/**
 * Does this row have branch, CI and title cells to patch? Correspondence rows
 * do not — and a patch aimed at an id the page lacks is a console warning each,
 * 32 of them on an ordinary load.
 */
export const hasDetailCells = (item: DashItem): boolean =>
  item.section === 'mine' || item.section === 'review' || item.section === 'checkout';

/**
 * `~/foo` rather than `/Users/me/foo`; shorter and not machine-specific. A
 * clone on an ssh host (see cloneAddr) reads `host:~/foo`, the way scp spells it.
 */
export function toHomePath(addr: string): string {
  const { host, path } = parseCloneAddr(addr);
  const parts = path.split('/');
  const short = (parts[1] === 'home' || parts[1] === 'Users') ? `~/${parts.slice(3).join('/')}` : path;
  return host ? `${host}:${short}` : short;
}

/** Where the 'opened terminal window' toast of the clone at `path` shows: next to that clone's own buttons. */
export function chatToastAt(i: number, clones: RowClone[], path: string): string {
  return clones.length > 1 ? `i${i}-${clones.findIndex((c) => c.path === path)}` : `i${i}`;
}

/** A slot the scan fills: empty on the page, replaced by id — so a second answer can never stack on the first. */
function cloneSlot(kind: 'badges' | 'chips', i: number, inner: string): string {
  return `<span id="clone-${kind}-${i}">${inner}</span>`;
}

/** The empty badge slot every scannable row's title cell ships with. */
export const cloneBadgeSlot = (i: number): string => cloneSlot('badges', i, '');

/**
 * Everything a row shows about the clones its PR is checked out in, as the
 * three fragments a scan or a sync patches in.
 *
 * ONE clone keeps the layout the dashboard always had: its path under the
 * title, its chips after the branch, its buttons under the status.
 *
 * TWO OR MORE get a line each under the status — path, chips, buttons — and the
 * other two slots stay empty. Spread over three columns nothing would say which
 * chips and which buttons belong to which path, and showing only one clone
 * misreports the other.
 */
export function cloneDecorations(ctx: RowCtx, clones: RowClone[]): { badges: string; chips: string; actions: string } {
  const { i } = ctx;
  if (clones.length <= 1) {
    const [clone] = clones;
    return {
      badges: cloneSlot('badges', i, clone ? cloneBadge(clone.path, toHomePath(clone.path)) : ''),
      chips: cloneSlot('chips', i, clone ? cloneChips(clone) : ''),
      actions: clone ? inlineActions(ctx, clone.path) : '',
    };
  }
  // `position:relative` so each line's toast sits above ITS buttons — the cell
  // is the offset parent otherwise, and every line's toast would share a spot.
  const lines = clones.map((clone) =>
    `<span class="clone-row" data-testid="clone-row" style="position:relative;display:block;margin-top:3px">`
    + cloneBadge(clone.path, toHomePath(clone.path)).replace(/^<br>/, '')
    + cloneChips(clone)
    + ` ${inlineActions(ctx, clone.path, chatToastAt(i, clones, clone.path))}</span>`).join('');
  return { badges: cloneSlot('badges', i, ''), chips: cloneSlot('chips', i, ''), actions: lines };
}

/**
 * A row's chat / open-in-IDE buttons for the clone at `clonePath`.
 *
 * The click shows no toast of its own. 'opened terminal window' is sent BY the
 * server once it has opened one (see /api/chat): an `@post` resolves after a
 * failure too, so a toast chained on it claimed success for a chat that failed.
 */
export function inlineActions({ i, key, query, ides }: RowCtx, clonePath: string, toastAt = `i${i}`): string {
  const chat = `<span class="inline-action" data-testid="chat-action"`
    + ` data-on:click="@post('${href('/api/chat', { key, clonePath }, query)}')">chat</span>`;
  // A clone on an ssh host only gets the IDEs that can open a folder over ssh.
  const remote = parseCloneAddr(clonePath).host !== null;
  const ideButtons = ides.filter((ide) => !remote || ide.remote).map(ide =>
    `<span class="inline-action" data-testid="ide-action"`
    + ` data-on:click="@post('${href('/api/open-ide', { cmd: ide.cmd, clonePath }, query)}')"`
    + `>${escapeHtml(ide.name)}</span>`,
  ).join('');
  return `${chat}${ideButtons}${toastSlot(toastAt)}`;
}

export function inlineActionsCell(index: number, inner: string): string {
  return `<span id="inline-actions-${index}" data-testid="inline-actions">${inner}</span>`;
}

/**
 * A checkout row's title cell: the PR the AI pass found for it, then the path.
 * Its own function because the PR arrives after first paint, and the cell is
 * re-rendered whole rather than prepended to — a second `#pr-link` is what a
 * prepend onto an already-painted cell produced.
 */
export function checkoutTitleCell(i: number, item: DashItem): string {
  const link = item._checkoutPRDiscovered && item.title
    ? `<div id="pr-link-${i}" data-testid="pr-link">`
      + `<a href="${escapeHtml(item.html_url)}">#${item.number} ${escapeHtml(item.title)}</a>${item.state ? chip(item.state, STATE_TONES[item.state] ?? 'grey') : ''}</div>`
    : '';
  return `<td class="title-col" id="title-${i}" data-testid="title">
                    ${link}${escapeHtml(item._checkoutDisplayPath ?? '')}
                </td>`;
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
  const select = `${SAVE_SCROLL}, $_tab = '${tab}',`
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
  item: DashItem,
  ctx: RowCtx,
  opts: { includeAuthor: boolean; includeState: boolean },
  corr: CorrespondenceCtx,
): string {
  const repoShort = item.repo.split('/').pop() ?? item.repo;
  const url = item.html_url;
  const isArchived = corr.archived.has(url);
  const isUnimportant = !isArchived && corr.unimportant.has(url);
  const isImportant = corr.markedImportant.has(url);
  const hidden = isArchived || isUnimportant;

  const author = opts.includeAuthor ? ` <span class="author">@${escapeHtml(item.author ?? '')}</span>` : '';
  const state = opts.includeState ? stateBadge(item.state) : '';
  // Both follow the title text inline, so both keep the gap explicitly.
  const unarchivedBadge = corr.autoUnarchived.has(url) ? ' ' + chip('unarchived: new comments', 'yellow', 'unarchived-badge') : '';
  const importantBadge = isImportant ? ' ' + chip('marked as important', 'blue', 'important-badge') : '';
  const attrs = isArchived ? ' data-archived="1"' : isUnimportant ? ' data-unimportant="1"' : '';
  const mi = isImportant ? ' data-marked-important="1"' : '';

  // A hidden row never intersects, so it never asks for a verdict — which is
  // also what makes RESTORING one work: the server patches the row back with
  // display cleared, it scrolls into view, and it asks for itself.
  return `            <tr id="row-${ctx.i}" data-url="${escapeHtml(url).replace(/"/g, '&quot;')}"${attrs}${mi}${hidden ? ' style="display:none"' : ''} data-testid="correspondence-row"${rowAttrs(ctx)}>
                <td class="repo-col" style="color:${corr.repoColor(repoShort)}" data-testid="repo">${escapeHtml(repoShort)}</td>
                <td class="title-col" colspan="2" data-testid="title">
                    <a href="${escapeHtml(url)}">#${item.number} ${escapeHtml(item.title)}</a>
                    ${author}${state}${unarchivedBadge}${importantBadge}
                </td>
                ${statusCell(item, ctx)}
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
 * fragment carries them.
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
        <span id="${prefix}-count">${count}</span> ${prefix === 'archive' ? 'archived' : 'unimportant'} — <a data-testid="manage-${prefix}" data-on:click="@get('${href(endpoint, {}, query)}')">manage</a>
    </div>`;
}

/**
 * A hidden element that runs the background repo scan for one row.
 *
 * The trick is `data-init`: Datastar runs it on elements it MORPHS IN, not just
 * on first paint. So the server patches this alongside the branch cell and the
 * scan fires itself — no queue in the browser, no fetch, no code that knows a
 * scan exists. The response is more element patches.
 *
 * The scanning indicator is THIS PAGE's state, counted here: `$_scans` goes up
 * before the request and down when it settles, and `$_scanning` follows it.
 * The server counting instead was wrong by construction — its count spans
 * every open page, so a page's last scan answered "still scanning" whenever
 * another page had one in flight, and that page's indicator never cleared.
 * `.finally`, so a request that fails still lets the indicator go dark.
 *
 * The URL stays /api/repo-scan deliberately: ab-tests/shared.ts intercepts that
 * exact path (holdRepoScanOpen) to hold the picker in its scanning state.
 */
export function scanTrigger({ i, key, query }: RowCtx): string {
  return `<div id="scan-${i}" data-testid="scan-trigger" hidden`
    + ` data-init="$_scans = $_scans + 1; $_scanning = true; @post('${href('/api/repo-scan', { key }, query)}').finally(() => { $_scans = $_scans - 1; $_scanning = $_scans > 0 })"></div>`;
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
