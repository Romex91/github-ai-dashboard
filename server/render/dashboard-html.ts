import { escapeHtml, todayStr } from '../lib/helpers.ts';
import type { AgentSetupView, Attention, ArtifactRow, ColumnLayouts, ColumnWidthMap, RowKind, DashItem, DashboardModel, HostLoad, HostSkills, PrStack, Section, SshHost, TerminalActivities, TriageState, UpdateInfo } from '../../shared/types.ts';
import type { RepoColorMap } from '../lib/repo-colors.ts';
import { popupHost, correspondenceFragments, CORRESPONDENCE_FOLD_KEYS } from './correspondence-view.ts';
import { dialogHost, DIALOG_CSS } from './repo-picker-view.ts';
import { checkoutDialogHost, CHECKOUT_ACTIONS_CSS } from './checkout-actions-view.ts';
import { attentionView, navFocus, terminalHost, TERMINAL_CSS } from './terminal-view.ts';
import { answerDialogHost, checkoutWithArtifacts, ARTIFACT_CSS } from './artifact-view.ts';
import { sshBar, sshDialog, sshHostList, SSH_CSS } from './ssh-view.ts';
import { agentSetupOffer, AGENT_SETUP_CSS } from './agent-setup-view.ts';
import { newProjectButton, newProjectDialog, NEW_PROJECT_CSS } from './new-project-view.ts';
import { skillBar, skillDialogHost, SKILLS_CSS } from './skills-view.ts';
import { promptHost, PROMPT_CSS } from './prompt-view.ts';
import { columnsMenuHost, columnsMenuReopen, COLUMNS_MENU_CSS } from './column-menu-view.ts';
import { pluginNavTab, pluginPanel, pluginTabName, type PluginTabView } from './plugin-tab-view.ts';
import { sortAgain, type Patcher } from './stream-patch.ts';
import { hostLoadValue, hostStyle } from './host-view.ts';
import {
  attr,
  attrs,
  ctxFor as rowCtx,
  href,
  issueRow,
  liveStream,
  navTab,
  promptGear,
  prRow,
  ROW_CSS,
  type RowCtx,
  SAVE_SCROLL,
  columnGroups, columnWidthStyle, headingRow, sectionHeading, sortEffect, SORT_KEYS, type Heading, type SortKey,
  terminalActivitySignals, tabPanel as sharedTabPanel, ESC_CLOSES } from './row-render.ts';

/** Everything the page is rendered from: plain data the service built. Nothing here asks for more. */
export interface PageView {
  model: DashboardModel;
  checkouts: DashItem[];
  triage: TriageState;
  period: string;
  updateInfo: UpdateInfo | null;
  repoColors: RepoColorMap;
  vscode: boolean;
  /** The checkouts whose status is red, the latest first: the "require action" button in the heading, as on the terminals page. */
  attention: Attention;
  /** The offer to set up the coding agents, until it is answered. */
  agentSetup: AgentSetupView;
  /** The ssh hosts this page can connect to, and what the connected ones hold. */
  sshHosts: SshHost[];
  /** This machine's and each connected host's terminals and load: the hosts dialog and the checkout dialogs. */
  hostLoads: HostLoad[];
  /** The skills that differ between this machine and the connected hosts. */
  skillHosts: HostSkills[];
  /** Every artifact attached to a checkout, newest first. */
  artifacts: ArtifactRow[];
  /** Where the artifacts server is, as this page's browser reaches it: `http://<host>:<port>`. */
  artifactsOrigin: string;
  /** Which checkouts' terminals are being worked in, and which stand still: the icon next to a tmux button. */
  activity: TerminalActivities;
  /** The server's clock when the rows were read: the page's stream starts from what changed after it. */
  now: number;
  /** The column widths dragged on this data directory's tables. */
  columnWidths: ColumnWidthMap;
  /** How each kind of row lays out its columns: shown, in order, connected. */
  columnLayouts: ColumnLayouts;
  /** Whether the page holds a stream open to be kept current — not in an A/B container. */
  live: boolean;
  /** Which start of the server drew this page — see liveStream(). */
  build: string;
  /** `test_run_id=<run>`, or '' — see pageQuery() in row-render.ts. */
  query: string;
  /** The tabs the plugins hold: none without plugins, and none under TWIN_SERVERS. */
  pluginTabs: PluginTabView[];
  /** The tab this browser had open last (its `tab` cookie), or '': the page is drawn open on it, not switched after load. */
  tab: string;
}

/** Render the whole page. */
/** One section's table: the same columns for PRs, issues and checkouts. */
/**
 * A PR table's rows, with the stacked PRs (gh stack) taken out into one group
 * per stack, in stack order, the bottom PR first. A group is its own <tbody>
 * under a title row: sorting by a column moves only the unstacked rows (the
 * last <tbody>, sortEffect), so a stack always reads in its own order.
 */
function stackGroups(items: DashItem[], stacks: PrStack[], row: (item: DashItem) => string, span: number): { groups: string[]; rest: string[] } {
  const byUrl = new Map(items.map((item) => [item.html_url, item]));
  const stacked = new Set<string>();
  const groups = stacks.filter((stack) => stack.prs.some((url) => byUrl.has(url))).map((stack) => {
    const members = stack.prs.filter((url) => byUrl.has(url));
    members.forEach((url) => stacked.add(url));
    const title = stack.number === null ? 'Local stack' : `Stack #${stack.number}`;
    return (
      `<tbody class="stack" data-testid="stack-group">`
        // As many columns as the rows draw: a wider span adds empty columns to the table.
        + `<tr class="stack-title"><td colspan="${span}">`
          + `<span class="stack-name" data-testid="stack-name">${escapeHtml(title)}</span>`
          + `<span class="stack-base"> ${escapeHtml(stack.repo)} → ${escapeHtml(stack.base)}</span>`
          + stack.conflicts.map((text) => `<span class="chip stack-conflict" data-testid="stack-conflict">${escapeHtml(text)}</span>`).join('')
        + `</td></tr>`
        + members.map((url) => row(byUrl.get(url)!)).join('')
      + `</tbody>`
    );
  });
  return { groups, rest: items.filter((item) => !stacked.has(item.html_url)).map(row) };
}

