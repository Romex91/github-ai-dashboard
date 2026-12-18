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
import { checkoutActions } from './checkout-actions-view.ts';
import { MODELS, parseCheckoutId, parseCloneAddr, rowKey, type ModelPick, type ChipColors, type ChipTone, type ColumnLayout, type ColumnLayouts, type ColumnWidthMap, type CiState, type DashItem, type RowKind, type DivergeStatus, type FailingCheck, type CorrespondenceEntry, type RowClone, type StackPlace, type TerminalActivities } from '../../shared/types.ts';
import { hostClass } from './host-view.ts';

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
  vscode: boolean;
  /** Drawn outside the dashboard's tables, in a dialog or the tray: the row's columns are resized there, per view (viewResize). */
  view?: RowView;
  /** Its PR's place in a stack, said after the title. Only where the stack's own group is not drawn around it: the tray. */
  stack?: StackPlace;
  /** How each kind of row lays out its columns (column-layout.ts): a cell is drawn, and patched, by its kind's. */
  layouts: ColumnLayouts;
}

/** ` (2/5 in stack #123)` after a PR's title; nothing for a PR in no stack. */
export function stackLabel(stack: StackPlace | undefined): string {
  if (!stack) return '';
  const name = stack.number === null ? 'local stack' : `stack #${stack.number}`;
  return ` <span class="stack-place" data-testid="stack-place">(${stack.position}/${stack.size} in ${escapeHtml(name)})</span>`;
}

/** Where a row is drawn without its table's headings. Each keeps its own column widths, per type of row. */
export type RowView = 'tray' | 'terminals' | 'tv';

/** The kind of row an item is drawn as: which columns it has, and whose layout it follows. */
export function rowKindOf(item: DashItem): RowKind {
  if (item.section === 'checkout') return 'Checkout';
  if (item.section === 'mine' || item.section === 'review') return 'Pr';
  if (item.section === 'assigned-issue' || item.section === 'created-issue') return 'Issue';
  return 'Correspondence';
}

/**
 * The columns a kind of row draws, in order: each group of connected
 * neighbours is one column. A pair is followed through a hidden column, so
 * hiding the middle of three connected columns keeps the other two together.
 */
export function columnGroups(layout: ColumnLayout): string[][] {
  const chains: string[][] = [];
  layout.order.forEach((column, at) => {
    const prev = layout.order[at - 1];
    if (prev && layout.joined.some(([a, b]) => a === prev && b === column)) chains.at(-1)!.push(column);
    else chains.push([column]);
  });
  return chains.map((chain) => chain.filter((column) => !layout.hidden.includes(column))).filter((chain) => chain.length > 0);
}

/** A cell as one line of a column drawn with its neighbours: the same element, ids and all, as a block. */
function asPart(cell: string): string {
  if (!cell.startsWith('<td') || !cell.endsWith('</td>')) throw new Error(`Not a cell: ${cell.slice(0, 60)}`);
  return `<div${cell.slice(3, -5).replace(/ colspan="\d+"/, '')}</div>`;
}

/**
 * A right-click on a table's headings: the menu of its kind's columns
 * (column-menu-view.ts). Not on a row: there the browser's own menu stays, for
 * a link to open in a new tab or a text to copy.
 * The kind is kept for the page's session, so the menu opens again after the
 * reload a change of layout brings (columnsMenuReopen).
 */
function columnsMenuOpen(kind: RowKind, query: string): string {
  return `evt.preventDefault(); sessionStorage.ghdColumns = '${kind}'; @get('${href('/api/columns-menu', { kind }, query)}')`;
}

/** A cell of a column not shown: there, so a patch still finds it, but not drawn. */
const hide = (cell: string): string => cell && `<td hidden${cell.slice(3)}`;

/**
 * A cell as its kind's layout draws it: as it is, hidden, or as a part of a
 * connected column. Every patch of a cell goes through here too
 * (stream-patch.ts), so a patch sends the element the page has.
 */
export function fitCell(ctx: Pick<RowCtx, 'layouts'>, kind: RowKind, column: string, cell: string): string {
  if (!cell) return '';
  const layout = ctx.layouts[kind];
  if (layout.hidden.includes(column)) return hide(cell);
  return columnGroups(layout).some((group) => group.length > 1 && group.includes(column)) ? asPart(cell) : cell;
}

/**
 * A row's cells in its kind's layout. A connected column is one `<td>` that
 * holds its cells one under the other; it carries its first column's class, so
 * that column's width, heading and narrow-page place are the group's. A cell
 * this row does not draw (a checkout's artifacts in the tray) is left out.
 */
function arrangeRow(kind: RowKind, ctx: RowCtx, cells: Record<string, string>): string {
  const layout = ctx.layouts[kind];
  const drawn = columnGroups(layout).map((group) => {
    if (group.length === 1) return cells[group[0]!] ?? '';
    const parts = group.map((column) => fitCell(ctx, kind, column, cells[column] ?? '')).join('');
    return parts && `<td class="${attr(group[0]!)} cell-group">${parts}</td>`;
  }).join('');
  return drawn + layout.hidden.map((column) => fitCell(ctx, kind, column, cells[column] ?? '')).join('');
}

/**
 * Where a pull request stands, in one word, from what the row already holds:
 * the verdict's colour, its checks, and GitHub's draft flag. Never from the
 * words of the status: those are the AI summary, drawn beside it.
 */
export type PrState = 'failed' | 'ci' | 'needs' | 'draft' | 'loading' | 'waiting' | 'ready';

const PR_STATES: Record<PrState, { label: string; title: string }> = {
  failed: { label: 'Failed', title: 'The AI could not judge this pull request: see the dev console' },
  ci: { label: 'CI failing', title: 'Checks are failing' },
  needs: { label: 'Needs you', title: 'The AI says this needs something from you' },
  draft: { label: 'Draft', title: 'Still a draft on GitHub' },
  loading: { label: 'Queued', title: 'Not judged yet' },
  waiting: { label: 'Waiting', title: 'Nothing for you now; checks are running or there are none' },
  ready: { label: 'Ready', title: 'Nothing for you now, and the checks pass' },
};

/** The order the Status column sorts in: what needs me first. */
const STATE_RANK: PrState[] = ['failed', 'ci', 'needs', 'waiting', 'ready', 'draft', 'loading'];

export function prState(pr: DashItem, failed = false): PrState {
  if (failed || (!pr.ai && pr.aiFailed)) return 'failed';
  if (pr.ai?.ci === 'failing') return 'ci';
  if (pr.ai?.statusClass === 'bad') return 'needs';
  if (pr.draft) return 'draft';
  if (!pr.ai) return 'loading';
  return pr.ai.ci === 'passing' ? 'ready' : 'waiting';
}

/**
 * A pull request's Status cell: its state as a coloured chip. Patched with the
 * status cell (stream-patch.ts), so the chip follows every new verdict; the
 * filter chips above the table read `data-state` off it.
 */
export function stateCell(pr: DashItem, ctx: Pick<RowCtx, 'i'>, failed = false): string {
  const state = prState(pr, failed);
  const { label, title } = PR_STATES[state];
  return (
    `<td class="state-col" id="state-${ctx.i}" data-testid="state" data-sort="${STATE_RANK.indexOf(state)}">`
      + `<span class="state-pill state-${state}" data-state="${state}" data-testid="state-pill" title="${attr(title)}">${label}</span>`
    + `</td>`
  );
}

/**
 * What a column says in its heading, and whether a click on it sorts the table.
 * `quiet`: said only where the column heads its own column, not under another
 * one it is connected to (a pull request's repo and branch, under its title).
 */
export type Heading = { label: string; sorts: boolean; quiet?: boolean };

/**
 * A table's heading row, in the layout of the kind of row it holds: a
 * connected column's heading names each of its columns, one under the other,
 * and sorts by the first; a column not shown has a hidden heading.
 */
