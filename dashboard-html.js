import { escapeHtml, daysClass } from './helpers.js';


export function buildDashboardHtml(myPRs, reviewPRs, assignedIssues, createdIssues, mentionedPRs, commentedPRs, mentionedIssues, commentedIssues, date, updateInfo, { repoColorMap, installedIDEs, period, ghUsername, archivedUrls, autoUnarchivedUrls, unimportantUrls, markedImportantUrls, checkoutItems, pageSid }) {
  const archivedSet = new Set(Object.keys(archivedUrls || {}));
  const autoUnarchivedSet = new Set(autoUnarchivedUrls || []);
  const unimportantSet = new Set(Object.keys(unimportantUrls || {}));
  const markedImportantSet = new Set(markedImportantUrls || []);
  function repoColor(repoName) {
    return repoColorMap[repoName] || '#8b949e';
  }

  const chipPalette = {
    green:  { color: '#3fb950', bg: '#1a3a1a', border: '#238636' },
    yellow: { color: '#d29922', bg: '#3d1f00', border: '#9e6a03' },
    blue:   { color: '#58a6ff', bg: '#0c2d6b', border: '#1f6feb' },
    red:    { color: '#f85149', bg: '#3d0a0a', border: '#da3633' },
    purple: { color: '#a371f7', bg: '#271c4d', border: '#8957e5' },
    muted:  { color: '#484f58', bg: '#161b22', border: '#30363d' },
    grey:   { color: '#8b949e', bg: '#1c2128', border: '#30363d' },
  };

  const stateTones = { open: 'green', merged: 'purple', closed: 'red' };

  const divergeLabels = { ahead: ['ahead of remote', 'blue'], behind: ['behind remote', 'yellow'], diverged: ['diverged', 'red'], 'no-remote': ['no remote', 'muted'] };

  function chip(label, tone, extraClass) {
    const p = chipPalette[tone] || chipPalette.grey;
    return ` <span class="chip${extraClass ? ' ' + extraClass : ''}" style="color:${p.color};background:${p.bg};border-color:${p.border}">${label}</span>`;
  }

  function stateBadge(state) {
    if (!state) return '';
    return chip(state, stateTones[state] || 'grey');
  }

  function statusCell(item, globalIndex, prefillActions) {
    if (item.fetchError) {
      return `<td class="status-col status-bad">Fetch failed: ${escapeHtml(item.fetchError)}</td>`;
    }
    return `<td class="status-col" id="status-${globalIndex}">
                    <span class="status-text">queued...</span>
                    <br>
                    <span id="inline-actions-${globalIndex}">${prefillActions || ''}</span>
                    ${item.isIssue || item.section === 'checkout' ? '' : `<span class="action-btn action-btn-accent" onclick="showRepoSelectionDialog(${globalIndex})">checkout</span>`}
                    <span class="copy-prompt" onclick="copyPrompt(${globalIndex})">
                        copy prompt for debugging
                        <div class="prompt-tooltip" id="prompt-tooltip-${globalIndex}"></div>
                    </span>
                    <div class="ai-log" id="ai-log-${globalIndex}" style="display:none"></div>
                </td>`;
  }

  function prRow(pr, includeAuthor, globalIndex, includeState) {
    const repoShort = pr.repo.split('/').pop();
    const authorSpan = includeAuthor ? ` <span class="author">@${escapeHtml(pr.author)}</span>` : '';
    const stateSpan = includeState ? stateBadge(pr.state) : '';
    const color = repoColor(repoShort);
    return `            <tr>
                <td class="repo-col" style="color:${color}">${escapeHtml(repoShort)}</td>
                <td class="title-col" id="title-${globalIndex}">
                    <a href="${escapeHtml(pr.html_url)}">#${pr.number} ${escapeHtml(pr.title)}</a>
                    ${authorSpan}${stateSpan}
                </td>
                <td class="branch-col status-loading" id="branch-${globalIndex}">queued...</td>
                ${statusCell(pr, globalIndex)}
                <td class="ci-col status-loading" id="ci-${globalIndex}">queued...</td>
                <td class="days-col days-${daysClass(pr.days)}">${pr.days}d</td>
            </tr>`;
  }

  function issueRow(issue, globalIndex) {
    const repoShort = issue.repo.split('/').pop();
    const color = repoColor(repoShort);
    return `            <tr>
                <td class="repo-col" style="color:${color}">${escapeHtml(repoShort)}</td>
                <td class="title-col" colspan="2">
                    <a href="${escapeHtml(issue.html_url)}">#${issue.number} ${escapeHtml(issue.title)}</a>
                </td>
                ${statusCell(issue, globalIndex)}
                <td class="ci-col"></td>
                <td class="days-col days-${daysClass(issue.days)}">${issue.days}d</td>
            </tr>`;
  }

  let updateHtml = '';
  if (updateInfo && updateInfo.behind) {
    const commitItems = updateInfo.commits.map(commit => {
      const lines = commit.split('\n');
      const title = lines[0];
      const body = lines.slice(1).join('\n').trim();
      return `<li>
            <strong>${escapeHtml(title)}</strong>
            ${body ? `<br><span style="color:#484f58;white-space:pre-wrap">${escapeHtml(body)}</span>` : ''}
        </li>`;
    }).join('');
    updateHtml = `<div class="update-overlay" id="update-overlay"
         onclick="toggleUpdatePopup(false)"></div>
    <div class="update-popup" id="update-popup">
        <span style="color:#d29922;font-size:14px;font-weight:600">Update available</span>
        <p style="color:#8b949e;margin:8px 0">${updateInfo.behind} new commit${updateInfo.behind > 1 ? 's' : ''}:</p>
        <ul style="margin:4px 0 12px 20px;padding:0;color:#8b949e">${commitItems}</ul>
        <span style="color:#c9d1d9">Run:</span>
        <code>cd ~/github-status && ./update.sh</code>
    </div>`;
  }

  function correspondenceStatusCell(item, globalIndex) {
    if (item.fetchError) {
      return `<td class="status-col status-bad">Fetch failed: ${escapeHtml(item.fetchError)}</td>`;
    }
    const urlEsc = escapeHtml(item.html_url).replace(/'/g, '&#39;');
    return `<td class="status-col" id="status-${globalIndex}">
                    <span class="status-text">queued...</span>
                    <div class="correspondence-citations" id="corr-${globalIndex}"></div>
                    <br>
                    <span id="inline-actions-${globalIndex}"></span>
                    <span class="action-btn action-btn-archive action-btn-disabled" id="archive-btn-${globalIndex}">ARCHIVE</span>
                    <span class="copy-prompt" onclick="copyPrompt(${globalIndex})">
                        copy prompt for debugging
                        <div class="prompt-tooltip" id="prompt-tooltip-${globalIndex}"></div>
                    </span>
                    <div class="ai-log" id="ai-log-${globalIndex}" style="display:none"></div>
                </td>`;
  }

  function correspondenceRow(item, includeAuthor, globalIndex, includeState) {
    const repoShort = item.repo.split('/').pop();
    const authorSpan = includeAuthor ? ` <span class="author">@${escapeHtml(item.author)}</span>` : '';
    const stateSpan = includeState ? stateBadge(item.state) : '';
    const color = repoColor(repoShort);
    const isArchived = archivedSet.has(item.html_url);
    const isUnimportant = !isArchived && unimportantSet.has(item.html_url);
    const urlAttr = escapeHtml(item.html_url).replace(/"/g, '&quot;');
    const isMarkedImportant = markedImportantSet.has(item.html_url);
    const unarchivedBadge = autoUnarchivedSet.has(item.html_url) ? chip('unarchived: new comments', 'yellow', 'unarchived-badge') : '';
    const importantBadge = isMarkedImportant ? chip('marked as important', 'blue', 'important-badge') : '';
    const hidden = isArchived || isUnimportant;
    const attrs = isArchived ? ' data-archived="1"' : isUnimportant ? ' data-unimportant="1"' : '';
    const miAttr = isMarkedImportant ? ' data-marked-important="1"' : '';
    return `            <tr data-url="${urlAttr}"${attrs}${miAttr}${hidden ? ' style="display:none"' : ''}>
                <td class="repo-col" style="color:${color}">${escapeHtml(repoShort)}</td>
                <td class="title-col" colspan="2">
                    <a href="${escapeHtml(item.html_url)}">#${item.number} ${escapeHtml(item.title)}</a>
                    ${authorSpan}${stateSpan}${unarchivedBadge}${importantBadge}
                </td>
                ${correspondenceStatusCell(item, globalIndex)}
                <td class="ci-col"></td>
                <td class="days-col days-${daysClass(item.days)}">${item.days}d</td>
            </tr>`;
  }

  function checkoutActions(item, globalIndex) {
    let html = `<span class="inline-action" onclick="inlineChat(${globalIndex})">chat</span>`;
    for (const ide of installedIDEs) {
      const cmdEsc = escapeHtml(ide.cmd).replace(/'/g, '&#39;');
      html += `<span class="inline-action" onclick="inlineIDE('${cmdEsc}',${globalIndex})">${escapeHtml(ide.name)}</span>`;
    }
    return html;
  }

  function checkoutRow(item, globalIndex) {
    const repoShort = item.repo.split('/').pop();
    const color = repoColor(repoShort);
    const branchEsc = escapeHtml(item._checkoutBranch || '(detached)');
    const pathAttr = escapeHtml(item._checkoutPath).replace(/"/g, '&quot;');
    const skipAI = item._checkoutSkipAI;
    const actions = checkoutActions(item, globalIndex);
    return `            <tr data-path="${pathAttr}">
                <td class="repo-col" style="color:${color}">${escapeHtml(repoShort)}</td>
                <td class="title-col" id="title-${globalIndex}">
                    ${escapeHtml(item._checkoutDisplayPath)}
                </td>
                <td class="branch-col" id="branch-${globalIndex}"><span class="branch-name" onclick="copyBranch(this)" title="Click to copy">${branchEsc}</span></td>
                ${skipAI
                  ? `<td class="status-col" id="status-${globalIndex}" style="font-size:11px;color:#484f58">no PR<br><span id="inline-actions-${globalIndex}">${actions}</span></td>`
                  : statusCell(item, globalIndex, actions)}
                <td class="ci-col" id="ci-${globalIndex}"></td>
                <td class="days-col" id="days-${globalIndex}"></td>
            </tr>`;
  }

  const periodLabels = { '7d': '7 days', '30d': '30 days', '90d': '3 months', 'all': 'All time' };
  const periodOptions = ['7d', '30d', '90d', 'all'].map(value =>
    `<option value="${value}"${value === period ? ' selected' : ''}>${periodLabels[value]}</option>`
  ).join('');

  let idx = 0;
  const myRows = myPRs.map(pr => prRow(pr, false, idx++, false)).join('\n');
  const reviewRows = reviewPRs.map(pr => prRow(pr, true, idx++, false)).join('\n');
  const assignedIssueRows = assignedIssues.map(i => issueRow(i, idx++)).join('\n');
  const createdIssueRows = createdIssues.map(i => issueRow(i, idx++)).join('\n');
  const mentionedPRRows = mentionedPRs.map(pr => correspondenceRow(pr, true, idx++, true)).join('\n');
  const commentedPRRows = commentedPRs.map(pr => correspondenceRow(pr, true, idx++, true)).join('\n');
  const mentionedIssueRows = mentionedIssues.map(i => correspondenceRow(i, false, idx++, false)).join('\n');
  const commentedIssueRows = commentedIssues.map(i => correspondenceRow(i, false, idx++, false)).join('\n');
  const checkoutStartIdx = idx;
  const checkoutRows = (checkoutItems || []).map(item => checkoutRow(item, idx++)).join('\n');
  const checkoutClones = (checkoutItems || []).map((item, i) => ({
    idx: checkoutStartIdx + i,
    path: item._checkoutPath,
    dirty: item._checkoutDirty,
    changedCount: item._checkoutChangedFiles,
    divergeStatus: item._checkoutDivergeStatus,
  }));

  // Server-rendered data for the browser JS, emitted as JSON rather than as an
  // inline assignment: no executable code ships inside this HTML, so every
  // statement lives in a real file istanbul can instrument and nyc can annotate
  // (see coverage.js). `<` is escaped so the payload can never close the tag.
  const dashData = JSON.stringify({
    CHIP_PALETTE: chipPalette,
    STATE_TONES: stateTones,
    DIVERGE_LABELS: divergeLabels,
    CHECKOUT_CLONE_DATA: checkoutClones,
    INSTALLED_IDES: installedIDEs,
    // The page id the shell minted. Reused for the AI stream and every scan
    // call, so all of them resolve against the rows this page was rendered from.
    SID: pageSid || null,
  }).replace(/</g, '\\u003c');

  const hiddenSet = new Set([...archivedSet, ...unimportantSet]);
  const visibleMentionedPRs = mentionedPRs.filter(pr => !hiddenSet.has(pr.html_url)).length;
  const visibleCommentedPRs = commentedPRs.filter(pr => !hiddenSet.has(pr.html_url)).length;
  const visibleMentionedIssues = mentionedIssues.filter(issue => !hiddenSet.has(issue.html_url)).length;
  const visibleCommentedIssues = commentedIssues.filter(issue => !hiddenSet.has(issue.html_url)).length;
  const totalCorrespondence = visibleMentionedPRs + visibleCommentedPRs + visibleMentionedIssues + visibleCommentedIssues;

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>GitHub Status - ${date}</title>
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
        .status-col { font-size: 11px; width: 37%; }
        .branch-col { font-size: 11px; width: 24%; }
        .branch-name { cursor: pointer; color: #8b949e; }
        .branch-name:hover { color: #58a6ff; }
        .copy-toast { position: absolute; bottom: 100%; left: 0; background: #1a3a1a; border: 1px solid #3fb950; border-radius: 4px; padding: 2px 8px; color: #3fb950; font-size: 11px; white-space: nowrap; z-index: 10; margin-bottom: 4px; pointer-events: none; }
        .branch-name.copied { color: #3fb950; }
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
        .tab-panel.active { display: block; }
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
    </style>
</head>
<body>
    <script src="/public/error-banner.js"></script>
    ${updateHtml}
    <div class="sticky-header">
    <h1>
        GitHub Status - ${date}
        ${updateInfo && updateInfo.behind ? `<button class="update-btn" onclick="toggleUpdatePopup(true)">UPDATE AVAILABLE</button>` : ''}
        ${updateInfo && updateInfo.ahead ? `<button class="push-btn">${updateInfo.ahead} unpushed commit${updateInfo.ahead > 1 ? 's' : ''} — push!</button>` : ''}
        <span class="header-links">
            <a href="https://github.com/Romex91/github-status/issues/new?template=bug_report.md" target="_blank">file an issue</a>
            · <a href="https://github.com/Romex91/github-status/issues/new?template=feature_request.md" target="_blank">request a feature</a>
            <span id="scan-status" style="display:none">
                · <span class="scan-spinner"></span> <span style="color:#8b949e">scanning local repos…</span>
            </span>
            <span id="_err" style="display:none">
                · <span style="color:#f85149;cursor:pointer" onclick="explainErrorBanner()" title="Check dev console for details">There are errors in dev console!!!</span>
            </span>
        </span>
    </h1>
    <div class="nav-tabs">
        <span class="nav-tab active" data-tab="prs" onclick="switchTab('prs')">Pull Requests</span>
        <span class="nav-tab" data-tab="issues" onclick="switchTab('issues')">Issues</span>
        <span class="nav-tab" data-tab="correspondence" onclick="switchTab('correspondence')">Correspondence (${totalCorrespondence})</span>
        <span class="nav-tab" data-tab="checkouts" onclick="switchTab('checkouts')">Checkouts (${(checkoutItems || []).length})</span>
    </div>
    </div>
    <div class="fold-controls"><a onclick="foldAll()">Fold all</a><a onclick="unfoldAll()">Unfold all</a></div>

    <div id="tab-prs" class="tab-panel active">
    <h1 class="section-heading">Pull Requests</h1>

    <h2 onclick="toggleFold(this)">My Open PRs (${myPRs.length})</h2>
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

    <h2 onclick="toggleFold(this)">PRs Waiting for My Review (${reviewPRs.length})</h2>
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

    <div id="tab-issues" class="tab-panel">
    <h1 class="section-heading">Issues</h1>

    <h2 onclick="toggleFold(this)">Issues Assigned to Me (${assignedIssues.length})</h2>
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

    <h2 onclick="toggleFold(this)">Issues I Created (${createdIssues.length})</h2>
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

    <div id="tab-correspondence" class="tab-panel">
    <h1 class="section-heading">Correspondence
        <select class="period-select"
            onchange="changePeriod(this.value)">
            ${periodOptions}
        </select>
    </h1>
    <div id="archive-info" style="display:${archivedSet.size > 0 ? '' : 'none'}">
        <span id="archive-count">${archivedSet.size}</span> archived — <a onclick="showArchived()">manage</a>
    </div>
    <div id="unimportant-info" style="display:${unimportantSet.size > 0 ? '' : 'none'}">
        <span id="unimportant-count">${unimportantSet.size}</span> unimportant — <a onclick="showUnimportant()">manage</a>
    </div>

    <h2 onclick="toggleFold(this)">@${escapeHtml(ghUsername)} mentioned in PRs (${visibleMentionedPRs})</h2>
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
${mentionedPRRows}
        </tbody>
    </table>
    <hr class="subdivider">

    <h2 onclick="toggleFold(this)">@${escapeHtml(ghUsername)}'s comments in PRs (${visibleCommentedPRs})</h2>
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
${commentedPRRows}
        </tbody>
    </table>
    <hr class="subdivider">

    <h2 onclick="toggleFold(this)">@${escapeHtml(ghUsername)} mentioned in Issues (${visibleMentionedIssues})</h2>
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
${mentionedIssueRows}
        </tbody>
    </table>
    <hr class="subdivider">

    <h2 onclick="toggleFold(this)">@${escapeHtml(ghUsername)}'s comments in Issues (${visibleCommentedIssues})</h2>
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
${commentedIssueRows}
        </tbody>
    </table>
    <hr class="subdivider">

    </div>

    <div id="tab-checkouts" class="tab-panel">
    <h1 class="section-heading">Local Checkouts</h1>

    <h2 onclick="toggleFold(this)">Git Repositories (${(checkoutItems || []).length})</h2>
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

    <p class="footer">Generated ${date}</p>

    <script type="application/json" id="__dash-data">${dashData}</script>
    <script src="/public/dash-data.js"></script>
    <script src="/public/dashboard.js"></script>
    <script src="/public/repo-picker.js"></script>
</body>
</html>`;
}