/** The headings of a dashboard table; a table of issues has no CI, and its column stays for the others' sake. */
function dashHeadings(kind: RowKind, query: string): Record<string, Heading> {
  // A pull request's table reads as one: its state, the pull request (title over repo and branch), the AI's summary.
  if (kind === 'Pr') return {
    'state-col': { label: 'Status', sorts: true }, 'title-col': { label: 'Pull request', sorts: true },
    'repo-col': { label: 'Repo', sorts: true, quiet: true }, 'branch-col': { label: 'Branch', sorts: true, quiet: true },
    'status-col': { label: 'AI summary', sorts: true }, 'ci-col': { label: 'CI', sorts: true }, 'days-col': { label: 'Age', sorts: true },
  };
  return {
    'repo-col': { label: 'Repo', sorts: true }, 'title-col': { label: kind === 'Checkout' ? 'PR' : 'Title', sorts: true },
    'path-col': { label: 'Path', sorts: true }, 'branch-col': { label: 'Branch', sorts: true },
    'status-col': { label: 'AI-Status', sorts: true }, 'artifacts-col': { label: `Artifacts ${promptGear({ id: 'artifacts' }, query)}`, sorts: false },
    'questions-col': { label: 'Questions', sorts: false },
    'ci-col': kind === 'Issue' ? { label: '', sorts: false } : { label: 'CI', sorts: true }, 'days-col': { label: 'Days', sorts: true },
  };
}

/** The filter chips over a table of pull requests: each shows the rows whose state chip (stateCell) is one of its states. */
const PR_FILTERS: { id: string; label: string; states: string[] }[] = [
  { id: 'needs', label: 'Needs you', states: ['needs', 'ci'] },
  { id: 'waiting', label: 'Waiting', states: ['waiting'] },
  { id: 'ready', label: 'Ready', states: ['ready'] },
  { id: 'draft', label: 'Draft', states: ['draft'] },
];

/**
 * A table of pull requests' heading: its name and count, the filter chips, and
 * Collapse. The choice is `$_prFilter.<table>`, which the table carries as
 * `data-filter`; the stylesheet hides every row whose chip is not one of the
 * chosen states. Read off the chip, not the row: a chip is patched with every
 * new verdict, a row never is, so a row judged after the page was drawn moves
 * in or out of the filter with it.
 */
function prSectionHeading(key: 'myPrs' | 'reviewPrs', label: string, count: number): string {
  const chip = (id: string, text: string) =>
    `<span class="filter-chip" data-testid="filter-${key}-${id || 'all'}" data-class:on="$_prFilter.${key} === '${id}'" data-on:click="$_prFilter.${key} = '${id}'">${text}</span>`;
  return (
    `<h2 id="section-${key}" data-testid="section-${key}" class="pr-section"`
      + ` data-class:folded="$_fold.prs.${key}" data-on:click="$_fold.prs.${key} = !$_fold.prs.${key}">`
      + `<span>${escapeHtml(label)} <span class="section-count">${count}</span></span>`
      // A chip filters; only the heading around it folds.
      + `<span class="filter-chips" data-testid="filter-chips-${key}" data-on:click="evt.stopPropagation()">`
        + chip('', `All <em>${count}</em>`)
        + PR_FILTERS.map(({ id, label: text }) => chip(id, text)).join('')
      + `</span>`
      + `<span class="section-fold" data-text="$_fold.prs.${key} ? 'Expand' : 'Collapse'">Collapse</span>`
    + `</h2>`
  );
}

/** No filter on either table: every row shown. */
const PR_FILTER_SIGNAL = "{myPrs: '', reviewPrs: ''}";

/** What hides the rows a filter chip leaves out, for each table of pull requests. */
const PR_FILTER_CSS = ['myPrs', 'reviewPrs'].map((key) => PR_FILTERS.map(({ id, states }) =>
  `table.cw-${key}[data-filter="${id}"] tr[data-testid="pr-row"]:not(:has(${states.map((state) => `.state-pill[data-state="${state}"]`).join(', ')}))`).join(',\n        ')).join(',\n        ')
  + ' { display: none; }';

/** Which kind of row each dashboard table holds: whose column layout its headings follow. */
const TABLE_KINDS: Partial<Record<SortKey, RowKind>> = { repos: 'Checkout', myPrs: 'Pr', reviewPrs: 'Pr', assignedIssues: 'Issue', createdIssues: 'Issue' };

function dashTable(sort: SortKey, rows: string[], query: string, layouts: ColumnLayouts, groups: string[] = [], more = ''): string {
  const kind = TABLE_KINDS[sort]!;
  return (
    `<table class="cw-${attr(sort)}"${sortEffect(sort)}${more}>`
        + `<thead>${headingRow(sort, kind, layouts, dashHeadings(kind, query), query)}</thead>`
        + groups.join('')
        + `<tbody>${rows.join('')}</tbody>`
      + `</table>`
      + `<hr class="subdivider"/>`
  );
}

/** What the Checkouts tab is drawn from — on the page, and again on a live page when the checkouts change. */
export type CheckoutsView = Pick<PageView, 'checkouts' | 'artifacts' | 'artifactsOrigin' | 'sshHosts' | 'repoColors' | 'vscode' | 'query' | 'columnLayouts'>;

/**
 * The Checkouts tab's content as one patchable element, with the count on its
 * tab next to it: a checkout that appears or goes changes both.
 */