export function headingRow(table: SortKey, kind: RowKind, layouts: ColumnLayouts, headings: Record<string, Heading>, query: string): string {
  const layout = layouts[kind];
  const th = (column: string, label: string, sorts: boolean) => sorts ? sortHeading(table, column, label, query) : plainHeading(table, column, label, query);
  const groups = columnGroups(layout).map((group) => th(group[0]!,
    group.map((column, at) => (at > 0 && headings[column]?.quiet ? '' : headings[column]?.label ?? '')).filter(Boolean).join('<br>'), headings[group[0]!]?.sorts ?? false));
  return `<tr data-on:contextmenu="${attr(columnsMenuOpen(kind, query))}">${groups.join('')}${layout.hidden.map((column) => `<th class="${attr(column)}" hidden></th>`).join('')}</tr>`;
}

/**
 * A row's slot, derived from its key: the same number on every page and in
 * every patch, whatever the lists did in between. Numeric because the AB suite
 * reads it back out of `title-<n>` with a digits-only regex.
 */
export function rowSlot(key: string): number {
  return parseInt(createHash('md5').update(key).digest('hex').slice(0, 8), 16);
}

export function ctxFor(item: DashItem, query: string, vscode: boolean, layouts: ColumnLayouts, view?: RowView): RowCtx {
  const key = rowKey(item);
  return { i: rowSlot(key), key, query, vscode, layouts, ...(view && { view }) };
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
export function href(path: string, params: Record<string, string | number | undefined>, query: string): string {
  const parts = Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(String(v)).replace(/'/g, '%27')}`);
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

/** A value on its way into a double-quoted attribute: the one character that would end it is spelled out. */
export const attr = (value: string | number): string => String(value).replaceAll('"', '&#34;');

/**
 * Attributes from an object, each as ` name="value"`. `true` is the bare name;
 * `false`, null and undefined leave the attribute out — which is what makes
 * this the way to write an attribute that is only sometimes there.
 */
export function attrs(of: Record<string, string | number | boolean | null | undefined>): string {
  return Object.entries(of)
    .map(([name, value]) => (value === null || value === undefined || value === false ? '' : value === true ? ` ${name}` : ` ${name}="${attr(value)}"`))
    .join('');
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
export function rowAttrs(ctx: RowCtx, kind: RowKind): Record<string, string | number> {
  // The TV page asks for nothing and is dragged by nobody: it shows what the server already has.
  if (ctx.view === 'tv') return { 'data-idx': ctx.i };
  return {
    'data-idx': ctx.i, 'data-on-intersect__once': `@get('${href('/api/ai-row', { key: ctx.key }, ctx.query)}')`,
    ...(ctx.view && viewResize(`${ctx.view}${kind}`, ctx.query)),
  };
}

/**
 * A row drawn without headings (a dialog, the tray) resizes by its cells' own
 * right edges: a divider line on each, and a drag on it trades width with the
 * next cell — in every row of the same kind in that view at once. The widths
 * are saved under `table` (a view and a kind of row: `trayPr`), with the
 * dashboard's own (column-widths.ts), and laid out by columnWidthStyle().
 *
 * On the row, not on each cell: a cell's divider is its `::after`, whose
 * pointer events land on the cell itself. A press anywhere else in the row is
 * left alone.
 */
function viewResize(table: string, query: string): Record<string, string> {
  const rows = `document.querySelectorAll('tr[data-cw=${table}]')`;
  // The next cell that is drawn: a row holds hidden helpers too (a scan trigger), which have no width to trade.
  const down = `const c = evt.target; let n = c.nextElementSibling; while (n && !n.offsetWidth) n = n.nextElementSibling;`
    + ` if (c.parentElement === el && n && evt.clientX > c.getBoundingClientRect().right - 7) {`
    + ` evt.preventDefault(); evt.stopPropagation(); el.setPointerCapture(evt.pointerId); const k = [...el.children];`
    + ` el.dataset.x = evt.clientX; el.dataset.c = k.indexOf(c); el.dataset.n = k.indexOf(n); el.dataset.a = c.offsetWidth; el.dataset.b = n.offsetWidth }`;
  const move = `if (el.hasPointerCapture(evt.pointerId)) { const t = el.offsetWidth / 100, i = +el.dataset.c, m = +el.dataset.n, a = +el.dataset.a, b = +el.dataset.b,`
    + ` d = Math.max(24 - a, Math.min(b - 24, evt.clientX - el.dataset.x)),`
    + ` w = [...el.children].map((c, j) => (j === i ? a + d : j === m ? b - d : c.offsetWidth) / t);`
    + ` ${rows}.forEach((r) => [...r.children].forEach((c, j) => { c.style.flex = '0 0 ' + w[j] + '%' })) }`
    // Not dragging: the col-resize cursor over the 7px a press would take. The ::after divider has its own, but
    // a cell that scrolls (the terminals dialog's row) draws its divider on a border, which takes no cursor.
    + ` else { const c = evt.target; el.style.cursor = c.parentElement === el && c.nextElementSibling && evt.clientX > c.getBoundingClientRect().right - 7 ? 'col-resize' : '' }`;
  const up = `if (el.hasPointerCapture(evt.pointerId)) { const t = el.offsetWidth / 100, w = {};`
    + ` [...el.children].forEach((c) => { const k = [...c.classList].find((n) => n.endsWith('-col')); if (k) w[k] = Math.round(c.offsetWidth / t * 10) / 10 });`
    + ` @post('${href('/api/column-widths', { table }, query)}', {payload: {widths: w}}) }`;
  return { 'data-cw': table, 'data-on:pointerdown': down, 'data-on:pointermove': move, 'data-on:pointerup': up };
}

const GREY_CHIP: ChipColors = { color: '#8b949e', bg: '#1c2128', border: '#30363d' };

const CHIP_PALETTE: Record<string, ChipColors> = {
  green:  { color: '#3fb950', bg: '#1a3a1a', border: '#238636' },
  yellow: { color: '#d29922', bg: '#3d1f00', border: '#9e6a03' },
  blue:   { color: '#58a6ff', bg: '#0c2d6b', border: '#1f6feb' },
  red:    { color: '#f85149', bg: '#3d0a0a', border: '#da3633' },
  purple: { color: '#a371f7', bg: '#271c4d', border: '#8957e5' },
  muted:  { color: '#484f58', bg: '#161b22', border: '#30363d' },
  grey:   GREY_CHIP,
};

const STATE_TONES: Record<string, ChipTone> = { open: 'green', merged: 'purple', closed: 'red' };

const DIVERGE_LABELS: Record<string, [string, ChipTone]> = {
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
  return `<span class="chip${attr(extraClass ? ' ' + extraClass : '')}" style="color:${attr(p.color)};background:${attr(p.bg)};border-color:${attr(p.border)}">${label}</span>`;
}

/** The open/merged/closed badge. Leads with a space: it follows inline text. */
function stateBadge(state?: string): string {
  if (!state) return '';
  return ` ${chip(state, STATE_TONES[state] ?? 'grey')}`;
}

interface CloneChipInput {
  dirty?: boolean;
  changedCount?: number;
  changedFiles?: unknown[];
  divergeStatus?: DivergeStatus | null;
}

/** The clean/N-changed chip plus the ahead/behind chip, in that order. `dirtyLabel` words the first when the terse row form will not do. */
export function cloneChips(clone: CloneChipInput, dirtyLabel = (count: number) => `${count} changed`): string {
  const count = clone.changedFiles ? clone.changedFiles.length : (clone.changedCount ?? 0);
  const diverge = clone.divergeStatus ? DIVERGE_LABELS[clone.divergeStatus] : undefined;
  return (clone.dirty ? chip(dirtyLabel(count), 'yellow') : chip('clean', 'green')) + (diverge ? chip(...diverge) : '');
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
  return `<span class="copy-toast" data-testid="copy-toast" style="display:none" data-show="$_toastAt === '${attr(at)}'" data-text="$_toastText"></span>`;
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
  return (
    `<span class="branch-name" data-testid="branch-name" title="Click to copy"`
        + ` data-on:click="navigator.clipboard.writeText(el.textContent); ${attr(showToast(`b${index}`, 'copied!'))}">${escapeHtml(branch)}</span>`
      + toastSlot(`b${index}`)
  );
}

/** `chips`: the clone chips slot, from cloneDecorations; empty for a row with no clone of its PR. */
export function branchCell(index: number, inner: string, loading = false, chips = cloneSlot('chips', index, '')): string {
  return `<td class="branch-col${attr(loading ? ' status-loading' : '')}" id="branch-${index}" data-testid="branch">${inner}${chips}</td>`;
}

/** The checks as a whole, as one mark: what a pull request's CI cell starts with. */
const CI_MARKS: Record<CiState, [string, string]> = {
  failing: ['✕', 'Checks failing'], pending: ['●', 'Checks running'], passing: ['✓', 'Checks passing'], none: ['–', 'No checks'],
};

/** `ci`: the checks as a whole, drawn as a mark before the failing ones; left out on a checkout's row, which never had it. */
export function ciCell(index: number, failing?: FailingCheck[] | null, loading = false, ci?: CiState): string {
  if (loading) return `<td class="ci-col status-loading" id="ci-${index}" data-testid="ci">queued...</td>`;
  const mark = ci ? `<span class="ci-mark ci-${attr(ci)}" data-testid="ci-mark" title="${attr(CI_MARKS[ci][1])}">${CI_MARKS[ci][0]}</span>` : '';
  const links = (failing ?? []).map(check => {
    const name = escapeHtml((check.name || check.context || 'ci').replace(/^ci\/circleci:\s*/i, ''));
    const url = check.detailsUrl || check.targetUrl || '';
    return url ? `<a class="ci-link" href="${escapeHtml(url)}">${name}</a>` : `<span class="ci-link">${name}</span>`;
  }).join(`<br/>`);
  const inner = mark && links ? `${mark}<br/>${links}` : mark + links;
  return `<td class="ci-col" id="ci-${index}" data-testid="ci">${inner}</td>`;
}

/**
 * When anything last happened to a row, in ms: on GitHub, or in its checkout
 * when that was worked on later. A checkout without a pull request has only
 * the second, and a row with neither has nothing.
 */
export function shownAt(item: DashItem): number | undefined {
  const onGithub = item.section !== 'checkout' || item._checkoutPRDiscovered ? Date.parse(item.updated_at) : undefined;
  if (onGithub === undefined) return item._lastEditAt;
  return item._lastEditAt === undefined ? onGithub : Math.max(onGithub, item._lastEditAt);
}

/** What a row's Days column shows: whole days since `shownAt`. */
export function shownDays(item: DashItem): number | undefined {
  const at = shownAt(item);
  return at === undefined ? undefined : Math.floor((Date.now() - at) / 86_400_000);
}

/**
 * The Days cell of every table. `data-sort` is what sortEffect compares in place
 * of the text: the time itself, so two rows of the same day still come freshest
 * first. Counted DOWN from 10^13 ms (the year 2286), so that sorting up — fewest
 * days first — is newest first, and a row with no time at all goes last.
 */
export function daysCell(index: number | null, item: DashItem): string {
  const days = shownDays(item);
  const sort = String(1e13 - (shownAt(item) ?? 0));
  const id = index === null ? '' : ` id="days-${index}"`;
  if (days === undefined) return `<td class="days-col"${id} data-sort="${sort}" data-testid="days"></td>`;
  return `<td class="days-col days-${attr(daysClass(days))}"${id} data-sort="${sort}" data-testid="days">${days}d</td>`;
}

export function citations(index: number, entries?: CorrespondenceEntry[] | null): string {
  return (
    `<div class="correspondence-citations" id="corr-${index}" data-testid="citations">`
      + (entries ?? []).map(entry => {
        const text = escapeHtml(entry.text ?? '');
        return (
          `<div class="corr-entry">`
            + `<span class="corr-author">@${escapeHtml(entry.author ?? '')}:</span> ${entry.url ? `<a href="${escapeHtml(entry.url)}" target="_blank">${text}</a>` : text}`
          + `</div>`
        );
      }).join('')
    + `</div>`
  );
}

/**
 * The four sections that get citations and an ARCHIVE button.
 *
 * Listed explicitly because NONE of them is named "correspondence" — a
 * `startsWith('correspondence')` test matches nothing, so the button silently
 * stayed disabled forever and clicking it timed out.
 */
export const CORRESPONDENCE_SECTIONS = ['mentioned', 'commented-pr', 'mentioned-issue', 'commented-issue'];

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
  // A row is in exactly one of three states: failed, judged, or still loading.
  const isFailed = failed || (!ai && !!item.aiFailed);
  const cls = isFailed ? ' status-bad' : ai ? ` status-${ai.statusClass}` : '';
  // A checkout without a PR has no status until the in-depth judge writes one.
  const text = isFailed ? 'failed — see dev console' : ai?.statusText || 'loading...';
  const textCls = isFailed || ai?.statusText ? 'status-text' : 'status-text loading';
  // A newer status is on its way: the words so far stay, and a spinner after them says so.
  const judging = !isFailed && ai?.statusText && ai.judging ? ' <span class="status-judging" data-testid="status-judging"></span>' : '';
  const isCorrespondence = CORRESPONDENCE_SECTIONS.includes(item.section);
  // Control enables ARCHIVE once the row HAS an answer; a judged row is already in that state.
  const canArchive = !!ai && !failed;
  const archiveBtn = !isCorrespondence ? ''
    : canArchive
      ? `<span class="action-btn action-btn-archive" id="archive-btn-${i}" data-testid="archive-btn"`
          + ` data-on:click="@post('${href('/api/correspondence-archive/archive', { key }, query)}')">ARCHIVE<span class="archive-tooltip">YOU WILL NOT SEE UPDATES FOR THIS PR!!!</span></span>`
      : `<span class="action-btn action-btn-archive action-btn-disabled" id="archive-btn-${i}" data-testid="archive-btn">ARCHIVE</span>`;
  // Any open pull request, wherever its row is drawn: a dashboard tab, a notification, a TODO.
  const showCheckout = !item.isIssue && item.section !== 'checkout' && item.state !== 'merged' && item.state !== 'closed';
  // The gaps are spelled out: these are inline, and a space between two of them is a few pixels the page has always had.
  return (
    `<td class="status-col${attr(cls)}" id="status-${i}" data-testid="status">`
      // What the plugins say of a checkout (plugins.ts), each with its tooltip.
      + (item._pluginChips ?? []).map((plugin) => `<span data-testid="plugin-chip" title="${attr(plugin.title)}">${chip(escapeHtml(plugin.text), 'blue')}</span> `).join('')
      + `<span class="${attr(textCls)}" data-testid="status-text"${attrs({ 'data-ghd-error': isFailed, title: isFailed ? 'Click to copy' : undefined })}>${escapeHtml(text)}</span>${judging}${promptGear({ key }, query)}`
      + (isCorrespondence ? citations(i, ai?.correspondence) : '')
      + `<br class="row-actions-break"/>`
      // The row's buttons, together: the Pull Requests tab shows them only while the row is pointed at.
      + `<span class="row-actions" data-testid="row-actions">`
        + `<span id="inline-actions-${i}" data-testid="inline-actions">${rowActions(item, ctx)}</span> `
        + `${archiveBtn} `
        + (item.section === 'checkout' ? checkoutActions(key, query) : '')
        + (showCheckout ? `<span class="action-btn action-btn-accent" data-testid="checkout-btn" data-on:click="$_dialogFor = ${attr(jsString(key))}; $_dialogReady = false; $_dialogOpen = true; ${attr(pickerGet(key, query))}">checkout</span>` : '')
      + `</span>`
      + toastSlot(`p${i}`)
    + `</td>`
  );
}

/** What a gear sat next to: a row (`key`, or the tray's `url`), a terminal (`session` in `clonePath`), a notification (`event`, its key), or a span on a plugin's tab (`plugin`, `span`). */
export type PromptAt = { key?: string; url?: string; clonePath?: string; session?: string; event?: string; plugin?: string; span?: string };

/**
 * The gear next to an agent's output: opens the prompt that agent was given
 * (prompt-view.ts), around the data it was given. `of` names the prompt
 * and what the gear sits next to; a row alone is enough — which prompt wrote
 * its status is the service's to say.
 */
export function promptGear(of: { id?: string } & PromptAt, query: string): string {
  // Next to an output — a row, a TODO, a terminal — a `bad` too: the user says what is wrong, opus words it as a rule (bad-output-view.ts).
  const bad = of.key || of.url || of.session || of.event || of.plugin
    ? `<span class="prompt-bad" data-testid="prompt-bad" role="button" title="This AI output is bad: say what is wrong with it, and add a rule against it to the prompt"`
      + ` data-on:click="@get('${href('/api/bad-output', of, query)}')">bad</span>`
    : '';
  // One unbreakable piece, glued to the end of the text before it: the word
  // joiner (U+2060) forbids a line break between that text and the gear.
  return `<span class="prompt-tools">\u2060<span class="prompt-gear" data-testid="prompt-gear" role="button" title="customize AI prompt" data-on:click="@get('${href('/api/prompt-editor', of, query)}')">⚙</span>${bad}</span>`;
}

/** The tmux / artifacts / VS Code buttons a row earns: a checkout row's own path, or wherever the scan found the PR checked out. */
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

/** `30 Nov 2026, 13:10`, in the server's time zone. */
export const dayAndTime = (ms: number): string =>
  new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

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

/** A slot the scan fills: empty on the page, replaced by id — so a second answer can never stack on the first. */
function cloneSlot(kind: 'badges' | 'chips', i: number, inner: string): string {
  return `<span id="clone-${attr(kind)}-${i}">${inner}</span>`;
}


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
      badges: cloneSlot('badges', i, clone ? `<br/>${cloneBadge(clone.path, clone.shown)}` : ''),
      chips: cloneSlot('chips', i, clone ? cloneChips(clone) : ''),
      actions: clone ? inlineActions(ctx, clone.path) : '',
    };
  }
  // `position:relative` so each line's toast sits above ITS buttons — the cell
  // is the offset parent otherwise, and every line's toast would share a spot.
  const lines = clones.map((clone) => (
    `<span class="clone-row" data-testid="clone-row" style="position:relative;display:block;margin-top:3px">`
      + cloneBadge(clone.path, clone.shown)
      + cloneChips(clone)
      + ` ${inlineActions(ctx, clone.path)}`
    + `</span>`
  )).join('');
  return { badges: cloneSlot('badges', i, ''), chips: cloneSlot('chips', i, ''), actions: lines };
}

