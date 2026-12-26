// A checkout's tmux terminals, as a page of their own (`/terminals`): what a
// row's "tmux terminals" link opens, in place of the dashboard, with a back
// button to return.
//
// A page and not a dialog over the dashboard: a dialog is one stray click on
// its overlay — or a key the page takes for "close" — away from cutting the
// user off from the agents running in it. A page is left only on purpose.
//
// The page ships empty. Its one `@get` is the same `/api/terminals` the dialog
// was filled by, so what it draws, and every patch after (a new terminal, a
// rename, one that ended), lands in the same `#term-modal`.
import { type ColumnWidthMap, type StatusClass, type TerminalActivities } from '../../shared/types.ts';
import { escapeHtml } from '../lib/helpers.ts';
import { attr, jsString, columnWidthStyle, href, ROW_CSS, terminalActivitySignals, ESC_CLOSES, ESC_LEAVES_REPORT } from './row-render.ts';
import { promptHost, PROMPT_CSS } from './prompt-view.ts';
import { STATUS_ICONS, TERMINAL_CSS, terminalRowLoading } from './terminal-view.ts';
import { dialogHost, DIALOG_CSS } from './repo-picker-view.ts';
import { checkoutDialogHost, CHECKOUT_ACTIONS_CSS } from './checkout-actions-view.ts';
import { answerDialogHost, ARTIFACT_CSS } from './artifact-view.ts';
import { columnsMenuHost, columnsMenuReopen, COLUMNS_MENU_CSS } from './column-menu-view.ts';
import { hostLoadValue, hostStyle, type PageHosts } from './host-view.ts';

export interface TerminalsPage {
  /** The checkout, as the row's link names it. */
  clonePath: string;
  /** The tab's title as the page is drawn (terminalsTabTitle); the row's stream keeps it current. */
  tabTitle: string;
  /** The checkout's status as the page is drawn (tabStatus): the tab's icon, a red or green dot. The row's stream keeps it current. */
  tabStatus: StatusClass | '';
  /** The column widths the terminals' checkout row is drawn with (viewResize). */
  columnWidths: ColumnWidthMap;
  /** Which checkouts have a terminal at work: the row's tmux icon. */
  activity: TerminalActivities;
  /** The machines, for their colours and the load line of the checkout dialogs. */
  pageHosts: PageHosts;
  query: string;
  /** A checkout with no terminal gets its first one, as the row's button always did. Not in a report's Terminals section. */
  start: boolean;
  /** The checkout's row alone, kept current by its stream, with its terminals button and without the terminals: what a report shows on its top. */
  rowOnly: boolean;
}