export function checkoutsPanel({ checkouts, artifacts, artifactsOrigin, sshHosts, repoColors, vscode, query, columnLayouts }: CheckoutsView): string {
  const color = (repo: string) => repoColors[repo.split('/').pop() ?? repo] || '#8b949e';
  return (
    `<div id="checkouts-panel">`
      + `<h1 class="section-heading">Local Checkouts ${sshBar(sshHosts)} ${newProjectButton()}</h1>`
      + sectionHeading('checkouts', 'repos', `Git Repositories (${checkouts.length})`)
      + dashTable('repos', checkouts.map((item) => checkoutWithArtifacts(item, rowCtx(item, query, vscode, columnLayouts), color(item.repo), artifacts, artifactsOrigin, true)), query, columnLayouts)
    + `</div>`
  );
}

/** The number on the Checkouts tab, patched with checkoutsPanel(). */
export function checkoutsCount(count: number): string {
  return `<span id="checkouts-count" class="tab-count">${count}</span>`;
}

/** The Checkouts tab again, whole: its table, the number on its tab, and the user's column sort put back. */
export function patchCheckouts(patch: Patcher, view: CheckoutsView): void {
  patch.patchElements(checkoutsPanel(view));
  patch.patchElements(checkoutsCount(view.checkouts.length));
  patch.patchElements(sshHostList(view.sshHosts, view.query));
  sortAgain(patch);
}