/** A clone as the two activity signals name it: a word, so a list of them can be searched for it. */
const activityWord = (clonePath: string): string => `t${rowSlot(clonePath)}`;

/**
 * The page's two activity signals: every checkout whose terminals are being
 * worked in, and every one whose terminals stand still, each as one string of
 * words with a space on both sides of each. A string and not an object: a
 * checkout that gets its first terminal after the page was rendered would be
 * a key the page never declared, and reading one of those is an error.
 */
export function terminalActivitySignals({ active, frozen }: TerminalActivities): { _termActive: string; _termFrozen: string } {
  const words = (addrs: string[]): string => ` ${addrs.map(activityWord).join(' ')} `;
  return { _termActive: words(active), _termFrozen: words(frozen) };
}

/**
 * What the terminals of the clone are doing, INSIDE its tmux button: a slowly
 * turning circle while they change, a snowflake once they have stood still for
 * a minute, nothing when the clone has no terminal. Both are on the page and
 * the signals pick one, so the icon follows the terminals without the row
 * being drawn again.
 */
function terminalActivityIcon(clonePath: string): string {
  const word = activityWord(clonePath);
  return (
    `<span class="term-activity" data-testid="term-active" title="the terminals are changing" style="display:none" data-show="$_termActive.includes(' ${attr(word)} ')"><span class="term-active"></span></span>`
      + `<span class="term-activity term-frozen" data-testid="term-frozen" title="no recent activity" style="display:none" data-show="$_termFrozen.includes(' ${attr(word)} ')">❄</span>`
  );
}