export function buildTerminalsPageHtml({ clonePath, tabTitle, tabStatus, columnWidths, activity, pageHosts, query, start, rowOnly }: TerminalsPage): string {
  const { _termActive, _termFrozen } = terminalActivitySignals(activity);
  const fill = `@get('${href('/api/terminals', { clonePath, start: start ? 1 : 0 }, query)}')`;
  return '<!DOCTYPE html>\n' + (
    `<html lang="en">`
      + `<head>`
        + `<script src="/public/error-banner.ts"></script>`
        + `<meta charset="UTF-8"/>`
        // Shown in a report's Terminals section (a frame), every link takes the whole tab: a report opens as itself, never inside another report.
        + `<base target="_top"/>`
        + `<meta name="viewport" content="width=device-width, initial-scale=1"/>`
        + `<title>${escapeHtml(tabTitle)}</title>`
        + `<link id="tab-icon" rel="icon" href="${attr(STATUS_ICONS[tabStatus])}"/>`
        + `<style>${PAGE_CSS}</style>`
        + hostStyle(pageHosts)
        + columnWidthStyle(columnWidths)
      + `</head>`
      // The signals the checkout row's buttons and dialogs use, as on the dashboard. `_termOpen` stays true while
      // the page shows terminals; the branch-change question sets it false when it is answered or dismissed, and
      // the page then draws itself again.
      + `<body data-signals="{_termOpen: true, _leaveAsk: false, _qOpen: false, _promptOpen: false, _dialogOpen: false, _dialogFor: '', _dialogReady: false, _newClone: false, clonePath: '', _treeFrom: '', _goTo: '', _coOpen: false, _coFor: '', _coReady: false, _coBusy: false, coBranch: '', coPath: '', _coTree: '', _coTreeNew: false, _promptFixed: localStorage.getItem('promptFixed') === 'true', _reload: false, _toastAt: '', _toastText: '', _toastN: 0, _streamError: null, _termActive: '${attr(_termActive)}', _termFrozen: '${attr(_termFrozen)}', _hostLoad: ${hostLoadValue(pageHosts)}, _tabTitle: ${jsString(tabTitle)}, _tabStatus: ${jsString(tabStatus)}}">`
        + `<div hidden data-effect="document.title = $_tabTitle"></div>`
        + `<div hidden data-effect="${attr(`document.getElementById('tab-icon').href = ${JSON.stringify(STATUS_ICONS)}[$_tabStatus]`)}"></div>`
        + ESC_CLOSES
        + `<div hidden data-effect="$_streamError && console.error($_streamError)"></div>`
        + `<div hidden data-effect="($_reload || (!$_termOpen && !$_goTo)) && location.reload()"></div>`
        + `<div hidden data-effect="$_toastN && (clearTimeout(el.toastTimer), el.toastTimer = setTimeout(() => $_toastAt = '', 1500))"></div>`
        + (rowOnly ? ESC_LEAVES_REPORT : '')
        // A dialog of the row needs the window, not the row's strip: the row's frame takes it until the dialog is closed.
        // Done from here, so reports saved before this get it too. Not by its height: the report sets that one.
        // Outside #term-modal: the question what goes with the old branch takes that one's place.
        + (rowOnly ? `<div hidden data-effect="${attr(`((open) => window.frameElement && Object.entries(${JSON.stringify(WHOLE_WINDOW)}).forEach(([name, value]) => { window.frameElement.style[name] = open ? value : ''; }))($_coOpen || $_dialogOpen || $_promptOpen || $_qOpen || $_leaveAsk)`)}"></div>` : '')
        + (rowOnly
          // A report's top: the row, handed whole by its stream from the first frame on.
          // Under the id the "too many views" note replaces, so a row let go of stops asking.
          // Its height told to the report around it, which sizes its frame to the row: no empty band under it.
          ? `<div id="term-modal" class="term-row-only" data-testid="term-row-only" data-init="${attr(`new ResizeObserver(() => window.parent.postMessage({ghd: 'row-height', h: Math.ceil(el.getBoundingClientRect().height), loading: !!el.querySelector('.term-row-loading')}, '*')).observe(el)`)}">${terminalRowLoading(clonePath)}`
            + `<div hidden data-init="@get('${href('/api/terminals/row', { clonePath, alone: 1 }, query)}', {requestCancellation: 'cleanup', retryMaxCount: Infinity})"></div></div>`
          : `<div class="term-page" data-testid="term-page">`
            // Until the terminals are listed — over ssh, which a poor connection makes slow — the page says so, instead of an empty box.
            + `<div id="term-modal" class="term-modal" data-testid="term-modal" data-init="${attr(fill)}"><div class="term-page-loading" data-testid="term-page-loading">Loading...</div></div>`
          + `</div>`)
        + promptHost()
        + columnsMenuHost() + columnsMenuReopen(query)
        /* What the checkout row's buttons open, as on the dashboard. */
        + dialogHost()
        + checkoutDialogHost()
        /* The row's artifacts open in the frame here too: opening and using them is time on the checkout's work. */
        + answerDialogHost()
        + `<script type="module" src="/public/vendor/datastar-1.0.3.js"></script>`
        + `<script defer src="/public/terminal.ts"></script>`
      + `</body>`
    + `</html>`
  );
}

/** The row's frame over the whole report. */
const WHOLE_WINDOW = { position: 'fixed', inset: '0', zIndex: '40', width: '100vw', minHeight: '100vh', maxWidth: 'none', margin: '0', border: '0', borderRadius: '0' };

const PAGE_CSS = `
        .term-row-only { padding: 4px 6px; }
        /* The row on a report is the way to its terminals: its terminals button shows (on the terminals page it is hidden). */
        .term-row-only .term-row [data-testid="tmux-action"] { display: inline-block; }
        .term-page-loading { flex:1;display:flex;align-items:center;justify-content:center;color:#8b949e; }
        * { box-sizing: border-box; }
        body { margin: 0; background: #0d1117; color: #e6edf3; font: 13px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; }
        a { color: #58a6ff; }
        .ci-col, .status-col, .branch-col { font-size: 11px; }
        .status-col, .branch-col { position: relative; }${ROW_CSS}${PROMPT_CSS}${COLUMNS_MENU_CSS}${TERMINAL_CSS}${ARTIFACT_CSS}${DIALOG_CSS}${CHECKOUT_ACTIONS_CSS}
    `;