export function buildDashboardHtml({ model, checkouts, triage, period, updateInfo, repoColors, vscode, attention, agentSetup, sshHosts, hostLoads, skillHosts, artifacts, artifactsOrigin, activity, now, columnWidths, columnLayouts, live, build, query, pluginTabs, tab}: PageView): string {
  const { _termActive, _termFrozen } = terminalActivitySignals(activity);
  // The machines the page names: their colours, and the load line of the hosts dialog and the checkout dialogs.
  const pageHosts = { hosts: sshHosts, loads: hostLoads };
  const date = todayStr(model.fetchedAt);
  const inSection = (items: DashItem[], section: Section) => items.filter((item) => item.section === section);
  const myPRs = inSection(model.prs, 'mine');
  const reviewPRs = inSection(model.prs, 'review');
  const assignedIssues = inSection(model.issues, 'assigned-issue');
  const createdIssues = inSection(model.issues, 'created-issue');
  const correspondence = correspondenceFragments({ items: model.correspondence, username: model.username ?? '', triage, repoColors, vscode, query, columnLayouts, open: tab === 'correspondence' });
  // .split("/").pop() is `string | undefined` to the compiler, though split
  // always yields at least one element. Naming it once beats asserting 4x.
  const shortName = (repo: string): string => repo.split("/").pop() ?? repo;

  function repoColor(repoName: string): string {
    return repoColors[repoName] || '#8b949e';
  }

  // Which foldable sections each tab owns. One list drives three things that
  // used to be able to disagree: the heading's signal path, the `$_fold` defaults
  // in data-signals, and the regex "Fold all" filters on.
  const sections: Record<string, string[]> = {
    prs: ['myPrs', 'reviewPrs'],
    issues: ['assignedIssues', 'createdIssues'],
    correspondence: CORRESPONDENCE_FOLD_KEYS,
    checkouts: ['repos'],
  };
  // A plugin's tab folds nothing; it is in the list so a reload comes back to it.
  const TABS = Object.keys(sections);
  const allTabs = [...TABS, ...pluginTabs.map(({ plugin }) => pluginTabName(plugin))];

  // ---- Datastar wiring -------------------------------------------------
  // There is no browser file behind any of this. `$_tab` and `$_fold.<tab>.<key>`
  // ARE the state; localStorage is read in the signal declaration and written by
  // one effect, both as ordinary expressions.
  //
  // The two helpers below exist so each expression is written ONCE rather than
  // repeated on four tabs and nine headings — that repetition is what turns a
  // Datastar page into unreadable attribute soup.
  //
  // `active` and `folded` are still the same classes the stylesheet has always
  // styled; Datastar only decides when they are present. The default tab keeps
  // its server-rendered `active` so the first paint is correct before the module
  // loads — Datastar removes it if the restored tab is a different one.

  /**
   * Every fold flag, restored INDIVIDUALLY from localStorage.
   *
   * Per key, not one JSON blob, on purpose: storage outlives the code that wrote
   * it, so a blob written by an older version can be missing a section this
   * version renders — and a signal that data-signals never declared is not
   * reactive when a click assigns to it. Declaring all of them here means the
   * shape is always THIS version's, whatever storage happens to hold.
   */
  const foldSignals = TABS.map((tab) =>
    `${tab}: {${sections[tab]!.map((key) =>
      `${key}: localStorage.getItem('fold.${tab}.${key}') === 'true'`).join(', ')}}`,
  ).join(', ');

  // Written back by ONE effect on <body>: reading the object deeply subscribes
  // to every leaf, so a heading click and "Fold all" persist through the same
  // line and neither can be forgotten.
  // Every table's choice is declared, as '' — a signal data-signals never declared reads as undefined — and what was chosen before is laid over it.
  const sortSignal = `Object.assign({${SORT_KEYS.map((key) => `${key}: ''`).join(', ')}}, JSON.parse(localStorage.getItem('sort') || '{}'))`;
  const foldPersist = 'Object.entries($_fold).forEach(([t, m]) => Object.entries(m)'
    + ".forEach(([k, v]) => localStorage.setItem(`fold.${t}.${k}`, v)))";

  // The tab this browser had open last comes from its `tab` cookie, so the page is drawn open on it, not switched after
  // the script loads. A tab renamed or dropped in a past version names no panel: validated against the tabs drawn now.
  // SINGLE quotes: the signal is embedded in a double-quoted HTML attribute, where a double quote would close it.
  const openTab = allTabs.includes(tab) ? tab : 'prs';
  const tabSignal = `'${openTab}'`;

  const tabPanel = (one: string, content: string): string => sharedTabPanel(one, one === openTab, content);

  // The SAME slot the routes compute for a row (a hash of its key), so a patch
  // lands on the cell the page painted. A position here and a hash there put
  // every patch on an id that did not exist, and nothing anywhere said so.
  const ctxFor = (item: DashItem): RowCtx => rowCtx(item, query, vscode, columnLayouts);

  // `display` is set by a style rather than a class because that is what the
  // stylesheet's `.update-popup { display: none }` needs overriding — the
  // same override the old toggleUpdatePopup() wrote by hand.
  const behind = updateInfo?.behind ?? 0;
  const ahead = updateInfo?.ahead ?? 0;
  const updateHtml = updateInfo && behind > 0 && (
    `<div class="update-overlay" id="update-overlay" data-testid="update-overlay"`
        + ` data-style:display="$_updateOpen ? 'block' : 'none'"`
        + ` data-on:click="$_updateOpen = false"></div>`
      + `<div class="update-popup" id="update-popup" data-testid="update-popup"`
        + ` data-style:display="$_updateOpen ? 'block' : 'none'">`
        + `<span style="color:#d29922;font-size:14px;font-weight:600">Update available</span>`
        + `<p style="color:#8b949e;margin:8px 0">${behind} new commit${behind > 1 ? 's' : ''}:</p>`
        + `<ul style="margin:4px 0 12px 20px;padding:0;color:#8b949e">`
          + updateInfo.commits!.map((commit: string) => {
            const [title = '', ...rest] = commit.split('\n');
            const body = rest.join('\n').trim();
            return (
              `<li>`
                + `<strong>${escapeHtml(title)}</strong>`
                + (body ? `<br/><span style="color:#484f58;white-space:pre-wrap">${escapeHtml(body)}</span>` : '')
              + `</li>`
            );
          }).join('')
        + `</ul>`
        + `<button class="update-btn" data-testid="install-update" style="margin-left:0" data-on:click="@post('${href('/api/install-update', {}, query)}')">INSTALL AND RESTART</button>`
        + `<p style="color:#484f58;margin:10px 0 0">Each one follows the branch it is on. Or run in the dashboard's folder:</p>`
        + `<code>./update.sh</code>`
      + `</div>`
  );

  const periodLabels: Record<string, string> = { '7d': '7 days', '30d': '30 days', '90d': '3 months', 'all': 'All time' };

  /** A section's table, its headings in the layout of the kind of row it holds. */
  const table = (sort: SortKey, rows: string[]): string => dashTable(sort, rows, query, columnLayouts);
  const prTable = (sort: 'myPrs' | 'reviewPrs', prs: DashItem[], review: boolean): string => {
    const { groups, rest } = stackGroups(prs, model.stacks, (pr) => prRow(pr, ctxFor(pr), repoColor(shortName(pr.repo)), review), columnGroups(columnLayouts.Pr).length);
    return dashTable(sort, rest, query, columnLayouts, groups, ` data-attr:data-filter="$_prFilter.${sort}"`);
  };

  return '<!DOCTYPE html>\n' + (
    `<html lang="en">`
      + `<head>`
        /* The whole of the browser's own code, and it is here in <head> so it is
            installed before anything can fail. It is the app's only frontend error
            surface (CLAUDE.md: no inline error rendering, no retry buttons) and
            does three things Datastar has no expression for: patching
            console.error, setting window.onerror, and a CAPTURE-phase listener for
            script load failures. Those fire on the element, do not bubble and
            never reach window.onerror — so without it a datastar bundle that 404s
            renders a page where every interaction is silently dead and the banner
            stays hidden. */
        + `<script src="/public/error-banner.ts"></script>`
        + `<meta charset="UTF-8"/>`
        + `<meta name="viewport" content="width=device-width, initial-scale=1.0"/>`
        + `<title>GitHub AI Dashboard - ${date}</title>`
        + `<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet"/>`
        + `<style>${PAGE_CSS}</style>`
        + hostStyle(pageHosts)
      + `</head>`
      + `<body data-signals="{_tab: ${attr(tabSignal)}, _sort: ${attr(sortSignal)}, _sortAt: 0, _prFilter: ${attr(PR_FILTER_SIGNAL)}, _fold: {${attr(foldSignals)}}, _toastAt: '', _toastText: '', _toastN: 0, _hideAsk: '', _leaving: false, _reload: false, _refreshing: false, _lost: false, _updateOpen: false, _popupOpen: false, _dialogOpen: false, _termOpen: false, _qOpen: false, _promptOpen: false, _promptFixed: localStorage.getItem('promptFixed') === 'true', _dialogFor: '', _dialogReady: false, _newClone: false, clonePath: '', _coOpen: false, _coFor: '', _coReady: false, _coBusy: false, coBranch: '', _sshOpen: false, _skillOpen: false, _skillBusy: false, _sshBusy: false, sshHost: '', _projectOpen: false, _projectBusy: false, projectName: '', projectHost: '', _scans: 0, _scanning: false, _syscall: null, _streamError: null, _termActive: '${attr(_termActive)}', _termFrozen: '${attr(_termFrozen)}', _statusAt: ${now}, _hostLoad: ${hostLoadValue(pageHosts)}}"`
        + ` data-effect="document.cookie = 'tab=' + $_tab + '; path=/; max-age=31536000; samesite=lax'; localStorage.setItem('sort', JSON.stringify($_sort)); ${attr(foldPersist)}">`
        /* Every server request the page makes on its own, and the one-line
            reactions to the things a response says that are NOT an element patch.
            One concern per element: Datastar allows a single data-init and a
            single data-effect each, and one-liners read better than one
            semicolon-joined expression.
            
            Every URL carries ${query} — under TWIN_SERVERS, the run's data
            directory. */
        + `<div hidden data-testid="new-comments" data-init="@get('${href('/api/new-comments', {}, query)}')"></div>`
        + liveStream(query, live, build)
        + columnWidthStyle(columnWidths)
        + `<div hidden data-effect="$_syscall && console.log($_syscall)"></div>`
        /* console.error is what error-banner.ts patches to raise the sticky
            banner, and a patch can change the DOM but cannot write to the console.
            So the row cell says "failed — see dev console" and this signal is what
            puts something there to see. It carried a bare 'true' once, and read
            nowhere: the instruction was a lie for as long as that lasted. */
        + ESC_CLOSES
        + `<div hidden data-effect="$_streamError && console.error($_streamError)"></div>`
        /* A dead request must be LOUD; a navigation must be SILENT.
            Datastar owns the connection and RETRIES — ten times, with doubling
            waits, about three minutes — before it says 'retries-failed'. So the
            FIRST 'retrying' is reported too — once per page ($_lost): the banner
            is sticky, and every retry of every element would otherwise add a
            line. Waiting for 'retries-failed' alone left
            a page whose server was gone looking healthy for 183 seconds.
            The $_leaving guard is the
            other half: a reload cuts every open request by definition, and firing
            the banner there is the cry-wolf that stops people reading the banner
            that matters. Both halves were paid for in real failures — without the
            first 32 rows sat at "queued…" for ten minutes over an empty console;
            without the second the banner fired on every reload and broke a
            warm-cache run. */
        + `<div hidden data-on:pagehide__window="${attr(SAVE_SCROLL)}, $_leaving = true"`
          + ` data-on:beforeunload__window="${attr(SAVE_SCROLL)}, $_leaving = true"></div>`
        + `<div hidden data-on:datastar-fetch="evt.detail.type === 'retrying' && !$_lost && !$_leaving && ($_lost = true, console.error('connection to the server lost - retrying'))"></div>`
        + `<div hidden data-on:datastar-fetch="(evt.detail.type === 'retries-failed' || evt.detail.type === 'error') && !$_leaving && console.error('request failed (' + (evt.detail.argsRaw?.status ?? 'connection lost') + ') - reload the page')"></div>`
        /* The server's two "it worked" answers that are not an element patch: a
            toast clears itself 1.5s after it is shown, and a saved period reloads
            the page. Both are driven by the RESPONSE, never chained on the request:
            an @post resolves after a failure too. */
        + `<div hidden data-effect="$_toastN && (clearTimeout(el.toastTimer), el.toastTimer = setTimeout(() => $_toastAt = '', 1500))"></div>`
        + `<div hidden data-effect="$_reload && location.reload()"></div>`
        /* Restores the open tab's scroll position, as switching tabs already does.
            It is saved on every tab switch and on leaving the page (above). */
        + `<div hidden data-init="scrollTo(0, +sessionStorage.getItem('scrollY.' + $_tab) || 0)"></div>`
        + popupHost()
        + dialogHost()
        + checkoutDialogHost()
        + terminalHost()
        + answerDialogHost()
        + promptHost()
        + columnsMenuHost() + columnsMenuReopen(query)
        + sshDialog(sshHosts, query)
        + newProjectDialog(sshHosts, query)
        + skillDialogHost()
        + (updateHtml || '')
        /* One bar: the name, the tabs with their counts, and on the right what the
            page is doing and the buttons for the whole page. Its parts are flex
            items, so no gap between two of them is written out. */
        + `<div class="sticky-header">`
          + `<header class="app-bar" data-testid="app-bar">`
            + `<span class="brand"><b class="brand-mark"></b>AI Dashboard</span>`
            + `<div class="nav-tabs" role="tablist" data-testid="nav-tabs">`
              + navTab('prs', `Pull requests <span class="tab-count">${myPRs.length + reviewPRs.length}</span>`, openTab === 'prs')
              + navTab('issues', 'Issues', openTab === 'issues')
              + correspondence.tab
              + navTab('checkouts', `Checkouts ${checkoutsCount(checkouts.length)}`, openTab === 'checkouts')
              + pluginTabs.map((held) => pluginNavTab(held, openTab === pluginTabName(held.plugin))).join('')
            + `</div>`
            + `<div class="app-bar-right">`
              + (behind > 0 ? `<button class="update-btn" data-testid="update-btn" data-on:click="$_updateOpen = true">UPDATE AVAILABLE</button>` : '')
              + (ahead > 0 ? `<button class="push-btn">${ahead} unpushed commit${ahead > 1 ? 's' : ''} — push!</button>` : '')
              + `<span id="scan-status" class="scan-status" data-testid="scan-status" data-show="$_scanning" style="display:none">`
                + `<span class="scan-spinner"></span> scanning local repos…`
              + `</span>`
              + `<span class="updated-at" data-testid="updated-at" title="The lists were read from GitHub on ${attr(date)}">Updated ${escapeHtml(date.slice(11) || date)}</span>`
              + navFocus(attention.focus)
              + attentionView(attention, query, artifactsOrigin)
              /* Everything from GitHub again, the newest rows first. The answers
                  come over the page's stream, row by row: nothing is redrawn whole. */
              + `<button class="refresh-all" data-testid="refresh-all" title="Ask GitHub for everything again, newest first. Rows update as their answers arrive."`
                + ` data-indicator="_refreshing" data-attr:disabled="$_refreshing" data-text="$_refreshing ? '↻ Refreshing…' : '↻ Refresh'"`
                + ` data-on:click="$_refreshing || @post('${href('/api/refresh', {}, query)}')">↻ Refresh</button>`
            + `</div>`
          + `</header>`
          + skillBar(skillHosts, query)
        + `</div>`
        + agentSetupOffer(agentSetup, query)
        + `<div class="fold-controls" data-testid="fold-controls">`
          /* @setAll's filter is a regex over dotted signal paths, so folding the
              sections of whichever tab is open is a filter, not a list — and it
              cannot go stale when a section is added. '${$_tab}' is a TEMPLATE
              LITERAL evaluated in the browser, not a server interpolation.
              
              The two anchors MUST NOT have whitespace between them. They are
              inline, so a newline + indent collapses to one rendered space and
              shifts "Unfold all" a few px right of where control puts it — 181
              diff pixels, and the only red region in the visreg comparison.
              Line-break INSIDE the tag, never between the tags. */
          + `<a data-testid="fold-all" data-on:click="@setAll(true, {include: \`^_fold[.]\${$_tab}[.]\`})">Fold all</a>`
          + `<a data-testid="unfold-all" data-on:click="@setAll(false, {include: \`^_fold[.]\${$_tab}[.]\`})">Unfold all</a>`
        + `</div>`
        + tabPanel('prs', `<h1 class="section-heading">Pull Requests</h1>`
          + prSectionHeading('myPrs', 'My open PRs', myPRs.length)
          + prTable('myPrs', myPRs, false)
          + prSectionHeading('reviewPrs', 'PRs waiting for my review', reviewPRs.length)
          + prTable('reviewPrs', reviewPRs, true))
        + tabPanel('issues', `<h1 class="section-heading">Issues</h1>`
          + sectionHeading('issues', 'assignedIssues', `Issues Assigned to Me (${assignedIssues.length})`)
          + table('assignedIssues', assignedIssues.map((issue) => issueRow(issue, ctxFor(issue), repoColor(shortName(issue.repo)))))
          + sectionHeading('issues', 'createdIssues', `Issues I Created (${createdIssues.length})`)
          + table('createdIssues', createdIssues.map((issue) => issueRow(issue, ctxFor(issue), repoColor(shortName(issue.repo))))))
        + tabPanel('correspondence', `<h1 class="section-heading">`
            + `Correspondence `
            + `<select class="period-select" data-testid="period-select"`
              + ` data-on:change="@post(\`${href('/api/period', {}, query)}&period=\${evt.target.value}\`)">`
              + ['7d', '30d', '90d', 'all'].map((value) => `<option value="${attr(value)}"${attrs({ selected: value === period })}>${periodLabels[value] || ''}</option>`).join('')
            + `</select>`
          + `</h1>`
          + correspondence.archiveInfo
          + correspondence.unimportantInfo
          + correspondence.sections.map((section) => `${section}<hr class="subdivider"/>`).join(''))
        + tabPanel('checkouts', checkoutsPanel({ checkouts, artifacts, artifactsOrigin, sshHosts, repoColors, vscode, query, columnLayouts }))
        + pluginTabs.map((held) => pluginPanel(held, now, query, openTab === pluginTabName(held.plugin))).join('')
        + `<p class="footer">Generated ${date}`
          + ` · <a href="https://github.com/Romex91/github-ai-dashboard/issues/new?template=bug_report.md" target="_blank">file an issue</a>`
          + ` · <a href="https://github.com/Romex91/github-ai-dashboard/issues/new?template=feature_request.md" target="_blank">request a feature</a></p>`
        /* Deferred, so it runs once the document is parsed and every data-*
            attribute above is already in the DOM. Vendored rather than CDN-loaded:
            the A/B containers have no guaranteed egress, and it is the only file
            besides error-banner.ts that the browser loads at all. */
        + `<script type="module" src="/public/vendor/datastar-1.0.3.js"></script>`
        /* Defines the tmux-term element the terminals dialog is made of. Small:
            it fetches xterm.js itself, the first time a terminal is shown. */
        + `<script defer src="/public/terminal.ts"></script>`
      + `</body>`
    + `</html>`
  );
}

