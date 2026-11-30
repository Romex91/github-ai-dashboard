import { escapeHtml, daysClass, todayStr } from '../lib/helpers.ts';
import type { DashItem, DashboardModel, Ide, PromptDoc, Section, SshHost, TriageState, UpdateInfo } from '../../shared/types.ts';
import type { RepoColorMap } from '../lib/repo-colors.ts';
import { popupHost } from './correspondence-view.ts';
import { dialogHost, DIALOG_CSS } from './repo-picker-view.ts';
import { terminalHost, TERMINAL_CSS } from './terminal-view.ts';
import { sshBar, sshDialog, SSH_CSS } from './ssh-view.ts';
import { settingsPanel, SETTINGS_CSS } from './settings-view.ts';
import {
  stateBadge, cloneChips, branchName, navTab, rowAttrs, daysCell, href, ctxFor as rowCtx,
  branchCell, ciCell, sectionHeading, correspondenceSection,
  statusCell, correspondenceRow, infoLine, checkoutTitleCell, rowActions,
  type CorrespondenceCtx, type RowCtx, SAVE_SCROLL, cloneBadgeSlot } from './row-render.ts';

/** Everything the page is rendered from: plain data the service built. Nothing here asks for more. */
export interface PageView {
  model: DashboardModel;
  checkouts: DashItem[];
  triage: TriageState;
  period: string;
  updateInfo: UpdateInfo | null;
  repoColors: RepoColorMap;
  ides: Ide[];
  /** The ssh hosts this page can connect to, and what the connected ones hold. */
  sshHosts: SshHost[];
  /** Every editable prompt with its history, for the Settings tab. */
  prompts: PromptDoc[];
  /** `test_run_id=<run>`, or '' — see pageQuery() in row-render.ts. */
  query: string;
}