/**
 * How an open page stays current: ONE stream, held open for as long as the
 * page is shown, that the server writes to when something changes — the
 * activity icons, a status that was rewritten, an artifact an agent attached.
 * `since` is the moment the page's rows were read: the stream starts there.
 * `build` names the server that drew the page: a restarted one answers the
 * stream with "fetch yourself anew", so no page is left on old markup.
 *
 * Not in an A/B container (`live` is false): a capture waits for the page to
 * go quiet, and a stream never does.
 */
export function liveStream(query: string, live: boolean, build: string): string {
  return live ? `<div hidden data-testid="live-stream" data-init="@get('${href('/api/live', { build }, query)}&since=' + $_statusAt, {retryMaxCount: Infinity})"></div>` : '';
}

/**
 * A row's tmux / artifacts / open-in-VS Code buttons for the clone at `clonePath`.
 *
 * The tmux button is a link to the clone's terminals page (terminals-page-html.ts).
 * In the tray the tray app opens that page in the browser (tray/main.mjs).
 * Also the checkout dialog's, for a clone it cannot switch (repo-picker-view.ts).
 */
export function inlineActions({ query, vscode }: Pick<RowCtx, 'query' | 'vscode'>, clonePath: string): string {
  return (
    `<a class="inline-action" data-testid="tmux-action" href="${href('/terminals', { clonePath }, query)}">tmux terminals${terminalActivityIcon(clonePath)}</a>`
      + vscodeAction(vscode, clonePath, query)
  );
}

/** The open-in-VS Code button for the clone at `clonePath`, when VS Code is installed: on its row and in its terminals page. */
export function vscodeAction(vscode: boolean, clonePath: string, query: string): string {
  return vscode
    ? `<span class="inline-action" data-testid="vscode-action" data-on:click="@post('${href('/api/open-vscode', { clonePath }, query)}')">VS Code</span>`
    : '';
}

/**
 * THE way a dialog is closed: a plain cross. `corner` pins it to the top right
 * of a dialog that has no header row to sit in.
 */
/**
 * Esc closes the dialog on top: it clicks the last × the page shows (a dialog
 * is drawn after what it covers). Never from a terminal, where Esc interrupts
 * the agent, nor from a text box, where it would throw away what was typed.
 * Every page with dialogs has it, first in its <body>.
 */
export const ESC_CLOSES = `<div hidden data-testid="esc-closes" data-on:keydown__window="${attr(`evt.key === 'Escape' && !evt.target.closest('tmux-term, input, textarea, [contenteditable]') && [...document.querySelectorAll('.dlg-x')].filter((x) => x.getClientRects().length).pop()?.click()`)}"></div>`;

export function closeCross(testid: string, onClick: string, { corner = false, extra = {} }: { corner?: boolean; extra?: Record<string, string> } = {}): string {
  return `<span class="${attr(corner ? 'dlg-x dlg-x-corner' : 'dlg-x')}" data-testid="${attr(testid)}" title="Close" data-on:click="${attr(onClick)}"${attrs(extra)}>×</span>`;
}

export function inlineActionsCell(index: number, inner: string): string {
  return `<span id="inline-actions-${index}" data-testid="inline-actions">${inner}</span>`;
}

/**
 * A checkout's `hide`, asked twice: the click asks "hide this checkout?" in
 * its place, and only "yes, hide" posts. `$_hideAsk` names the one checkout
 * asking; another row's `hide` moves the question there.
 */
function hideAction(clonePath: string, query: string): string {
  // Encoded: an `ssh://…` path spelled out in the expression put a `//` in it, and the click set nothing.
  const me = attr(jsString(encodeURIComponent(clonePath)));
  return (
    ` <span class="inline-action checkout-hide" data-testid="checkout-hide" title="Hide this checkout from the list. Settings in the tray › Show hidden checkouts brings it back."`
      + ` data-show="$_hideAsk !== ${me}" data-on:click="$_hideAsk = ${me}">hide</span>`
    + `<span class="checkout-hide-ask" data-testid="checkout-hide-ask" style="display:none" data-show="$_hideAsk === ${me}"> hide this checkout? `
      + `<span class="inline-action" data-testid="checkout-hide-yes" data-on:click="$_hideAsk = ''; @post('${href('/api/checkout-hide', { clonePath }, query)}')">yes, hide</span> `
      + `<span class="inline-action" data-testid="checkout-hide-no" data-on:click="$_hideAsk = ''">no</span>`
    + `</span>`
  );
}

