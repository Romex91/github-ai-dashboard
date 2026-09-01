// Turns the AI stream's DOMAIN events into Datastar element patches.
//
// ai-status.ts says `send('ai-done', {...})` — it talks about what happened, not
// about HTML. This module is the only place that knows the events become element
// patches, and row-render.ts is the only place that knows what those elements
// look like.
import { escapeHtml } from '../lib/helpers.ts';
import type { ServerSentEventGenerator } from '@starfederation/datastar-sdk/node';
import type { AiStreamEvents, DashItem, Section } from '../../shared/types.ts';
import {
  statusCell, branchCell, ciCell, daysCell, branchName, cloneChips, scanTrigger,
  chip, STATE_TONES, type StatusCellParts,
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
    getPatcher()?.patchSignals(JSON.stringify({ _streamError: message }));
  };
}

/** Signals go over the wire as a JSON string; this is the only place that knows. */
function signals(patch: Patcher, values: Record<string, unknown>): void {
  patch.patchSignals(JSON.stringify(values));
}

/** Everything about a row that a patch needs but the event does not carry. */
export interface RowContext {
  item?: DashItem;
  /** The page's callback query — see pageQuery() in row-render.ts. */
  query: string;
  /** Claude output so far. Re-sent with every status patch — see below. */
  log: string;
  /** Rendered chat / IDE buttons, preserved across patches. */
  actions: string;
}

/** The status cell's non-phase parts, rebuilt identically on every patch. */
function partsFor(ctx: RowContext, extra: Partial<StatusCellParts> = {}): StatusCellParts {
  const item = ctx.item;
  return {
    // The accumulated log rides along on every status patch ON PURPOSE. The
    // patch replaces the whole <td>, and the log div lives inside it, so
    // omitting it would silently erase everything claude has said so far.
    log: ctx.log,
    actions: ctx.actions,
    query: ctx.query,
    showCheckout: !!item && !item.isIssue && item.section !== 'checkout',
    ...extra,
  };
}

/**
 * The four sections that get citations and an ARCHIVE button.
 *
 * Listed explicitly because NONE of them is named "correspondence" — they are
 * `mentioned`, `commented-pr`, `mentioned-issue`, `commented-issue`. A
 * `startsWith('correspondence')` test matches nothing, so the button silently
 * stayed disabled forever and clicking it timed out.
 */
const CORRESPONDENCE_SECTIONS: Section[] = [
  'mentioned', 'commented-pr', 'mentioned-issue', 'commented-issue',
];

function correspondencePart(ctx: RowContext, enabled: boolean, entries?: AiStreamEvents['ai-done']['correspondence']) {
  const item = ctx.item;
  if (!item || !CORRESPONDENCE_SECTIONS.includes(item.section)) return undefined;
  return { entries, url: item.html_url, enabled };
}

/**
 * Emit the patches for one domain event. Draws nothing for the events that have
 * nothing to draw, so the caller never has to special-case them.
 */
export function patchFor<E extends keyof AiStreamEvents>(
  patch: Patcher,
  event: E,
  data: AiStreamEvents[E],
  ctx: RowContext,
): void {
  switch (event) {
    case 'ai-done': {
      const d = data as AiStreamEvents['ai-done'];
      patch.patchElements(statusCell(
        d.index,
        { kind: 'done', text: d.statusText, statusClass: d.statusClass },
        partsFor(ctx, { correspondence: correspondencePart(ctx, true, d.correspondence) }),
      ));
      return;
    }
    case 'ai-error': {
      const d = data as AiStreamEvents['ai-error'];
      // Fixed text in the CELL, never the message: the two A/B sides must render
      // the same pixels. The detail rides the signal instead, so the row's "see
      // dev console" is a true instruction.
      patch.patchElements(statusCell(d.index, { kind: 'failed', text: 'failed — see dev console' }, partsFor(ctx)));
      // Release the loading markers settleAi waits on, or the suite hangs.
      patch.patchElements(branchCell(d.index, ''));
      patch.patchElements(ciCell(d.index, []));
      signals(patch, { _streamError: d.error });
      return;
    }
    case 'ai-log': {
      const d = data as AiStreamEvents['ai-log'];
      // Appended, not re-rendered: the log is re-sent inside every status patch
      // (see partsFor), and growing it by hand here would be quadratic.
      //
      // The SDK REJECTS an empty or whitespace-only `elements` argument. That is
      // safe only because both senders of this event prefix a literal
      // "=== CMD: ..." banner and runCmd buffers claude's output rather than
      // streaming it chunk by chunk, so no whitespace-only chunk exists to reach
      // here. A future streaming sender would throw, loudly — the right failure.
      patch.patchElements(escapeHtml(d.text), { mode: 'append', selector: `#ai-log-${d.index}` });
      // The hover tooltip shows the SAME log. It is a separate element rather
      // than a reuse of #ai-log (display:none, elsewhere in the cell), so it has
      // to be appended to as well. The port dropped this once, leaving the
      // tooltip permanently EMPTY on the experiment side while control filled it.
      patch.patchElements(escapeHtml(d.text), { mode: 'append', selector: `#prompt-tooltip-${d.index}` });
      return;
    }
    case 'pr-details': {
      const d = data as AiStreamEvents['pr-details'];
      const chips = d.divergeStatus !== undefined
        ? cloneChips({ dirty: d.dirty, changedCount: d.changedCount, divergeStatus: d.divergeStatus })
        : '';
      patch.patchElements(branchCell(d.index, d.branch ? branchName(d.index, d.branch) + chips : chips));
      patch.patchElements(ciCell(d.index, d.failing));
      // Fires the background repo scan for this row. Patched in rather than
      // requested by the browser — see scanTrigger.
      patch.patchElements(scanTrigger(d.index, ctx.query), { mode: 'after', selector: `#status-${d.index}` });
      // Held true for the whole batch by the server; see /api/repo-scan.
      signals(patch, { _scanning: true });
      if (d.prDays !== undefined) patch.patchElements(daysCell(d.index, d.prDays));
      if (d.prTitle) {
        const state = d.prState ? chip(d.prState, STATE_TONES[d.prState] ?? 'grey') : '';
        const link = `<a href="${escapeHtml(d.prUrl ?? '')}">#${d.prNumber} ${escapeHtml(d.prTitle)}</a>${state}`;
        patch.patchElements(`<div id="pr-link-${d.index}" data-testid="pr-link">${link}</div>`, {
          mode: 'prepend', selector: `#title-${d.index}`,
        });
      }
      return;
    }
    case 'syscall': {
      // Formatted HERE: the only consumer is one `console.log($_syscall)` in
      // dashboard-html.ts, so the server may as well send the finished line.
      const d = data as AiStreamEvents['syscall'];
      const pwd = d.pwd ? ` pwd=${d.pwd}` : '';
      const why = d.reason ? ` (${d.reason})` : '';
      signals(patch, { _syscall: `[${d.ok ? 'OK' : 'FAIL'} ${d.dur}]${pwd} ${d.cmd}${why}` });
      return;
    }
    // 'auto-unarchive' and 'reset-unimportant' draw nothing here on purpose.
    // The stream writes the state and /api/correspondence-* re-renders the rows;
    // an un-hidden row then enqueues its own AI status by scrolling into view
    // (`data-on-intersect__once`).
    default:
      return;
  }
}
