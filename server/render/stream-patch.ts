// Turns a row's verdict into Datastar element patches.
//
// server.ts says "this row was judged" or "this row failed"; this module is the
// only place that knows which cells that changes, and row-render.ts is the only
// place that knows what those cells look like.
import type { ServerSentEventGenerator } from '@starfederation/datastar-sdk/node';
import type { CmdLogEntry } from '../lib/helpers.ts';
import type { DashItem } from '../../shared/types.ts';
import {
  statusCell, stateCell, branchCell, ciCell, daysCell, branchName, cloneChips, cloneDecorations, scanTrigger, checkoutTitleCell, hasDetailCells, fitCell, rowKindOf,
  type RowCtx,
} from './row-render.ts';

/** The SDK's event generator. Aliased: every call site here talks about the DOM. */
export type Patcher = ServerSentEventGenerator;

/**
 * The onError EVERY `ServerSentEventGenerator.stream` call must pass.
 *
 * Omitting it is not a degraded message, it is a crash: the SDK does
 * `res.end(); throw`, and any outer catch then writes to an ENDED response.
 * ERR_STREAM_WRITE_AFTER_END is emitted on the ServerResponse, and with no
 * uncaughtException handler that exits the process — while the browser holds a
 * 200 with a truncated stream and shows the user nothing at all.
 */
export function sseOnError(getPatcher: () => Patcher | null) {
  return (err: unknown) => {
    const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
    console.error('SSE stream failed:', message);
    const patch = getPatcher();
    if (patch) patchError(patch, message);
  };
}

/** Signals go over the wire as a JSON string; this is the only place that knows. */
export function signals(patch: Patcher, values: Record<string, unknown>): void {
  patch.patchSignals(JSON.stringify(values));
}

/**
 * After a patch that sent a whole sortable table: its rows came in the
 * server's order, so the column sort the user picked (sortEffect) runs again.
 */
export function sortAgain(patch: Patcher): void {
  signals(patch, { _sortAt: Date.now() });
}

/**
 * Put an error on the page's console, which raises the banner.
 *
 * Cleared first, in a patch of its own: the page logs the signal when it
 * CHANGES, so the same request failing twice with the same message printed
 * once and the second failure was silent.
 *
 * To '' and not to null: patching a signal to null REMOVES it, and the page's
 * effect then never fires again — no error reached the console at all.
 */
export function patchError(patch: Patcher, message: string): void {
  signals(patch, { _streamError: '' });
  signals(patch, { _streamError: message });
}

/**
 * One finished command, as a line for the page's console. Formatted HERE: the
 * only consumer is one `console.log($_syscall)` in dashboard-html.ts.
 */
export function patchSyscall(patch: Patcher, entry: CmdLogEntry, home: string): void {
  const dur = entry.duration < 1000 ? `${entry.duration}ms` : `${(entry.duration / 1000).toFixed(1)}s`;
  const pwd = entry.pwd ? ` pwd=${entry.pwd.replace(home, '~')}` : '';
  const why = entry.reason ? ` (${entry.reason})` : '';
  signals(patch, { _syscall: `[${entry.ok ? 'OK' : 'FAIL'} ${dur}]${pwd} ${entry.cmd}${why}` });
}

/**
 * The branch and CI cells, plus the trigger for this row's background scan.
 *
 * Issue rows have neither cell, and neither did the old dashboard's stream
 * send them one — so a failed issue row keeps its blank cells rather than
 * gaining a scan.
 */
/** A cell as the row's kind lays it out (fitCell): a patch must send the element the page has. */
const cell = (item: DashItem, ctx: RowCtx, column: string, html: string): string => fitCell(ctx, rowKindOf(item), column, html);

function patchDetails(patch: Patcher, item: DashItem, ctx: RowCtx): void {
  if (item.isIssue) return;
  const ai = item.ai;
  const chips = item.section === 'checkout'
    ? cloneChips({ dirty: item._checkoutDirty, changedCount: item._checkoutChangedFiles, divergeStatus: ai?.divergeStatus ?? item._checkoutDivergeStatus })
    : '';
  // A checkout on no branch is judged too: its cell keeps what checkoutRow() painted, "(detached)" and its chips.
  const branch = ai?.branch || (item.section === 'checkout' ? item._checkoutBranch ?? '(detached)' : '');
  if (hasDetailCells(item)) {
    // A PR row keeps the chips of its clones: the verdict redraws the cell they sit in.
    const slot = item.section === 'checkout' ? undefined : cloneDecorations(ctx, item.clones ?? []).chips;
    patch.patchElements(cell(item, ctx, 'branch-col', branchCell(ctx.i, branch ? branchName(ctx.i, branch) + chips : chips, false, slot)));
    // A pull request's checks lead with their mark; a checkout's row never had one.
    patch.patchElements(cell(item, ctx, 'ci-col', ciCell(ctx.i, ai?.failing ?? [], false, item.section === 'checkout' ? undefined : ai?.ci)));
  }
  if (item.section === 'checkout') {
    // A checkout row IS its clone: it was painted with its path, chips and
    // buttons, and the old dashboard never decorates one again — the scan
    // would only append a second badge and a second set of chips.
    patch.patchElements(cell(item, ctx, 'days-col', daysCell(ctx.i, item)));
    if (item._checkoutPRDiscovered) {
      patch.patchElements(cell(item, ctx, 'title-col', checkoutTitleCell(ctx, item)));
    }
    return;
  }
  // Fires the background repo scan for this row, and lights the indicator on
  // the way. Patched in rather than requested by the browser — see scanTrigger.
  patch.patchElements(scanTrigger(ctx), { mode: 'after', selector: `#status-${ctx.i}` });
}

/** A pull request's state chip, drawn from the row as it is now: it moves with every status. Other rows have none. */
function patchState(patch: Patcher, item: DashItem, ctx: RowCtx, failed = false): void {
  if (rowKindOf(item) === 'Pr') patch.patchElements(cell(item, ctx, 'state-col', stateCell(item, ctx, failed)));
}

/** Everything a judged row changes on the page. */
export function patchVerdict(patch: Patcher, item: DashItem, ctx: RowCtx): void {
  patchDetails(patch, item, ctx);
  patch.patchElements(cell(item, ctx, 'status-col', statusCell(item, ctx)));
  patchState(patch, item, ctx);
}

/**
 * A row whose status was written again — the in-depth judge, after the row was
 * first judged. Only the status cell: its other cells are as they were, and
 * patchDetails would start the row's clone scan a second time.
 */
export function patchStatus(patch: Patcher, item: DashItem, ctx: RowCtx): void {
  patch.patchElements(cell(item, ctx, 'status-col', statusCell(item, ctx)));
  patchState(patch, item, ctx);
}

/**
 * A row whose judgement failed. Fixed text in the CELL, never the message: the
 * two A/B sides must render the same pixels. The detail rides the
 * `_streamError` signal instead, which the page turns into console.error — so
 * the row's "see dev console" is a true instruction.
 */
export function patchFailure(patch: Patcher, item: DashItem, ctx: RowCtx, err: Error, versions: string): void {
  patchDetails(patch, item, ctx);
  patch.patchElements(cell(item, ctx, 'status-col', statusCell(item, ctx, true)));
  patchState(patch, item, ctx, true);
  patchError(patch, `${err.stack || err.message}\n\n${versions}`);
}