/**
 * A checkout row's PR cell: the PR the AI pass found for it, empty until then.
 * Its own function because the PR arrives after first paint, and the cell is
 * re-rendered whole rather than prepended to — a second `#pr-link` is what a
 * prepend onto an already-painted cell produced.
 */
export function checkoutTitleCell(ctx: RowCtx, item: DashItem): string {
  const i = ctx.i;
  return (
    `<td class="title-col" id="title-${i}" data-testid="title">`
      + (item._checkoutPRDiscovered && item.title ? (`<div id="pr-link-${i}" data-testid="pr-link">`
          + `<a href="${escapeHtml(item.html_url)}">#${item.number} ${escapeHtml(item.title)}</a>${stackLabel(ctx.stack)}${item.state ? chip(item.state, STATE_TONES[item.state] ?? 'grey') : ''}`
        + `</div>`) : '')
    + `</td>`
  );
}

/** A checkout row's path cell: where the clone is, its machine in a colour of its own, and on the Checkouts tab its `hide`. */
function checkoutPathCell(ctx: RowCtx, item: DashItem): string {
  const { name, path } = parseCheckoutId(item._checkoutDisplayPath ?? '');
  return (
    `<td class="path-col" data-testid="path">`
      + `<span class="path-host ${hostClass(name)}" data-testid="path-host">${escapeHtml(name)}</span>:${escapeHtml(path)}`
      // On the Checkouts tab only (no view): the list it takes the row off. Settings › Show hidden checkouts brings it back.
      + (ctx.view ? '' : hideAction(item._checkoutPath ?? '', ctx.query))
    + `</td>`
  );
}

/**
 * A checkout's row: repo, the PR found for it and its path, branch with the
 * clean/dirty and ahead/behind chips, the status with the row's buttons, the
 * failing checks, the days — and, on the Checkouts tab, what is attached to it
 * (`artifactsCell`, drawn by artifact-view.ts). ONE function for the Checkouts tab and the tray's
 * TODO list — the same cells under the same ids, so the same patches reach both.
 */
export function checkoutRow(item: DashItem, ctx: RowCtx, repoColor: string, artifactsCell = '', questionsCell = ''): string {
  const i = ctx.i;
  // A judged row shows the branch as the AI pass compared it with GitHub; one not yet judged, the local view.
  const chips = cloneChips({
    dirty: item._checkoutDirty,
    changedCount: item._checkoutChangedFiles,
    divergeStatus: item.ai?.divergeStatus ?? item._checkoutDivergeStatus,
  });
  return (
    `<tr data-path="${escapeHtml(item._checkoutPath ?? '')}" data-testid="checkout-row"${attrs(rowAttrs(ctx, 'Checkout'))}>`
      + arrangeRow('Checkout', ctx, {
        'repo-col': `<td class="repo-col" style="color:${attr(repoColor)}" data-testid="repo">${escapeHtml(item.repo.split('/').pop() ?? item.repo)}</td>`,
        'title-col': checkoutTitleCell(ctx, item),
        'path-col': checkoutPathCell(ctx, item),
        'branch-col': `<td class="branch-col" id="branch-${i}" data-testid="branch">${branchName(i, item._checkoutBranch ?? '(detached)')}${chips}</td>`,
        'status-col': statusCell(item, ctx),
        'artifacts-col': artifactsCell,
        'questions-col': questionsCell,
        'ci-col': ciCell(i, item.ai?.failing ?? []),
        'days-col': daysCell(i, item),
      })
    + `</tr>`
  );
}

/**
 * What a row looks like wherever it is drawn: the colours of a status, a chip
 * and a button, and the stacked layout a narrow page gets. Column widths are
 * the page's own.
 */