const PAGE_CSS = `
        body {
            font-family: 'JetBrains Mono', monospace;
            font-size: 12px;
            margin: 0;
            padding: 10px;
            background-color: #0d1117;
            color: #c9d1d9;
        }
        h1 { font-size: 22px; margin: 0 0 16px 0; color: #58a6ff; }
        h1.section-heading { font-size: 28px; margin: 36px 0 12px 0; color: #58a6ff; border-bottom: 2px solid #58a6ff; padding-bottom: 10px; text-transform: uppercase; }
        h2 { font-size: 18px; margin: 24px 0 8px 0; color: #58a6ff; cursor: pointer; user-select: none; }
        table { width: 100%; border-collapse: collapse; margin-bottom: 0; table-layout: fixed; }
        hr.subdivider { border: none; border-top: 1px solid #58a6ff; margin: 4px 0 20px 0; }
        h2::before { content: '▼ '; font-size: 11px; }
        h2.folded::before { content: '▶ '; font-size: 11px; }
        h2.folded + table { display: none; }
        .fold-controls { margin: 10px 0 0; font: 12px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
        .fold-controls a { color: #6e7681; cursor: pointer; margin-right: 12px; }
        .fold-controls a:hover { color: #e6edf3; text-decoration: none; }
        th, td { padding: 4px 8px; text-align: left; border-bottom: 1px solid #21262d; vertical-align: top; word-wrap: break-word; overflow-wrap: break-word; }
        th { font-weight: 600; color: #8b949e; font-size: 11px; text-transform: uppercase; }
        tr:hover { background-color: #161b22; }
        a { color: #58a6ff; text-decoration: none; }
        a:hover { text-decoration: underline; }
${ROW_CSS}
        .ci-col { font-size: 11px; vertical-align: top; }
        .repo-col { font-weight: 500; width: 5%; }
        .title-col { width: 18%; }
        .path-col { width: 14%; font-size: 11px; color: #8b949e; overflow-wrap: anywhere; }
        .status-col { font-size: 11px; width: 37%; position: relative; }
        .branch-col { font-size: 11px; width: 24%; position: relative; }
        .ci-col { width: 8%; }
        .days-col { text-align: right; width: 4%; }
        .footer { color: #484f58; font-size: 11px; margin-top: 20px; }


        .update-btn { background: none; border: 1px solid #d29922; color: #d29922; padding: 2px 8px; border-radius: 3px; font-family: inherit; font-size: 11px; cursor: pointer; margin-left: 12px; }
        .update-btn:hover { background: #d29922; color: #0d1117; }
        .push-btn { background: none; border: 1px solid #f85149; color: #f85149; padding: 2px 8px; border-radius: 3px; font-family: inherit; font-size: 11px; cursor: pointer; margin-left: 12px; }
        .push-btn:hover { background: #f85149; color: #0d1117; }
        .update-popup { display: none; position: fixed; top: 50%; left: 50%; transform: translate(-50%,-50%); background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 20px; z-index: 200; max-width: 600px; width: 90%; max-height: 80vh; overflow-y: auto; font-size: 12px; }
        .update-popup code { background: #21262d; padding: 2px 6px; border-radius: 3px; color: #c9d1d9; display: block; margin-top: 8px; }
        .update-overlay { display: none; position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.5); z-index: 199; }
        .period-select { background: #21262d; color: #c9d1d9; border: 1px solid #30363d; border-radius: 3px; padding: 2px 6px; font-family: inherit; font-size: 12px; margin-left: 8px; cursor: pointer; }
        .period-select:hover { border-color: #58a6ff; }
        .scan-spinner { display: inline-block; width: 8px; height: 8px; border: 1px solid #8b949e; border-right-color: transparent; border-radius: 50%; animation: scan-spin 0.7s linear infinite; vertical-align: middle; }
        @keyframes scan-spin { to { transform: rotate(360deg); } }
        /* The app bar runs the page's full width, over the body's padding. */
        .sticky-header { position: sticky; top: 0; z-index: 100; background: #0d1117; padding-bottom: 0; margin: -10px -10px 0; }
        .app-bar { min-height: 52px; display: flex; flex-wrap: wrap; align-items: stretch; column-gap: 24px; padding: 0 20px; background: #151b23; border-bottom: 1px solid #262f3b;
            font: 13px/1.4 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Inter, system-ui, sans-serif; }
        .brand { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 15px; color: #e6edf3; white-space: nowrap; }
        .brand-mark { width: 20px; height: 20px; border-radius: 6px; background: linear-gradient(135deg, #4493f8, #a371f7); }
        .nav-tabs { display: flex; gap: 2px; min-width: 0; height: 52px; overflow-x: auto; scrollbar-width: none; }
        .nav-tab { display: flex; align-items: center; gap: 7px; color: #8b949e; text-decoration: none; padding: 0 12px; font-weight: 500; font-size: 13.5px; border-bottom: 2px solid transparent; cursor: pointer; white-space: nowrap; }
        .nav-tab:hover { color: #e6edf3; }
        .nav-tab.active { color: #e6edf3; border-bottom-color: #4493f8; }
        .tab-count { font-size: 11.5px; padding: 1px 7px; border-radius: 10px; background: #1c2430; color: #8b949e; }
        .app-bar-right { margin-left: auto; min-height: 52px; display: flex; flex-wrap: wrap; align-items: center; gap: 10px; color: #6e7681; font-size: 12.5px; white-space: nowrap; }
        /* The dialogs the bar's buttons open are not the bar: they keep the page's own text. */
        .app-bar :is(.focus-dialog, .term-attn-panel) { white-space: normal; color: #c9d1d9; font: 12px/1.5 'JetBrains Mono', monospace; text-align: left; }
        .app-bar-right .update-btn, .app-bar-right .push-btn { margin-left: 0; }
        .scan-status { color: #8b949e; }
        .refresh-all, .app-bar .term-focus { height: 30px; padding: 0 12px; border-radius: 7px; border: 1px solid #262f3b; background: #1c2430; color: #e6edf3; font: inherit; font-size: 13px; cursor: pointer; }
        .refresh-all:hover { border-color: #3a4554; }
        .refresh-all[disabled] { color: #8b949e; cursor: default; }
        .app-bar .term-focus { background: none; border-color: transparent; color: #8b949e; }
        .app-bar .term-focus:hover { color: #e6edf3; }
        .app-bar .term-focus::first-letter { text-transform: uppercase; }
        /* The "require action" button sits in the bar, before Refresh. */
        .app-bar .term-attn-wrap { position: relative; font-size: 12px; font-weight: normal; line-height: normal; }
        .nav-focus { display: flex; align-items: center; }
        .footer a { color: #484f58; }
        .footer a:hover { color: #58a6ff; }
        /* The Pull Requests tab: a card table in the app's sans face, branch and numbers in mono. */
        #tab-prs { font: 13px/1.45 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Inter, system-ui, sans-serif; }
        #tab-prs .branch-name, #tab-prs .pr-num, #tab-prs .clone-badge { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 11.5px; }
        #tab-prs h1.section-heading { display: none; }
        #tab-prs h2 { font-size: 15px; font-weight: 600; color: #e6edf3; margin: 18px 0 10px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
        #tab-prs h2 > span:first-child { white-space: nowrap; }
        #tab-prs h2::before { content: none; }
        #tab-prs .section-count { color: #8b949e; font-weight: 500; }
        .filter-chips { display: flex; flex-wrap: wrap; gap: 6px; }
        .filter-chip { white-space: nowrap; }
        .filter-chip { font-size: 12.5px; font-weight: 400; padding: 3px 10px; border-radius: 999px; border: 1px solid #262f3b; color: #8b949e; cursor: pointer; }
        .filter-chip:hover { color: #e6edf3; border-color: #3a4554; }
        .filter-chip.on { background: #1c2430; color: #e6edf3; border-color: #3a4554; }
        .filter-chip em { font-style: normal; color: #6e7681; margin-left: 4px; }
        .section-fold { margin-left: auto; font-size: 13px; font-weight: 400; color: #8b949e; }
        .section-fold:hover { color: #e6edf3; }
        ${PR_FILTER_CSS}
        /* A stack's title says nothing while a filter picks rows out of it. */
        #tab-prs table[data-filter]:not([data-filter=""]) tr.stack-title { display: none; }
        #tab-prs hr.subdivider { border: 0; margin: 0 0 18px; }
        #tab-prs table { border-collapse: separate; border-spacing: 0; background: #151b23; border: 1px solid #262f3b; border-radius: 10px; overflow: hidden; }
        #tab-prs th { font-size: 12px; font-weight: 500; text-transform: none; color: #6e7681; padding: 9px 12px; border-bottom: 1px solid #262f3b; }
        #tab-prs td { padding: 10px 12px; border-bottom: 1px solid #262f3b; }
        #tab-prs tbody:last-child tr:last-child td { border-bottom: 0; }
        #tab-prs tbody tr:hover { background: #1c2430; }
        /* A stack's line down its left: a <tbody> border is not drawn in a table whose borders are separate. */
        #tab-prs tbody.stack > tr > td:first-child { box-shadow: inset 2px 0 #8957e5; }
        #tab-prs a.pr-title { color: #e6edf3; font-weight: 600; font-size: 13.5px; }
        #tab-prs a.pr-title:hover { color: #58a6ff; }
        #tab-prs .repo-col { color: #8b949e; font-weight: 400; font-size: 12px; }
        #tab-prs .branch-col { color: #6e7681; }
        /* The AI's words are the summary, quiet beside the chip that carries the colour. */
        #tab-prs td.status-col, #tab-prs td.status-col.status-good, #tab-prs td.status-col.status-bad { color: #c9d1d9; font-size: 13px; }
        #tab-prs .status-text.loading { color: #8b949e; }
        /* A row's buttons and its prompt tools show while the row is pointed at, or holds the focus. Faded, not
           removed: they keep their place, and anything that clicks them still can. */
        #tab-prs tr[data-testid="pr-row"] .row-actions-break { display: none; }
        /* Room on the right of the summary, so the buttons that appear there cover none of its words. */
        #tab-prs tr[data-testid="pr-row"] > td.status-col:has(.row-actions :is(.action-btn, .inline-action)) { padding-right: 120px; }
        #tab-prs tr[data-testid="pr-row"] .row-actions { position: absolute; bottom: 6px; right: 8px; padding: 2px 0 2px 10px; background: #1c2430; white-space: nowrap; }
        #tab-prs tr[data-testid="pr-row"] .row-actions:not(:has(.action-btn, .inline-action)) { display: none; }
        #tab-prs tr[data-testid="pr-row"] :is(.row-actions, .prompt-tools) { opacity: 0; transition: opacity .12s; }
        #tab-prs tr[data-testid="pr-row"]:is(:hover, :focus-within) :is(.row-actions, .prompt-tools) { opacity: 1; }
        #tab-prs .row-actions .action-btn, #tab-prs .row-actions .inline-action { font: 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; padding: 6px 10px; border-radius: 6px; text-transform: capitalize; }
        #tab-prs .row-actions .action-btn-accent { color: #e6edf3; background: #0d1117; border-color: #30363d; }
        #tab-prs .row-actions .action-btn-accent:hover { border-color: #8b949e; background: #161b22; }
        /* A narrow window: each row stacks, its chip, then the pull request, then the summary, CI and age on a line. */
        @media (max-width: 900px) {
            #tab-prs tr[data-testid="pr-row"] { border-bottom: 1px solid #262f3b; }
            #tab-prs tr[data-testid="pr-row"] > td { width: auto; border-bottom: 0; }
            #tab-prs tr[data-testid="pr-row"] > td:is(.title-col, .status-col) { width: 100%; }
        }
        @media (hover: none), (max-width: 900px) {
            #tab-prs tr[data-testid="pr-row"] .row-actions { position: static; background: none; padding: 0; }
            #tab-prs tr[data-testid="pr-row"] .row-actions-break { display: inline; }
            #tab-prs tr[data-testid="pr-row"] > td.status-col { padding-right: 12px; }
            #tab-prs tr[data-testid="pr-row"] :is(.row-actions, .prompt-tools) { opacity: 1; }
        }
        #tab-prs .ci-col { text-align: center; font-size: 12px; }
        #tab-prs .days-col { text-align: left; font-size: 12.5px; white-space: nowrap; }
        table.cw-myPrs th.state-col, table.cw-reviewPrs th.state-col { width: 10%; }
        table.cw-myPrs th.title-col, table.cw-reviewPrs th.title-col { width: 38%; }
        table.cw-myPrs th.status-col, table.cw-reviewPrs th.status-col { width: 38%; }
        table.cw-myPrs th.ci-col, table.cw-reviewPrs th.ci-col { width: 7%; }
        table.cw-myPrs th.days-col, table.cw-reviewPrs th.days-col { width: 7%; }
        .tab-panel { display: none; }
        .tab-panel.active { display: block; }${SKILLS_CSS}${PROMPT_CSS}${COLUMNS_MENU_CSS}
        .action-btn-archive { color: #f85149; border-color: #f85149; position: relative; }
        .action-btn-archive.action-btn-disabled { color: #484f58; border-color: #484f58; cursor: default; pointer-events: none; }
        .action-btn-archive:hover { color: #ff7b72; border-color: #ff7b72; background: #2d1b1b; }
        #archive-info { color: #8b949e; font-size: 11px; margin: 4px 0 12px 0; }
        #archive-info a { color: #58a6ff; cursor: pointer; }
        #archive-overlay { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.5); z-index: 199; }
        #archive-popup { position: fixed; top: 50%; left: 50%; transform: translate(-50%,-50%); background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 20px; z-index: 200; max-width: 600px; width: 90%; max-height: 80vh; overflow-y: auto; font-size: 12px; }
        #archive-popup .archive-item { display: flex; justify-content: space-between; align-items: center; padding: 6px 0; border-bottom: 1px solid #21262d; }
        #archive-popup .archive-item a { color: #58a6ff; word-break: break-all; }
        #archive-popup .unarchive-btn { cursor: pointer; color: #3fb950; background: #1a2b1a; border: 1px solid #3fb950; border-radius: 3px; padding: 2px 8px; font-family: inherit; font-size: 11px; margin-left: 8px; white-space: nowrap; }
        #archive-popup .unarchive-btn:hover { color: #56d364; border-color: #56d364; background: #223d22; }
${DIALOG_CSS}${CHECKOUT_ACTIONS_CSS}
${TERMINAL_CSS}
${ARTIFACT_CSS}
${SSH_CSS}${NEW_PROJECT_CSS}${AGENT_SETUP_CSS}
    `;