/** Render the whole page. */
export function buildDashboardHtml({ model, checkouts, triage, period, updateInfo, repoColors, ides, sshHosts, prompts, query }: PageView): string {
  const date = todayStr(model.fetchedAt);
  const inSection = (items: DashItem[], section: Section) => items.filter((item) => item.section === section);
  const myPRs = inSection(model.prs, 'mine');
  const reviewPRs = inSection(model.prs, 'review');
  const assignedIssues = inSection(model.issues, 'assigned-issue');
  const createdIssues = inSection(model.issues, 'created-issue');
  const mentionedPRs = inSection(model.correspondence, 'mentioned');
  const commentedPRs = inSection(model.correspondence, 'commented-pr');
  const mentionedIssues = inSection(model.correspondence, 'mentioned-issue');
  const commentedIssues = inSection(model.correspondence, 'commented-issue');
  const ghUsername = model.username;
  const checkoutItems = checkouts;
  const archivedSet = new Set(Object.keys(triage.archived));
  const autoUnarchivedSet = new Set(triage.autoUnarchived);
  const unimportantSet = new Set(Object.keys(triage.unimportant));
  const markedImportantSet = new Set(triage.markedImportant);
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
    correspondence: ['mentionedPrs', 'commentedPrs', 'mentionedIssues', 'commentedIssues'],
    checkouts: ['repos'],
    settings: [],
  };
  const TABS = Object.keys(sections);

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
  const foldPersist = 'Object.entries($_fold).forEach(([t, m]) => Object.entries(m)'
    + ".forEach(([k, v]) => localStorage.setItem(`fold.${t}.${k}`, v)))";

  // A tab renamed or dropped in a past version comes back out of storage as a
  // name no panel matches, and the page renders with NO tab selected. Validating
  // against the list the server just rendered cannot drift from what shipped.
  // SINGLE quotes, not JSON.stringify. The expression is embedded in a
  // double-quoted HTML attribute, so a double quote inside it CLOSES the
  // attribute: `data-signals="{tab: ["` was all the browser ever saw, Datastar
  // failed to compile it with "Unexpected token ')'", and every signal on the
  // page — tabs, folds, toasts, the dialogs — silently never existed.
  const tabList = `[${TABS.map((tab) => `'${tab}'`).join(', ')}]`;
  const tabSignal = `${tabList}.find(t => t === localStorage.getItem('tab')) ?? 'prs'`;

  const foldHeading = (tab: string, key: string, label: string): string => sectionHeading(tab, key, label);

  // aria-labelledby is the other half of the tab's aria-controls: the tab names
  // its panel, the panel names its tab. Without it a screen reader lands in the
  // panel with no idea which tab produced it.
  const tabPanel = (tab: string): string =>
    `<div id="tab-${tab}" class="tab-panel${tab === 'prs' ? ' active' : ''}" role="tabpanel"
          aria-labelledby="nav-tab-${tab}"
          data-testid="tab-panel-${tab}" data-class:active="$_tab === '${tab}'">`;

  // The SAME slot the routes compute for a row (a hash of its key), so a patch
  // lands on the cell the page painted. A position here and a hash there put
  // every patch on an id that did not exist, and nothing anywhere said so.
  const ctxFor = (item: DashItem): RowCtx => rowCtx(item, query, ides);

  // Branch and CI, rendered finished when the row already has its verdict — the
  // old dashboard fills both by patching once its stream answers, so a judged
  // row has to paint that same end state. A `status-loading` placeholder left
  // here is a visible diff AND a hang: settleAi waits for it to clear.
  function prefetchedBranch(item: DashItem, i: number): string {
    if (!item.ai) return branchCell(i, 'queued...', true);
    return branchCell(i, branchName(i, item.ai.branch));
  }

  function prefetchedCi(item: DashItem, i: number): string {
    if (!item.ai) return ciCell(i, null, true);
    return ciCell(i, item.ai.failing);
  }

  function prRow(pr: DashItem, includeAuthor: boolean, includeState: boolean): string {
    const ctx = ctxFor(pr);
    const i = ctx.i;
    const repoShort = shortName(pr.repo);
    const authorSpan = includeAuthor ? ` <span class="author">@${escapeHtml(pr.author ?? '')}</span>` : '';
    const stateSpan = includeState ? stateBadge(pr.state) : '';
    const color = repoColor(repoShort);
    return `            <tr data-testid="pr-row"${rowAttrs(ctx)}>
                <td class="repo-col" style="color:${color}" data-testid="repo">${escapeHtml(repoShort)}</td>
                <td class="title-col" id="title-${i}" data-testid="title">
                    <a href="${escapeHtml(pr.html_url)}">#${pr.number} ${escapeHtml(pr.title)}</a>
                    ${authorSpan}${stateSpan}${cloneBadgeSlot(i)}
                </td>
                ${prefetchedBranch(pr, i)}
                ${statusCell(pr, ctx)}
                ${prefetchedCi(pr, i)}
                <td class="days-col days-${daysClass(pr.days)}" data-testid="days">${pr.days}d</td>
            </tr>`;
  }

  function issueRow(issue: DashItem): string {
    const ctx = ctxFor(issue);
    const repoShort = shortName(issue.repo);
    const color = repoColor(repoShort);
    return `            <tr data-testid="issue-row"${rowAttrs(ctx)}>
                <td class="repo-col" style="color:${color}" data-testid="repo">${escapeHtml(repoShort)}</td>
                <td class="title-col" colspan="2" data-testid="title">
                    <a href="${escapeHtml(issue.html_url)}">#${issue.number} ${escapeHtml(issue.title)}</a>
                </td>
                ${statusCell(issue, ctx)}
                <td class="ci-col" data-testid="ci"></td>
                <td class="days-col days-${daysClass(issue.days)}" data-testid="days">${issue.days}d</td>
            </tr>`;
  }

  let updateHtml = '';
  if (updateInfo && updateInfo.behind) {
    const commitItems = updateInfo.commits!.map((commit: string) => {
      const lines = commit.split('\n');
      const title = lines[0] ?? '';
      const body = lines.slice(1).join('\n').trim();
      return `<li>
            <strong>${escapeHtml(title)}</strong>
            ${body ? `<br><span style="color:#484f58;white-space:pre-wrap">${escapeHtml(body)}</span>` : ''}
        </li>`;
    }).join('');
    // `display` is an inline style rather than a class because that is what the
    // stylesheet's `.update-popup { display: none }` needs overriding — the
    // same override the old toggleUpdatePopup() wrote by hand.
    updateHtml = `<div class="update-overlay" id="update-overlay" data-testid="update-overlay"
         data-style:display="$_updateOpen ? 'block' : 'none'"
         data-on:click="$_updateOpen = false"></div>
    <div class="update-popup" id="update-popup" data-testid="update-popup"
         data-style:display="$_updateOpen ? 'block' : 'none'">
        <span style="color:#d29922;font-size:14px;font-weight:600">Update available</span>
        <p style="color:#8b949e;margin:8px 0">${updateInfo.behind} new commit${updateInfo.behind > 1 ? 's' : ''}:</p>
        <ul style="margin:4px 0 12px 20px;padding:0;color:#8b949e">${commitItems}</ul>
        <span style="color:#c9d1d9">Run in the dashboard's folder:</span>
        <code>./update.sh</code>
    </div>`;
  }

  function checkoutRow(item: DashItem): string {
    const ctx = ctxFor(item);
    const i = ctx.i;
    const repoShort = shortName(item.repo);
    const color = repoColor(repoShort);
    const pathAttr = escapeHtml(item._checkoutPath ?? '').replace(/"/g, '&quot;');
    // The clean/dirty and ahead/behind chips. A judged row shows the branch as
    // the AI pass compared it with GitHub; one not yet judged, the local view.
    const chips = cloneChips({
      dirty: item._checkoutDirty,
      changedCount: item._checkoutChangedFiles,
      divergeStatus: item.ai?.divergeStatus ?? item._checkoutDivergeStatus,
    });
    const skipAI = item._checkoutSkipAI;
    // No lazy-load trigger on a skipAI row: it is on a default branch, so the
    // verdict would be "no PR" and the cell already says so.
    return `            <tr data-path="${pathAttr}" data-testid="checkout-row"${skipAI ? '' : rowAttrs(ctx)}>
                <td class="repo-col" style="color:${color}" data-testid="repo">${escapeHtml(repoShort)}</td>
                ${checkoutTitleCell(i, item)}
                <td class="branch-col" id="branch-${i}" data-testid="branch">${branchName(i, item._checkoutBranch ?? '(detached)')}${chips}</td>
                ${skipAI
                  ? `<td class="status-col" id="status-${i}" style="font-size:11px;color:#484f58" data-testid="status">no PR<br><span id="inline-actions-${i}" data-testid="inline-actions">${rowActions(item, ctx)}</span></td>`
                  : statusCell(item, ctx)}
                ${ciCell(i, item.ai?.failing ?? [])}
                ${daysCell(i, item._checkoutPRDiscovered ? item.days : undefined)}
            </tr>`;
  }

  const periodLabels: Record<string, string> = { '7d': '7 days', '30d': '30 days', '90d': '3 months', 'all': 'All time' };
  const periodOptions = ['7d', '30d', '90d', 'all'].map(value =>
    `<option value="${value}"${value === period ? ' selected' : ''}>${periodLabels[value]}</option>`
  ).join('');

  // Everything a correspondence row needs beyond the item itself. Built once
  // and handed to the shared renderer, which the ARCHIVE endpoint also calls to
  // re-render a section after a row flips its hidden state.
  const corrCtx: CorrespondenceCtx = {
    repoColor,
    archived: archivedSet,
    unimportant: unimportantSet,
    markedImportant: markedImportantSet,
    autoUnarchived: autoUnarchivedSet,
  };

  const myRows = myPRs.map((pr: DashItem) => prRow(pr, false, false)).join('\n');
  const reviewRows = reviewPRs.map((pr: DashItem) => prRow(pr, true, false)).join('\n');
  const assignedIssueRows = assignedIssues.map(issueRow).join('\n');
  const createdIssueRows = createdIssues.map(issueRow).join('\n');
  const mentionedPRRows = mentionedPRs.map((pr: DashItem) => correspondenceRow(pr, ctxFor(pr), { includeAuthor: true, includeState: true }, corrCtx)).join('\n');
  const commentedPRRows = commentedPRs.map((pr: DashItem) => correspondenceRow(pr, ctxFor(pr), { includeAuthor: true, includeState: true }, corrCtx)).join('\n');
  const mentionedIssueRows = mentionedIssues.map((i: DashItem) => correspondenceRow(i, ctxFor(i), { includeAuthor: false, includeState: false }, corrCtx)).join('\n');
  const commentedIssueRows = commentedIssues.map((i: DashItem) => correspondenceRow(i, ctxFor(i), { includeAuthor: false, includeState: false }, corrCtx)).join('\n');
  const checkoutRows = (checkoutItems || []).map(checkoutRow).join('\n');

  const hiddenSet = new Set([...archivedSet, ...unimportantSet]);
  const visibleMentionedPRs = mentionedPRs.filter((pr: DashItem) => !hiddenSet.has(pr.html_url)).length;
  const visibleCommentedPRs = commentedPRs.filter((pr: DashItem) => !hiddenSet.has(pr.html_url)).length;
  const visibleMentionedIssues = mentionedIssues.filter((issue: DashItem) => !hiddenSet.has(issue.html_url)).length;
  const visibleCommentedIssues = commentedIssues.filter((issue: DashItem) => !hiddenSet.has(issue.html_url)).length;
  const totalCorrespondence = visibleMentionedPRs + visibleCommentedPRs + visibleMentionedIssues + visibleCommentedIssues;

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <!-- The whole of the browser's own code, and it is here in <head> so it is
         installed before anything can fail. It is the app's only frontend error
         surface (CLAUDE.md: no inline error rendering, no retry buttons) and
         does three things Datastar has no expression for: patching
         console.error, setting window.onerror, and a CAPTURE-phase listener for
         script load failures. Those fire on the element, do not bubble and
         never reach window.onerror — so without it a datastar bundle that 404s
         renders a page where every interaction is silently dead and the banner
         stays hidden. -->
    <script src="/public/error-banner.ts"></script>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>GitHub AI Dashboard - ${date}</title>
    <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
    <style>
        body {
            font-family: 'JetBrains Mono', monospace;
            font-size: 12px;
            max-width: 1600px;
            margin: 0 auto;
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
        .fold-controls { margin: 8px 0; font-size: 11px; }
        .fold-controls a { color: #58a6ff; cursor: pointer; margin-right: 12px; }
        th, td { padding: 4px 8px; text-align: left; border-bottom: 1px solid #21262d; vertical-align: top; word-wrap: break-word; overflow-wrap: break-word; }
        th { font-weight: 600; color: #8b949e; font-size: 11px; text-transform: uppercase; }
        tr:hover { background-color: #161b22; }
        a { color: #58a6ff; text-decoration: none; }
        a:hover { text-decoration: underline; }
        .status-good { color: #3fb950; }
        .status-warning { color: #d29922; }
        .status-bad { color: #f85149; }
        .days-good { color: #3fb950; }
        .days-warning { color: #d29922; }
        .days-bad { color: #f85149; }
        .ci-col { font-size: 11px; vertical-align: top; }
        .ci-link { color: #f85149; font-size: 11px; }
        .repo-col { font-weight: 500; width: 5%; }
        .author { color: #8b949e; font-size: 11px; }
        .title-col { width: 18%; }
        .status-col { font-size: 11px; width: 37%; position: relative; }
        .branch-col { font-size: 11px; width: 24%; position: relative; }
        .branch-name { cursor: pointer; color: #8b949e; }
        .branch-name:hover { color: #58a6ff; }
        .copy-toast { position: absolute; bottom: 100%; left: 0; background: #1a3a1a; border: 1px solid #3fb950; border-radius: 4px; padding: 2px 8px; color: #3fb950; font-size: 11px; white-space: nowrap; z-index: 10; margin-bottom: 4px; pointer-events: none; }
        .ci-col { width: 8%; }
        .days-col { text-align: right; width: 4%; }
        .footer { color: #484f58; font-size: 11px; margin-top: 20px; }
        .header-links { font-size: 11px; font-weight: 400; color: #484f58; margin-left: 12px; }
        .header-links a { color: #484f58; text-decoration: none; }
        .header-links a:hover { color: #58a6ff; }

        .chip { font-size: 10px; border: 1px solid; border-radius: 3px; padding: 1px 5px; margin-left: 6px; display: inline-block; }
        .status-text { white-space: pre-wrap; }
        .status-text.loading { color: #d29922; }
        .copy-prompt { cursor: pointer; color: #8b949e; font-size: 10px; position: relative; padding: 2px 8px; margin-right: 6px; font-family: inherit; display: inline-block; }
        .copy-prompt:hover { color: #c9d1d9; border-color: #8b949e; }
        .action-btn { cursor: pointer; color: #8b949e; font-size: 10px; margin-right: 6px; background: #21262d; border: 1px solid #30363d; border-radius: 3px; padding: 2px 8px; font-family: inherit; display: inline-block; }
        .action-btn:hover { color: #c9d1d9; border-color: #8b949e; }
        .action-btn-accent { color: #58a6ff; border-color: #58a6ff; }
        .action-btn-accent:hover { color: #79c0ff; border-color: #79c0ff; background: #1a2233; }
        .inline-action { cursor: pointer; color: #3fb950; font-size: 10px; margin-right: 6px; background: #1a2b1a; border: 1px solid #3fb950; border-radius: 3px; padding: 2px 8px; font-family: inherit; display: inline-block; }
        .inline-action:hover { color: #56d364; border-color: #56d364; background: #223d22; }
        .clone-badge { font-size: 10px; color: #3fb950; padding: 1px 5px; margin-right: 6px; display: inline-block; }
        .prompt-tooltip { display: none; position: absolute; left: 0; top: 100%; background: #161b22; border: 1px solid #30363d; border-radius: 4px; padding: 6px 8px; color: #8b949e; font-size: 11px; white-space: pre-wrap; width: max-content; max-width: 600px; max-height: 80vh; overflow-y: auto; z-index: 10; margin-top: 4px; }
        .copy-prompt:hover .prompt-tooltip { display: block; }
        @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.5; } }
        .status-text.loading { animation: pulse 1.5s ease-in-out infinite; }

        @media (max-width: 900px) {
            table { table-layout: auto; }
            thead { display: none; }
            tr { display: flex; flex-wrap: wrap; border-bottom: 1px solid #21262d; padding: 6px 0; }
            td { border-bottom: none; }
            .repo-col { width: auto; }
            .title-col { width: 100%; order: 1; }
            .branch-col { width: 100%; order: 2; }
            .status-col { width: 100%; order: 3; }
            .ci-col { width: auto; order: 4; }
            .days-col { width: auto; order: 5; margin-left: auto; }
        }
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
        .sticky-header { position: sticky; top: 0; z-index: 100; background: #0d1117; padding-bottom: 0; }
        .nav-tabs { display: flex; gap: 0; margin-bottom: 16px; border-bottom: 1px solid #21262d; }
        .nav-tab { color: #8b949e; text-decoration: none; padding: 8px 16px; font-size: 13px; border-bottom: 2px solid transparent; cursor: pointer; }
        .nav-tab:hover { color: #c9d1d9; }
        .nav-tab.active { color: #58a6ff; border-bottom-color: #58a6ff; }
        .tab-panel { display: none; }
        .tab-panel.active { display: block; }${SETTINGS_CSS}
        .correspondence-citations { margin-top: 4px; font-size: 11px; }
        .correspondence-citations .corr-entry { margin-bottom: 4px; line-height: 1.5; }
        .correspondence-citations .corr-author { color: #d29922; font-weight: 500; }
        .correspondence-citations a { color: #8b949e; text-decoration: underline; }
        .correspondence-citations a:hover { color: #c9d1d9; }
        .action-btn-archive { color: #f85149; border-color: #f85149; position: relative; }
        .action-btn-archive.action-btn-disabled { color: #484f58; border-color: #484f58; cursor: default; pointer-events: none; }
        .action-btn-archive:hover { color: #ff7b72; border-color: #ff7b72; background: #2d1b1b; }
        .archive-tooltip { display: none; position: absolute; left: 0; bottom: 100%; background: #161b22; border: 1px solid #f85149; border-radius: 4px; padding: 4px 8px; color: #f85149; font-weight: 700; font-size: 11px; white-space: nowrap; z-index: 10; margin-bottom: 4px; pointer-events: none; }
        .action-btn-archive:hover .archive-tooltip { display: block; }
        #archive-info { color: #8b949e; font-size: 11px; margin: 4px 0 12px 0; }
        #archive-info a { color: #58a6ff; cursor: pointer; }
        #archive-overlay { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.5); z-index: 199; }
        #archive-popup { position: fixed; top: 50%; left: 50%; transform: translate(-50%,-50%); background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 20px; z-index: 200; max-width: 600px; width: 90%; max-height: 80vh; overflow-y: auto; font-size: 12px; }
        #archive-popup .archive-item { display: flex; justify-content: space-between; align-items: center; padding: 6px 0; border-bottom: 1px solid #21262d; }
        #archive-popup .archive-item a { color: #58a6ff; word-break: break-all; }
        #archive-popup .unarchive-btn { cursor: pointer; color: #3fb950; background: #1a2b1a; border: 1px solid #3fb950; border-radius: 3px; padding: 2px 8px; font-family: inherit; font-size: 11px; margin-left: 8px; white-space: nowrap; }
        #archive-popup .unarchive-btn:hover { color: #56d364; border-color: #56d364; background: #223d22; }
${DIALOG_CSS}
${TERMINAL_CSS}
${SSH_CSS}
    </style>
</head>
<body data-signals="{_tab: ${tabSignal}, _fold: {${foldSignals}}, _toastAt: '', _toastText: '', _toastN: 0, _leaving: false, _reload: false, _lost: false, _updateOpen: false, _popupOpen: false, _dialogOpen: false, _termOpen: false, _dialogFor: '', _dialogReady: false, _logAt: '', _logText: '', _newClone: false, clonePath: '', _sshOpen: false, _sshBusy: false, sshHost: '', _scans: 0, _scanning: false, _syscall: null, _streamError: null}"
      data-effect="localStorage.setItem('tab', $_tab); ${foldPersist}">
    <!-- Every server request the page makes on its own, and the one-line
         reactions to the things a response says that are NOT an element patch.
         One concern per element: Datastar allows a single data-init and a
         single data-effect each, and one-liners read better than one
         semicolon-joined expression.

         Every URL carries ${query} — under TWIN_SERVERS, the run's data
         directory. -->
    <div hidden data-testid="new-comments" data-init="@get('${href('/api/new-comments', {}, query)}')"></div>
    <div hidden data-effect="$_syscall && console.log($_syscall)"></div>
    <!-- console.error is what error-banner.ts patches to raise the sticky
         banner, and a patch can change the DOM but cannot write to the console.
         So the row cell says "failed — see dev console" and this signal is what
         puts something there to see. It carried a bare 'true' once, and read
         nowhere: the instruction was a lie for as long as that lasted. -->
    <div hidden data-effect="$_streamError && console.error($_streamError)"></div>
    <!-- A dead request must be LOUD; a navigation must be SILENT.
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
         warm-cache run. -->
    <div hidden data-on:pagehide__window="${SAVE_SCROLL}, $_leaving = true"
                data-on:beforeunload__window="${SAVE_SCROLL}, $_leaving = true"></div>
    <div hidden data-on:datastar-fetch="evt.detail.type === 'retrying' && !$_lost && !$_leaving && ($_lost = true, console.error('connection to the server lost - retrying'))"></div>
    <div hidden data-on:datastar-fetch="(evt.detail.type === 'retries-failed' || evt.detail.type === 'error') && !$_leaving && console.error('request failed (' + (evt.detail.argsRaw?.status ?? 'connection lost') + ') - reload the page')"></div>
    <!-- The server's two "it worked" answers that are not an element patch: a
         toast clears itself 1.5s after it is shown, and a saved period reloads
         the page. Both are driven by the RESPONSE, never chained on the request:
         an @post resolves after a failure too. -->
    <div hidden data-effect="$_toastN && (clearTimeout(el.toastTimer), el.toastTimer = setTimeout(() => $_toastAt = '', 1500))"></div>
    <div hidden data-effect="$_reload && location.reload()"></div>
    <!-- Restores the open tab's scroll position, as switching tabs already does.
         It is saved on every tab switch and on leaving the page (above). -->
    <div hidden data-init="scrollTo(0, +sessionStorage.getItem('scrollY.' + $_tab) || 0)"></div>
    ${popupHost()}
    ${dialogHost()}
    ${terminalHost()}
    ${sshDialog(sshHosts, query)}
    ${updateHtml}
    <div class="sticky-header">
    <h1>
        GitHub AI Dashboard - ${date}
        ${updateInfo && updateInfo.behind ? `<button class="update-btn" data-testid="update-btn" data-on:click="$_updateOpen = true">UPDATE AVAILABLE</button>` : ''}
        ${updateInfo && updateInfo.ahead ? `<button class="push-btn">${updateInfo.ahead} unpushed commit${updateInfo.ahead > 1 ? 's' : ''} — push!</button>` : ''}
        <span class="header-links">
            <a href="https://github.com/Romex91/github-ai-dashboard/issues/new?template=bug_report.md" target="_blank">file an issue</a>
            · <a href="https://github.com/Romex91/github-ai-dashboard/issues/new?template=feature_request.md" target="_blank">request a feature</a>
            <span id="scan-status" data-testid="scan-status" data-show="$_scanning" style="display:none">
                · <span class="scan-spinner"></span> <span style="color:#8b949e">scanning local repos…</span>
            </span>
            <span id="_err" style="display:none">
                · <span style="color:#f85149;cursor:pointer" data-on:click="alert('Check the browser dev console for error details')" title="Check dev console for details">There are errors in dev console!!!</span>
            </span>
        </span>
    </h1>
    <div class="nav-tabs" role="tablist" data-testid="nav-tabs">
        ${navTab('prs', 'Pull Requests')}
        ${navTab('issues', 'Issues')}
        ${navTab('correspondence', `Correspondence (${totalCorrespondence})`)}
        ${navTab('checkouts', `Checkouts (${(checkoutItems || []).length})`)}
        ${navTab('settings', 'Settings')}
    </div>
    </div>
    <div class="fold-controls" data-testid="fold-controls">
        <!-- @setAll's filter is a regex over dotted signal paths, so folding the
             sections of whichever tab is open is a filter, not a list — and it
             cannot go stale when a section is added. '\${$_tab}' is a TEMPLATE
             LITERAL evaluated in the browser, not a server interpolation.

             The two anchors MUST NOT have whitespace between them. They are
             inline, so a newline + indent collapses to one rendered space and
             shifts "Unfold all" a few px right of where control puts it — 181
             diff pixels, and the only red region in the visreg comparison.
             Line-break INSIDE the tag, never between the tags. -->
        <a data-testid="fold-all"
           data-on:click="@setAll(true, {include: \`^_fold[.]\${$_tab}[.]\`})">Fold all</a><a data-testid="unfold-all"
           data-on:click="@setAll(false, {include: \`^_fold[.]\${$_tab}[.]\`})">Unfold all</a>
    </div>

    ${tabPanel('prs')}
    <h1 class="section-heading">Pull Requests</h1>

    ${foldHeading('prs', 'myPrs', `My Open PRs (${myPRs.length})`)}
    <table>
        <thead>
            <tr>
                <th class="repo-col">Repo</th>
                <th class="title-col">Title</th>
                <th class="branch-col">Branch</th>
                <th class="status-col">AI-Status</th>
                <th class="ci-col">CI</th>
                <th class="days-col">Days</th>
            </tr>
        </thead>
        <tbody>
${myRows}
        </tbody>
    </table>
    <hr class="subdivider">

    ${foldHeading('prs', 'reviewPrs', `PRs Waiting for My Review (${reviewPRs.length})`)}
    <table>
        <thead>
            <tr>
                <th class="repo-col">Repo</th>
                <th class="title-col">Title</th>
                <th class="branch-col">Branch</th>
                <th class="status-col">AI-Status</th>
                <th class="ci-col">CI</th>
                <th class="days-col">Days</th>
            </tr>
        </thead>
        <tbody>
${reviewRows}
        </tbody>
    </table>
    <hr class="subdivider">
    </div>

    ${tabPanel('issues')}
    <h1 class="section-heading">Issues</h1>

    ${foldHeading('issues', 'assignedIssues', `Issues Assigned to Me (${assignedIssues.length})`)}
    <table>
        <thead>
            <tr>
                <th class="repo-col">Repo</th>
                <th class="title-col">Title</th>
                <th class="branch-col"></th>
                <th class="status-col">AI-Status</th>
                <th class="ci-col"></th>
                <th class="days-col">Days</th>
            </tr>
        </thead>
        <tbody>
${assignedIssueRows}
        </tbody>
    </table>
    <hr class="subdivider">

    ${foldHeading('issues', 'createdIssues', `Issues I Created (${createdIssues.length})`)}
    <table>
        <thead>
            <tr>
                <th class="repo-col">Repo</th>
                <th class="title-col">Title</th>
                <th class="branch-col"></th>
                <th class="status-col">AI-Status</th>
                <th class="ci-col"></th>
                <th class="days-col">Days</th>
            </tr>
        </thead>
        <tbody>
${createdIssueRows}
        </tbody>
    </table>
    <hr class="subdivider">
    </div>

    ${tabPanel('correspondence')}
    <h1 class="section-heading">Correspondence
        <select class="period-select" data-testid="period-select"
            data-on:change="@post(\`${href('/api/period', {}, query)}&period=\${evt.target.value}\`)">
            ${periodOptions}
        </select>
    </h1>
    ${infoLine('archive', archivedSet.size, '/api/correspondence-archive/popup', query)}
    ${infoLine('unimportant', unimportantSet.size, '/api/correspondence-unimportant/popup', query)}

    ${correspondenceSection('mentionedPrs', `@${escapeHtml(ghUsername ?? '')} mentioned in PRs (${visibleMentionedPRs})`, mentionedPRRows)}
    <hr class="subdivider">

    ${correspondenceSection('commentedPrs', `@${escapeHtml(ghUsername ?? '')}'s comments in PRs (${visibleCommentedPRs})`, commentedPRRows)}
    <hr class="subdivider">

    ${correspondenceSection('mentionedIssues', `@${escapeHtml(ghUsername ?? '')} mentioned in Issues (${visibleMentionedIssues})`, mentionedIssueRows)}
    <hr class="subdivider">

    ${correspondenceSection('commentedIssues', `@${escapeHtml(ghUsername ?? '')}'s comments in Issues (${visibleCommentedIssues})`, commentedIssueRows)}
    <hr class="subdivider">

    </div>

    ${tabPanel('checkouts')}
    <h1 class="section-heading">Local Checkouts ${sshBar(sshHosts)}</h1>

    ${foldHeading('checkouts', 'repos', `Git Repositories (${(checkoutItems || []).length})`)}
    <table>
        <thead>
            <tr>
                <th class="repo-col">Repo</th>
                <th class="title-col">Title</th>
                <th class="branch-col">Branch</th>
                <th class="status-col">AI-Status</th>
                <th class="ci-col">CI</th>
                <th class="days-col">Days</th>
            </tr>
        </thead>
        <tbody>
${checkoutRows}
        </tbody>
    </table>
    <hr class="subdivider">
    </div>

    ${tabPanel('settings')}
    ${settingsPanel(prompts, query)}
    </div>

    <p class="footer">Generated ${date}</p>

    <!-- Deferred, so it runs once the document is parsed and every data-*
         attribute above is already in the DOM. Vendored rather than CDN-loaded:
         the A/B containers have no guaranteed egress, and it is the only file
         besides error-banner.ts that the browser loads at all. -->
    <script type="module" src="/public/vendor/datastar-1.0.3.js"></script>
    <!-- Defines the tmux-term element the terminals dialog is made of. Small:
         it fetches xterm.js itself, the first time a terminal is shown. -->
    <script defer src="/public/terminal.ts"></script>
</body>
</html>`;
}