export const ROW_CSS = `
        /* What every dialog a row's button opens is laid over, on any page that draws rows. */
        .dlg-overlay { position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);z-index:299; }
        .author { color: #8b949e; font-size: 11px; }
        .correspondence-citations { margin-top: 4px; font-size: 11px; }
        .correspondence-citations .corr-entry { margin-bottom: 4px; line-height: 1.5; }
        .correspondence-citations .corr-author { color: #d29922; font-weight: 500; }
        .correspondence-citations a { color: #8b949e; text-decoration: underline; }
        .correspondence-citations a:hover { color: #c9d1d9; }
        .archive-tooltip { display: none; position: absolute; left: 0; bottom: 100%; background: #161b22; border: 1px solid #f85149; border-radius: 4px; padding: 4px 8px; color: #f85149; font-weight: 700; font-size: 11px; white-space: nowrap; z-index: 10; margin-bottom: 4px; pointer-events: none; }
        .action-btn-archive:hover .archive-tooltip { display: block; }
        /* The machine in a checkout's path, in its own colour (host-view.ts); this one only for a machine the page has none for. */
        .path-host { color: #d2a8ff; }
        /* A pull request's state (stateCell): a pill with a dot, in its colour. */
        .state-pill { display: inline-flex; align-items: center; gap: 6px; font: 600 11.5px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; padding: 2px 9px; border-radius: 999px; white-space: nowrap; cursor: default; }
        .state-pill::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
        .state-needs, .state-ci, .state-failed { color: #ff7b72; background: rgba(248,81,73,.12); }
        .state-waiting { color: #e3b341; background: rgba(210,153,34,.14); }
        .state-ready { color: #56d364; background: rgba(46,160,67,.14); }
        .state-draft, .state-loading { color: #8b949e; background: rgba(139,148,158,.12); }
        .state-loading { animation: pulse 1.5s ease-in-out infinite; }
        /* A pull request's title over its repo, number and branch (the default Pr layout connects the three). */
        .repo-dot { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 6px; vertical-align: 0; }
        /* Never broken inside a word: in its own column a long name is cut with an ellipsis instead. */
        .repo-name { white-space: nowrap; }
        td.repo-col:has(.repo-name) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; overflow-wrap: normal; }
        .pr-num { color: #6e7681; }
        td.cell-group > div { width: auto; }
        td.cell-group > div.title-col + div.repo-col { margin-top: 3px; }
        td.cell-group > div.repo-col, td.cell-group > div.repo-col + div.branch-col { display: inline; }
        td.cell-group > div.repo-col + div.branch-col::before { content: ' '; }
        td.cell-group > div.repo-col + div.branch-col:has(.branch-name)::before { content: ' · '; color: #6e7681; }
        .ci-mark { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; font-size: 11px; font-weight: 700; cursor: default; }
        .ci-failing { color: #ff7b72; background: rgba(248,81,73,.14); }
        .ci-passing { color: #56d364; background: rgba(46,160,67,.14); }
        .ci-pending { color: #e3b341; background: rgba(210,153,34,.14); font-size: 9px; }
        .ci-none { color: #6e7681; }
        .status-good { color: #3fb950; }
        .status-bad { color: #f85149; }
        .days-good { color: #3fb950; }
        .days-warning { color: #d29922; }
        .days-bad { color: #f85149; }
        .ci-link { color: #f85149; font-size: 11px; }
        .branch-name { cursor: pointer; color: #8b949e; }
        .branch-name:hover { color: #58a6ff; }
        .copy-toast { position: absolute; bottom: 100%; left: 0; background: #1a3a1a; border: 1px solid #3fb950; border-radius: 4px; padding: 2px 8px; color: #3fb950; font-size: 11px; white-space: nowrap; z-index: 10; margin-bottom: 4px; pointer-events: none; }
        /* A chip says something and does nothing: a pill with no border and no pointer, so it never reads as one of the square, bordered buttons. */
        .chip { font-size: 10px; font-weight: 600; border: 0 !important; border-radius: 999px; padding: 1px 8px; margin-left: 6px; display: inline-block; cursor: default; }
        tbody.stack { border-left: 2px solid #8957e5; }
        tr.stack-title td { padding: 6px 8px 2px; background: #161b22; border-top: 1px solid #30363d; }
        .stack-name { color: #d2a8ff; font-weight: 600; }
        .stack-base { color: #8b949e; }
        .stack-conflict { color: #f0883e; border-color: #9e6a03; background: #2d2005; }
        .status-text { white-space: pre-wrap; }
        .status-text.loading { color: #d29922; }
        .action-btn { cursor: pointer; color: #8b949e; font-size: 10px; margin-right: 6px; background: #21262d; border: 1px solid #30363d; border-radius: 3px; padding: 2px 8px; font-family: inherit; display: inline-block; }
        .action-btn:hover { color: #c9d1d9; border-color: #8b949e; }
        .action-btn-accent { color: #58a6ff; border-color: #58a6ff; }
        .action-btn-accent:hover { color: #79c0ff; border-color: #79c0ff; background: #1a2233; }
        /* Sticky: a dialog that scrolls keeps its × in sight. */
        .dlg-x { cursor:pointer;color:#8b949e;font-size:18px;line-height:1;padding:0 2px;user-select:none;position:sticky;top:0;z-index:2; }
        .dlg-x:hover { color:#e6edf3; }
        .dlg-x-corner { float:right;margin:0 0 4px 8px; }
        .inline-action { cursor: pointer; text-decoration: none; color: #3fb950; font-size: 10px; margin-right: 6px; background: #1a2b1a; border: 1px solid #3fb950; border-radius: 3px; padding: 2px 8px; font-family: inherit; display: inline-block; }
        th.sortable { cursor: pointer; user-select: none; }
        th { position: relative; }
        .col-grip { position: absolute; top: 0; right: -3px; width: 7px; height: 100%; cursor: col-resize; z-index: 1; touch-action: none; }
        .col-grip:hover, .col-grip:active { background: #58a6ff55; }
        /* The divider itself: a line down the middle of the grip, so a column's edge can be found without hunting for it. */
        .col-grip::after { content: ''; position: absolute; top: 20%; bottom: 20%; left: 3px; width: 1px; background: #484f58; }
        .col-grip:hover::after, .col-grip:active::after { background: #58a6ff; }
        th:last-child .col-grip { display: none; }
        /* Rows without headings (a dialog, the tray: viewResize). Each row lays out by itself, so rows of
           different kinds do not share columns; until a width is dragged, the columns share the row by weight.
           On a narrow window the rows stack (below), and there is nothing to resize. */
        @media (min-width: 901px) {
            table.cw-view, table.cw-view > tbody { display: block; width: 100%; }
            table.cw-view tr { display: flex; }
            table.cw-view td { flex: 1 1 0; min-width: 0; box-sizing: border-box; }
            /* A pull request's state chip takes its own width, never a share of the row. */
            .cw-view .state-col { flex: 0 0 auto; }
            .cw-view .repo-col { flex-grow: 6; } .cw-view .title-col { flex-grow: 22; } .cw-view .path-col { flex-grow: 14; } .cw-view .branch-col { flex-grow: 16; }
            .cw-view .status-col { flex-grow: 34; } .cw-view .artifacts-col { flex-grow: 16; } .cw-view .questions-col { flex-grow: 16; } .cw-view .ci-col { flex-grow: 10; } .cw-view .days-col { flex-grow: 4; }
            tr[data-cw] > td { position: relative; }
            tr[data-cw] > td:not(:last-child)::after { content: ''; position: absolute; top: 15%; bottom: 15%; right: 0; width: 6px; border-right: 1px solid #484f58; cursor: col-resize; touch-action: none; }
        }
        th.sortable:hover { color: #e6edf3; }
        /* A connected column (arrangeRow): its cells one under the other, in one cell of the row. A column not shown keeps its cells, hidden. */
        td.cell-group > div + div { margin-top: 4px; }
        td[hidden], th[hidden] { display: none !important; }
        .sort-mark { color: #58a6ff; }
        .inline-action:hover { color: #56d364; border-color: #56d364; background: #223d22; }
        .term-activity { margin-left: 5px; vertical-align: middle; }
        .term-frozen { color: #79c0ff; font-size: 12px; line-height: 1; }
        .term-active { display: inline-block; width: 10px; height: 10px; box-sizing: border-box; border: 2px solid #3fb950; border-right-color: transparent; border-radius: 50%; animation: term-turn 6s linear infinite; }
        @keyframes term-turn { to { transform: rotate(360deg); } }
        .clone-badge { font-size: 10px; color: #3fb950; padding: 1px 5px; margin-right: 6px; display: inline-block; }
        @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.5; } }
        .status-text.loading { animation: pulse 1.5s ease-in-out infinite; }
        .status-judging { display: inline-block; width: 8px; height: 8px; margin-left: 4px; border: 1px solid #8b949e; border-right-color: transparent; border-radius: 50%; animation: term-turn 0.7s linear infinite; vertical-align: middle; }
        @media (max-width: 900px) {
            table { table-layout: auto; }
            thead { display: none; }
            tr { display: flex; flex-wrap: wrap; border-bottom: 1px solid #21262d; padding: 6px 0; }
            td { border-bottom: none; box-sizing: border-box; }
            .repo-col { width: auto; }
            .state-col { width: auto; }
            .title-col { width: 100%; order: 1; }
            .path-col { width: 100%; order: 1; }
            .branch-col { width: 100%; order: 2; }
            .status-col { width: 100%; order: 3; }
            .artifacts-col { width: 100%; order: 4; }
            .questions-col { width: 100%; order: 4; }
            .ci-col { width: auto; order: 5; }
            .days-col { width: auto; order: 6; margin-left: auto; }
        }`;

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
export function navTab(tab: string, label: string, isDefault: boolean): string {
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
  return (
    `<span class="nav-tab${attr(isDefault ? ' active' : '')}" role="tab" id="nav-tab-${attr(tab)}"`
      + ` data-testid="nav-tab-${attr(tab)}" aria-controls="tab-${attr(tab)}" tabindex="0"`
      + ` data-class:active="$_tab === '${attr(tab)}'"`
      + ` data-attr:aria-selected="$_tab === '${attr(tab)}' ? 'true' : 'false'"`
      + ` data-on:keydown="(evt.key === 'Enter' || evt.key === ' ') && (evt.preventDefault(), ${attr(select)})"`
      + ` data-on:click="${attr(select)}">${label}</span>`
  );
}

/**
 * A tab's panel. aria-labelledby is the other half of the tab's aria-controls:
 * the tab names its panel, the panel names its tab. Without it a screen reader
 * lands in the panel with no idea which tab produced it.
 */
export function tabPanel(tab: string, isDefault: boolean, content: string): string {
  return (
    `<div id="tab-${attr(tab)}" class="tab-panel${attr(isDefault ? ' active' : '')}" role="tabpanel"`
      + ` aria-labelledby="nav-tab-${attr(tab)}"`
      + ` data-testid="tab-panel-${attr(tab)}" data-class:active="$_tab === '${attr(tab)}'">${content}</div>`
  );
}

/** The correspondence tab, with its live count. Patched when the count moves; `open` only on the page it opens. */
export function correspondenceTab(visibleCount: number, open = false): string {
  return navTab('correspondence', `Correspondence <span class="tab-count">${visibleCount}</span>`, open);
}

/**
 * A pull request's row. Branch and CI are drawn finished when the row already
 * has its verdict — the old dashboard fills both by patching once its stream
 * answers, so a judged row has to paint that same end state. A `status-loading`
 * placeholder left here is a visible diff AND a hang: settleAi waits for it to clear.
 */
export function prRow(pr: DashItem, ctx: RowCtx, repoColor: string, includeAuthor: boolean): string {
  const i = ctx.i;
  // The clones the service already holds for this PR, drawn at once: a page no
  // scan reaches (the tray) showed the buttons of a checkout but not its path.
  const clone = cloneDecorations(ctx, pr.clones ?? []);
  return (
    `<tr data-testid="pr-row"${attrs(rowAttrs(ctx, 'Pr'))}>`
      + arrangeRow('Pr', ctx, {
        'state-col': stateCell(pr, ctx),
        // The repo's colour on a dot, its name unbroken, then the number: the line under the title.
        'repo-col': `<td class="repo-col" data-testid="repo"><span class="repo-name"><i class="repo-dot" style="background:${attr(repoColor)}"></i>${escapeHtml(pr.repo.split('/').pop() ?? pr.repo)}</span> <span class="pr-num">#${pr.number}</span></td>`,
        'title-col': `<td class="title-col" id="title-${i}" data-testid="title">`
          + `<a class="pr-title" href="${escapeHtml(pr.html_url)}">${escapeHtml(pr.title)}</a>${stackLabel(ctx.stack)}`
          + ` ${includeAuthor ? `<span class="author">@${escapeHtml(pr.author ?? '')}</span>` : ''}${clone.badges}`
        + `</td>`,
        'branch-col': pr.ai ? branchCell(i, branchName(i, pr.ai.branch), false, clone.chips) : branchCell(i, 'queued...', true, clone.chips),
        'status-col': statusCell(pr, ctx),
        'ci-col': pr.ai ? ciCell(i, pr.ai.failing, false, pr.ai.ci) : ciCell(i, null, true),
        'days-col': daysCell(null, pr),
      })
    + `</tr>`
  );
}

export function issueRow(issue: DashItem, ctx: RowCtx, repoColor: string): string {
  return (
    `<tr data-testid="issue-row"${attrs(rowAttrs(ctx, 'Issue'))}>`
      + arrangeRow('Issue', ctx, {
        'repo-col': `<td class="repo-col" style="color:${attr(repoColor)}" data-testid="repo">${escapeHtml(issue.repo.split('/').pop() ?? issue.repo)}</td>`,
        'title-col': `<td class="title-col" data-testid="title"><a href="${escapeHtml(issue.html_url)}">#${issue.number} ${escapeHtml(issue.title)}</a></td>`,
        'status-col': statusCell(issue, ctx),
        'ci-col': `<td class="ci-col" data-testid="ci"></td>`,
        'days-col': daysCell(null, issue),
      })
    + `</tr>`
  );
}

/**
 * Any row, as its own tab draws it, for a page that shows rows of every kind
 * in one list: the tray's notifications. A correspondence row comes without
 * the triage state of a data directory — nothing here is archived or hidden.
 */
export function itemRow(item: DashItem, ctx: RowCtx, repoColor: string): string {
  if (item.section === 'checkout') return checkoutRow(item, ctx, repoColor);
  if (item.section === 'mine' || item.section === 'review') return prRow(item, ctx, repoColor, item.section === 'review');
  if (item.section === 'assigned-issue' || item.section === 'created-issue') return issueRow(item, ctx, repoColor);
  const none = new Set<string>();
  return correspondenceRow(item, ctx, { includeAuthor: true, includeState: true },
    { repoColor: () => repoColor, archived: none, unimportant: none, markedImportant: none, autoUnarchived: none });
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

  // Author, state and both badges follow the title text inline, so each keeps its gap explicitly.
  const unarchivedBadge = corr.autoUnarchived.has(url) ? ' ' + chip('unarchived: new comments', 'yellow', 'unarchived-badge') : '';
  const importantBadge = isImportant ? ' ' + chip('marked as important', 'blue', 'important-badge') : '';

  // A hidden row never intersects, so it never asks for a verdict — which is
  // also what makes RESTORING one work: the server patches the row back with
  // display cleared, it scrolls into view, and it asks for itself.
  return (
    `<tr id="row-${ctx.i}" data-url="${escapeHtml(url)}"${attrs({ 'data-archived': isArchived ? '1' : undefined })}${attrs({ 'data-unimportant': isUnimportant ? '1' : undefined })}`
      + `${attrs({ 'data-marked-important': isImportant ? '1' : undefined })}${attrs({ style: hidden ? 'display:none' : undefined })} data-testid="correspondence-row"${attrs(rowAttrs(ctx, 'Correspondence'))}>`
      + arrangeRow('Correspondence', ctx, {
        'repo-col': `<td class="repo-col" style="color:${attr(corr.repoColor(repoShort))}" data-testid="repo">${escapeHtml(repoShort)}</td>`,
        'title-col': `<td class="title-col" data-testid="title">`
          + `<a href="${escapeHtml(url)}">#${item.number} ${escapeHtml(item.title)}</a>${stackLabel(ctx.stack)}`
          + (opts.includeAuthor ? ` <span class="author">@${escapeHtml(item.author ?? '')}</span>` : '')
          + `${opts.includeState ? stateBadge(item.state) : ''}${unarchivedBadge}${importantBadge}`
        + `</td>`,
        'status-col': statusCell(item, ctx),
        'ci-col': `<td class="ci-col" data-testid="ci"></td>`,
        'days-col': daysCell(null, item),
      })
    + `</tr>`
  );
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
/**
 * The tables that can be sorted, each by the name its choice is kept under.
 * Every Correspondence table shares one: they are one list cut into sections.
 */
export const SORT_KEYS = ['myPrs', 'reviewPrs', 'assignedIssues', 'createdIssues', 'repos', 'correspondence'] as const;
export type SortKey = typeof SORT_KEYS[number];

/**
 * The order a table has while the user has chosen none (`$_sort.<table>` is
 * ''): the Checkouts tab shows the checkouts worked on last first. A table not
 * named here keeps the order the server sent.
 */
const DEFAULT_SORT: Partial<Record<SortKey, string>> = { repos: 'days-col:1' };
/** The choice in force: the user's, or the table's default. */
const sortChoice = (table: SortKey): string => `($_sort.${table} || '${DEFAULT_SORT[table] ?? ''}')`;

/**
 * A column heading that sorts its table: a click sorts up, the next one down,
 * the third puts the rows back as the server sent them. The choice is the
 * signal `$_sort.<table>` — `<the column's class>:<1 or -1>`, or '' — which the
 * page keeps in localStorage, so it is still there after a reload. '' is the
 * table's DEFAULT_SORT, where it has one: the third click goes back to that.
 */
export function sortHeading(table: SortKey, column: string, label: string, query: string, more = ''): string {
  const [up, down, now] = [`${column}:1`, `${column}:-1`, sortChoice(table)];
  return (
    `<th class="${attr(column)} sortable"${more} title="Sort by this column" data-on:click="${attr(`$_sort.${table} = ${now} == '${up}' ? '${down}' : ${now} == '${down}' ? '' : '${up}'`)}">`
      + `${label}<span class="sort-mark" data-text="${attr(`${now} == '${up}' ? ' ▲' : ${now} == '${down}' ? ' ▼' : ''`)}"></span>`
      + columnGrip(table, query)
    + `</th>`
  );
}

/** A heading that does not sort, but can still be made wider or narrower. */
export function plainHeading(table: SortKey, column: string, inner: string, query: string): string {
  return `<th class="${attr(column)}">${inner}${columnGrip(table, query)}</th>`;
}

/**
 * The handle on a heading's right edge: drag it and this column and the next
 * one trade width, so the table keeps its own. Pointer capture keeps the moves
 * and the release on the handle however far the pointer goes. On release every
 * column's width, as a share of the row, goes to the server — saved for this
 * data directory and synced with the settings (column-widths.ts).
 *
 * `box-sizing` because a width is measured with its padding: without it every
 * saved column would come back 16px wider than it was dragged to.
 */
function columnGrip(table: SortKey, query: string): string {
  const down = `evt.stopPropagation(); el.setPointerCapture(evt.pointerId); const h = el.parentElement;`
    + ` el.dataset.x = evt.clientX; el.dataset.a = h.offsetWidth; el.dataset.b = h.nextElementSibling.offsetWidth`;
  const move = `if (el.hasPointerCapture(evt.pointerId)) { const h = el.parentElement, n = h.nextElementSibling, t = h.closest('tr').offsetWidth / 100,`
    + ` a = +el.dataset.a, b = +el.dataset.b, d = Math.max(24 - a, Math.min(b - 24, evt.clientX - el.dataset.x));`
    + ` h.style.boxSizing = n.style.boxSizing = 'border-box'; h.style.width = (a + d) / t + '%'; n.style.width = (b - d) / t + '%' }`;
  const up = `if (el.hasPointerCapture(evt.pointerId)) { const r = el.closest('tr'), t = r.offsetWidth / 100, w = {};`
    + ` [...r.children].forEach((h) => { const c = [...h.classList].find((k) => k.endsWith('-col')); if (c) w[c] = Math.round(h.offsetWidth / t * 10) / 10 });`
    + ` @post('${href('/api/column-widths', { table }, query)}', {payload: {widths: w}}) }`;
  return (
    `<span class="col-grip" title="Drag to resize" data-on:click="evt.stopPropagation()"`
      + ` data-on:pointerdown="${attr(down)}" data-on:pointermove="${attr(move)}" data-on:pointerup="${attr(up)}"></span>`
  );
}

/**
 * The widths the user dragged the columns to, for every table on the page: one
 * stylesheet, so a table drawn again by a patch comes out as wide as before.
 * Patched whole when a drag is saved, or the widths changed elsewhere.
 * Table and column names are checked by the model (column-widths.ts) to be
 * letters and `-col`, so they are safe in a selector.
 */
export function columnWidthStyle(widths: ColumnWidthMap): string {
  const rules = Object.entries(widths).flatMap(([table, columns]) => Object.entries(columns)
    .map(([column, percent]) => `table.cw-${table} th.${column} { width: ${percent}%; box-sizing: border-box; }`));
  // The same widths for rows drawn without headings (viewResize): `table` names a view and a kind of row there.
  const rows = Object.entries(widths).flatMap(([table, columns]) => Object.entries(columns)
    .map(([column, percent]) => `tr[data-cw=${table}] > td.${column} { flex: 0 0 ${percent}%; }`));
  return `<style id="column-widths">${rules.join(' ')}${rows.length ? ` @media (min-width: 901px) { ${rows.join(' ')} }` : ''}</style>`;
}

/**
 * What makes a table follow its choice: an effect on the `<table>`, run when
 * the choice changes and when the table is drawn — so a section patched in
 * anew comes sorted. It moves the rows that are there; it never draws one.
 *
 * Rows are compared by the chosen column's cell: its `data-sort` where it has
 * one (Days: the time, see daysCell), else its text, numbers as numbers ("9d"
 * before "12d"). Each row remembers where the server put it, so "unsorted" is
 * an order too. A table nobody sorted, and with no DEFAULT_SORT, is left alone.
 */
export function sortEffect(table: SortKey): string {
  // `$_sortAt` is read only so the sort runs again when it changes: a patch
  // that sends a whole table (sortAgain, stream-patch.ts) sends rows in the
  // server's order, and the column sort the user picked has to be put back.
  const expression = `$_sortAt; const [c, d] = ${sortChoice(table)}.split(':'); const b = el.tBodies[el.tBodies.length - 1];`
    + ` if (c || b.dataset.sorted) { b.dataset.sorted = 1; [...b.rows].forEach((r, n) => r.dataset.o ??= n);`
    + ` const k = (r, t = c && r.querySelector('.' + c + ':not(.cell-group)')) => c ? (t?.dataset.sort ?? t?.textContent ?? '').trim() : r.dataset.o;`
    + ` [...b.rows].sort((x, y) => k(x).localeCompare(k(y), undefined, {numeric: true}) * (d || 1)).forEach((r) => b.append(r)) }`;
  return ` data-effect="${attr(expression)}"`;
}

export function sectionHeading(tab: string, key: string, label: string): string {
  return (
    `<h2 id="section-${attr(key)}" data-testid="section-${attr(key)}"`
      + ` data-class:folded="$_fold.${attr(tab)}.${attr(key)}"`
      + ` data-on:click="$_fold.${attr(tab)}.${attr(key)} = !$_fold.${attr(tab)}.${attr(key)}">${label}</h2>`
  );
}

/**
 * One Correspondence section: its heading and the table under it, as a single
 * patchable element.
 *
 * Heading and rows TOGETHER because the heading's number describes the rows —
 * archiving one has to move both, and they can only stay consistent if one
 * fragment carries them.
 */
export function correspondenceSection(key: string, label: string, rowsHtml: string, query: string, layouts: ColumnLayouts): string {
  return (
    `<div id="corr-${attr(key)}">`
      + sectionHeading('correspondence', key, label)
      + `<table class="cw-correspondence"${sortEffect('correspondence')}>`
        + `<thead>${headingRow('correspondence', 'Correspondence', layouts, CORRESPONDENCE_HEADINGS, query)}</thead>`
        + `<tbody>${rowsHtml}</tbody>`
      + `</table>`
    + `</div>`
  );
}

/** A Correspondence table's headings; its rows have no CI, and the column stays for the others' sake. */
const CORRESPONDENCE_HEADINGS: Record<string, Heading> = {
  'repo-col': { label: 'Repo', sorts: true }, 'title-col': { label: 'Title', sorts: true }, 'status-col': { label: 'AI-Status', sorts: true },
  'ci-col': { label: '', sorts: false }, 'days-col': { label: 'Days', sorts: true },
};

/** The "N archived — manage" / "N unimportant — manage" line. */
export function infoLine(prefix: 'archive' | 'unimportant', count: number, endpoint: string, query = ''): string {
  return (
    `<div id="${attr(prefix)}-info" data-testid="${attr(prefix)}-info" style="display:${attr(count > 0 ? '' : 'none')}">`
      + `<span id="${attr(prefix)}-count">${count}</span> ${prefix === 'archive' ? 'archived' : 'unimportant'} — <a data-testid="manage-${attr(prefix)}" data-on:click="@get('${href(endpoint, {}, query)}')">manage</a>`
    + `</div>`
  );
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
 * ONE AT A TIME, each after the one before (`window.ghdScanQueue`): the server
 * runs them one at a time anyway, and a browser opens at most six connections
 * to a host. Fired all at once, a page of rows held all six for as long as the
 * slowest scans took, and every click — a terminal, a dialog — waited behind
 * them: 37 seconds to open the terminals when an ssh host was slow to answer.
 *
 * The URL stays /api/repo-scan deliberately: ab-tests/shared.ts intercepts that
 * exact path (holdRepoScanOpen) to hold the picker in its scanning state.
 */
export function scanTrigger({ i, key, query }: RowCtx): string {
  return (
    `<div id="scan-${i}" data-testid="scan-trigger" hidden`
      + ` data-init="$_scans = $_scans + 1; $_scanning = true; window.ghdScanQueue = (window.ghdScanQueue ?? Promise.resolve()).then(() => @post('${href('/api/repo-scan', { key }, query)}'))`
      + `.finally(() => { $_scans = $_scans - 1; $_scanning = $_scans > 0 })"></div>`
  );
}

/**
 * The clone path badge, added once a scan finds a clone.
 *
 * Under a row's title the caller puts a `<br>` in front, and that `<br>` is
 * load-bearing: the badge belongs on its OWN line. Without it the badge sits
 * inline after the title, every row below shifts up, and the narrow viewports —
 * where a title already wraps — diverge by ~2.4M pixels while desktop stays
 * close enough to pass. (The caller adds it, rather than this function adding
 * it and the other caller cutting it back off the string.)
 */
function cloneBadge(path: string, homePath: string): string {
  return `<span class="clone-badge" data-testid="clone-badge" title="${escapeHtml(path)}">${escapeHtml(homePath)}</span>`;
}

/** Which model one question is sent to. A pick saves at once; what that model wrote is judged again, like after a saved prompt. */
export function modelPicker(pick: ModelPick, query: string): string {
  return (
    ` <label class="prompt-model">${escapeHtml(pick.label)}: <select data-testid="prompt-model-${attr(pick.job)}"`
      + ` data-on:change="@post('${attr(href('/api/ai-model', { job: pick.job }, query))}&model=' + el.value)">`
      + MODELS.map((model) => `<option value="${model}"${attrs({ selected: model === pick.model })}>${model}</option>`).join('')
    + `</select></label>`
  );
}
