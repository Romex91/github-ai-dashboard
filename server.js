import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { runCmd, gh, daysSince, todayStr, runWithCmdLog } from './helpers.js';
import { loadRepoColors, updateRepoColors } from './repo-colors.js';
import { fetchMyPRs, fetchReviewPRs, fetchMentionedPRs, fetchAssignedIssues, fetchMentionedIssues, fetchCreatedIssues, fetchCommentedPRs, fetchCommentedIssues } from './github-api.js';
import { handleAIStream } from './ai-status.js';
import { buildDashboardHtml } from './dashboard-html.js';
import { launchChat } from './launch-chat.js';
import { buildCloneIndex, scanForClones, checkDivergence } from './repo-scan.js';
import { detectIDEs } from './ide-detect.js';
import { COVERAGE, instrumentJs, assertNoInlineScripts } from './coverage.js';

const PROJECT_DIR = new URL('.', import.meta.url).pathname;
const PORT = process.env.PORT || 7777;
const DATA_DIR = join(PROJECT_DIR, 'data');
// The per-request state files, resolved against a directory so a test run can be
// given its own. See runDataDir().
const ARCHIVE_FILE = dir => join(dir, 'correspondence-archive.json');
const UNIMPORTANT_FILE = dir => join(dir, 'correspondence-unimportant.json');
const MARKED_IMPORTANT_FILE = dir => join(dir, 'correspondence-important.json');
const AUTO_UNARCHIVED_FILE = dir => join(dir, 'auto-unarchived.json');

// TWIN_SERVERS-only. `?test_run_id=<id>` puts this request's correspondence
// writes in data/test-runs/<id>/ instead of data/. An A/B test can then click
// ARCHIVE and "important" for real — building its own fixture instead of
// depending on what the container happened to accumulate — and a RETRY, which
// passes a fresh id, starts from an empty directory rather than from the failed
// attempt's leftovers. Nothing outside the run can observe those writes, which
// is the property writing-good-ab-tests.md is actually asking for.
// Rejected ids fall back to data/, so a malformed value can never escape it.
function runDataDir(req) {
  if (process.env.TWIN_SERVERS !== 'true') return DATA_DIR;
  const id = new URL(req.url, 'http://localhost').searchParams.get('test_run_id');
  if (!id || !/^[a-f0-9]{8}$/.test(id)) return DATA_DIR;
  return join(DATA_DIR, 'test-runs', id);
}
// Same shape as the four above, and for the same reason: the period is the one
// other thing the dashboard persists, so an A/B test that changes it needs its
// own copy or it would repoint the real dashboard's time window.
const PERIOD_FILE = dir => join(dir, 'period.json');
const VALID_PERIODS = ['7d', '30d', '90d', 'all'];
const DEFAULT_BRANCHES = ['main', 'master', 'develop', 'development'];

function readPeriod(dir = DATA_DIR) {
  if (existsSync(PERIOD_FILE(dir))) {
    const val = JSON.parse(readFileSync(PERIOD_FILE(dir), 'utf8')).period;
    if (VALID_PERIODS.includes(val)) return val;
  }
  return '30d';
}

function writePeriod(val, dir = DATA_DIR) {
  if (!VALID_PERIODS.includes(val)) return false;
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(PERIOD_FILE(dir), JSON.stringify({ period: val }));
  return true;
}

function readArchive(dir = DATA_DIR) {
  if (!existsSync(ARCHIVE_FILE(dir))) return {};
  const data = JSON.parse(readFileSync(ARCHIVE_FILE(dir), 'utf8'));
  // Migrate from old array format
  if (Array.isArray(data.archived)) {
    const map = {};
    data.archived.forEach(url => { map[url] = { title: url, lastCommentAt: null }; });
    return map;
  }
  const raw = data.archived || {};
  // Migrate from old string-value format to { title, lastCommentAt }
  for (const url of Object.keys(raw)) {
    if (typeof raw[url] === 'string') raw[url] = { title: raw[url], lastCommentAt: null };
  }
  return raw;
}
function writeArchive(map, dir = DATA_DIR) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(ARCHIVE_FILE(dir), JSON.stringify({ archived: map }));
}

function readUnimportant(dir = DATA_DIR) {
  if (!existsSync(UNIMPORTANT_FILE(dir))) return {};
  const data = JSON.parse(readFileSync(UNIMPORTANT_FILE(dir), 'utf8'));
  return data.items || {};
}
// The rule for marking an item unimportant, as a pure function so the AI stream
// and the TWIN_SERVERS test hook exercise the SAME logic. Returns a new map; the
// caller decides whether to persist it. Pinning an item important wins.
function markUnimportantIn(map, markedImportant, url, title, lastCommentAt, updatedAt) {
  if (markedImportant.includes(url)) return map;
  return { ...map, [url]: { title: title || url, lastCommentAt: lastCommentAt || null, updatedAt: updatedAt || null } };
}

function writeUnimportant(map, dir = DATA_DIR) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(UNIMPORTANT_FILE(dir), JSON.stringify({ items: map }));
}

function readMarkedImportant(dir = DATA_DIR) {
  if (!existsSync(MARKED_IMPORTANT_FILE(dir))) return [];
  return JSON.parse(readFileSync(MARKED_IMPORTANT_FILE(dir), 'utf8')).urls || [];
}
function writeMarkedImportant(urls, dir = DATA_DIR) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(MARKED_IMPORTANT_FILE(dir), JSON.stringify({ urls }));
}

function readAutoUnarchived(dir = DATA_DIR) {
  if (!existsSync(AUTO_UNARCHIVED_FILE(dir))) return [];
  return JSON.parse(readFileSync(AUTO_UNARCHIVED_FILE(dir), 'utf8')).urls || [];
}
function writeAutoUnarchived(urls, dir = DATA_DIR) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(AUTO_UNARCHIVED_FILE(dir), JSON.stringify({ urls }));
}

function periodToSince(period) {
  if (period === 'all') return null;
  const days = { '7d': 7, '30d': 30, '90d': 90 }[period] || 30;
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// Global safety net: log unhandled rejections instead of crashing
process.on('unhandledRejection', (reason) => console.error('Unhandled rejection:', reason));

const installedIDEs = await detectIDEs();
console.log(`Detected IDEs: ${installedIDEs.map(ide => ide.name).join(', ') || 'none'}`);

// Capture tool versions at startup for error diagnostics
let ghVersion = 'unknown';
let claudeVersion = 'unknown';
runCmd('gh', ['--version']).then(version => { ghVersion = version.match(/\d+\.\d+\.\d+/)?.[0] || version.trim(); });
runCmd('claude', ['--version']).then(version => { claudeVersion = version.trim(); });

// Store PR data between phases
// One entry per page load, keyed by the page id the shell generates and sends
// as ?sid=. This used to be a single module-level array, which meant /api/repo-scan
// and /api/repo-sync resolved `index` against WHOEVER LOADED LAST: with two pages
// open, one page's scan looked up the other page's PR — a different repo — so the
// clone match silently failed, and /api/repo-sync could act on the wrong PR
// entirely. Same defect, and the same fix, as aiStreams above.
const itemsBySid = new Map();
// Keep the map from growing without bound. A page load replaces its own entry;
// this only evicts the oldest when many distinct pages have loaded.
const MAX_TRACKED_PAGES = 32;
function rememberItems(sid, items) {
  if (!sid) return;
  itemsBySid.delete(sid);
  itemsBySid.set(sid, items);
  while (itemsBySid.size > MAX_TRACKED_PAGES) {
    itemsBySid.delete(itemsBySid.keys().next().value);
  }
}
// Throws rather than returning a wrong row: a scan against another page's data
// is exactly the bug this replaced, and it fails silently by design.
function itemsForRequest(req) {
  const sid = new URL(req.url, 'http://localhost').searchParams.get('sid');
  return (sid ? itemsBySid.get(sid) : null) ?? null;
}
// For the POST endpoints, which run inside handlePost and so turn a throw into a
// 500 with { error } that the frontend banner already surfaces. The SSE path
// must NOT use this: it runs outside handlePost, so a throw there is uncaught
// and takes the whole server down.
function requireItems(req) {
  const items = itemsForRequest(req);
  if (!items) {
    const sid = new URL(req.url, 'http://localhost').searchParams.get('sid');
    throw new Error(`No PR data for sid=${sid ?? '(none)'}. Reload the page.`);
  }
  return items;
}
let ghUsername = null;
// One entry per open /api/ai-stream connection, keyed by the stream id the page
// generates and sends as ?sid=. This used to be a single module-level callback,
// which meant the app could only ever serve ONE page's AI queue: a second page
// opening a stream overwrote it, the first page's /api/ai-enqueue was then
// routed into the second page's stream, and the first page waited forever for
// ai-done events nobody would generate. Any page closing also nulled it for
// everyone. Harmless with one browser tab; fatal for parallel tests, a second
// tab, or a stray curl on the SSE endpoint.
const aiStreams = new Map();
let repoColorMap = loadRepoColors();
let cloneIndex = null;
// Container-only behaviour switch — same flag coverage.js and ai-status.js use.
const TWIN_SERVERS = process.env.TWIN_SERVERS === 'true';

// === Utilities ===

function handlePost(req, res, handler) {
  let body = '';
  req.on('data', chunk => body += chunk);
  req.on('end', async () => {
    // eslint-disable-next-line no-restricted-syntax -- top-level POST handler: catches all errors and sends { error } as HTTP 500 to FE
    try {
      await handler(JSON.parse(body));
    } catch (err) {
      console.error(`${req.url} failed:`, err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    }
  });
}

// === Version Check ===

// TWIN_SERVERS-only. `?test_update=behind|ahead` makes the version check return a
// FIXED synthetic result, so a test can capture the update overlay, the update
// popup, the UPDATE AVAILABLE button and the unpushed-commits button. None of
// those can otherwise render in a container: its ~/app has no .git and no
// upstream, so checkForUpdates() short-circuits to null (see below).
//
// Every value is a constant — no clock, no repo state — so both twins render
// identical pixels. Two commits, one with a body and one without, because the
// popup renders those two shapes differently (dashboard-html.js:87-96).
const TEST_UPDATE_INFO = {
  behind: {
    behind: 2,
    local: 'a1b2c3d',
    remote: 'e4f5a6b',
    commits: [
      'a1b2c3d Add correspondence triage popups\nArchive an item, or put one back from the manage list.',
      'e4f5a6b Speed up the Checkouts tab',
    ],
  },
  ahead: { ahead: 3, local: 'a1b2c3d', remote: 'e4f5a6b' },
};
function testUpdateInfo(req) {
  if (!TWIN_SERVERS) return undefined;
  return TEST_UPDATE_INFO[new URL(req.url, 'http://localhost').searchParams.get('test_update')];
}

async function checkForUpdates() {
  // Under twin-servers the image has no .git and no upstream to compare
  // against, so this would throw and fatal the whole status stream. Skip it.
  if (process.env.TWIN_SERVERS === 'true') return null;
  const R = 'check for app updates';
  await runCmd('git', ['fetch', 'origin', '--quiet'], { reason: R });
  const local = await runCmd('git', ['rev-parse', 'HEAD'], { reason: R });
  const remote = await runCmd('git', ['rev-parse', 'origin/main'], { reason: R });
  if (local !== remote) {
    const behind = parseInt(await runCmd('git', ['rev-list', '--count', `${local}..${remote}`], { reason: R }));
    if (behind > 0) {
      const log = await runCmd('git', ['log', '--format=%h %s%n%b%n---', `${local}..${remote}`], { reason: R });
      const commits = log.split('\n---\n').map(line => line.trim()).filter(Boolean);
      return { behind, local: local.slice(0, 7), remote: remote.slice(0, 7), commits };
    }
    const ahead = parseInt(await runCmd('git', ['rev-list', '--count', `${remote}..${local}`], { reason: R }));
    if (ahead > 0) {
      return { ahead, local: local.slice(0, 7), remote: remote.slice(0, 7) };
    }
  }
  return null;
}

// === SSE: Phase 1 - Fetch PR data, send dashboard HTML ===

async function handleStatusStream(req, res) {
  const logsOnly = new URL(req.url, 'http://localhost').searchParams.has('logs');
  const dataDir = runDataDir(req);
  const pageSid = new URL(req.url, 'http://localhost').searchParams.get('sid');
  const forcedUpdateInfo = testUpdateInfo(req);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });

  let closed = false;
  req.on('close', () => { closed = true; });

  const wallStart = Date.now();
  const elapsed = () => ((Date.now() - wallStart) / 1000).toFixed(1);

  function log(message, type = 'info') {
    if (closed) return;
    res.write(`event: log\ndata: ${JSON.stringify({ message, type, t: elapsed() })}\n\n`);
  }

  const home = homedir();
  let syscallCount = 0;
  const onSyscall = (entry) => {
    syscallCount++;
    if (closed) return;
    const dur = entry.duration < 1000 ? `${entry.duration}ms` : `${(entry.duration / 1000).toFixed(1)}s`;
    res.write(`event: syscall\ndata: ${JSON.stringify({
      ok: entry.ok, dur, cmd: entry.cmd,
      pwd: entry.pwd ? entry.pwd.replace(home, '~') : null,
      reason: entry.reason || null,
      t: elapsed(),
    })}\n\n`);
  };

  // eslint-disable-next-line no-restricted-syntax -- top-level SSE handler: catches all errors and sends fatal SSE event to FE
  try {
    await runWithCmdLog(onSyscall, async () => {
    const period = readPeriod(dataDir);
    const since = periodToSince(period);
    const sinceQuery = since || '2000-01-01';

    const [myPRs, reviewPRs, rawMentionedPRs, username, assignedIssues, rawMentionedIssues, rawCreatedIssues, rawCommentedPRs, rawCommentedIssues, updateInfo, cloneIdx] = await Promise.all([
      fetchMyPRs(log),
      fetchReviewPRs(log),
      fetchMentionedPRs(log, sinceQuery),
      gh(['api', 'user', '--jq', '.login'], { reason: 'get GitHub username' }).then(login => login.trim()),
      fetchAssignedIssues(log),
      fetchMentionedIssues(log, sinceQuery),
      fetchCreatedIssues(log),
      fetchCommentedPRs(log, sinceQuery),
      fetchCommentedIssues(log, sinceQuery),
      forcedUpdateInfo !== undefined ? forcedUpdateInfo : checkForUpdates(),
      // Reuse the scan inside twin-servers. The checkouts there are a FROZEN
      // read-only snapshot (docker-compose.yml mounts
      // ~/.cache/github-status-twin-checkouts at :ro, identically into both
      // sides), so rescanning returns the same answer every time. It is not
      // cheap: one `git status --porcelain` per repo with an origin remote — 20
      // of the 25 .git dirs in the container — on a macOS bind mount, measured at
      // 43-62s under load. A burn loads `/` on both sides for every test
      // instance (~144 page loads), so this ran ~2,900 times per burn with
      // nothing cached between them.
      //
      // NOT reused for `/?logs`. That route's content IS the log of what the
      // server did, and the scan writes ~42 lines to it: 22 via log() (a header,
      // one per scanned repo, a summary) plus one syscall line per repo from
      // runCmd. The memo is per container PROCESS,
      // so control and experiment would diverge by whichever happened to serve a
      // page first — a visreg false positive on identical branches. `/` is a
      // dashboard and wants the answer; `/?logs` is a trace and must stay honest.
      (TWIN_SERVERS && cloneIndex && !logsOnly) ? cloneIndex : buildCloneIndex(log),
    ]);
    ghUsername = username;
    cloneIndex = cloneIdx;

    // Deduplicate: remove mentioned PRs already in my PRs or review PRs
    const existingUrls = new Set([...myPRs, ...reviewPRs].map(pr => pr.html_url));
    const mentionedPRs = rawMentionedPRs.filter(pr => !existingUrls.has(pr.html_url));
    if (rawMentionedPRs.length !== mentionedPRs.length) {
      log(`Deduplicated: ${rawMentionedPRs.length - mentionedPRs.length} mentioned PRs already in other sections`, 'info');
    }

    // Deduplicate issues: remove mentioned/created that overlap with assigned
    const assignedIssueUrls = new Set(assignedIssues.map(issue => issue.html_url));
    const mentionedIssues = rawMentionedIssues.filter(issue => !assignedIssueUrls.has(issue.html_url));
    const createdIssuesDeduped = rawCreatedIssues.filter(issue => !assignedIssueUrls.has(issue.html_url) && !mentionedIssues.some(mentioned => mentioned.html_url === issue.html_url));

    // Commented PRs/Issues: remove self-authored and already-mentioned
    const mentionedPRUrls = new Set(mentionedPRs.map(pr => pr.html_url));
    const commentedPRs = rawCommentedPRs.filter(pr => pr.author !== username && !existingUrls.has(pr.html_url) && !mentionedPRUrls.has(pr.html_url));
    const mentionedIssueUrls = new Set(mentionedIssues.map(issue => issue.html_url));
    const commentedIssues = rawCommentedIssues.filter(issue => !assignedIssueUrls.has(issue.html_url) && !mentionedIssueUrls.has(issue.html_url));

    const archivedUrls = readArchive(dataDir);

    const allPRs = [
      ...myPRs.map(pr => ({ ...pr, section: 'mine' })),
      ...reviewPRs.map(pr => ({ ...pr, section: 'review' })),
    ];

    const allIssues = [
      ...assignedIssues.map(issue => ({ ...issue, section: 'assigned-issue', isIssue: true })),
      ...createdIssuesDeduped.map(issue => ({ ...issue, section: 'created-issue', isIssue: true })),
    ];

    const allCorrespondence = [
      ...mentionedPRs.map(pr => ({ ...pr, section: 'mentioned' })),
      ...commentedPRs.map(pr => ({ ...pr, section: 'commented-pr' })),
      ...mentionedIssues.map(issue => ({ ...issue, section: 'mentioned-issue', isIssue: true })),
      ...commentedIssues.map(issue => ({ ...issue, section: 'commented-issue', isIssue: true })),
    ];

    allPRs.forEach(pr => { pr.days = daysSince(pr.updated_at); });
    allIssues.forEach(issue => { issue.days = daysSince(issue.updated_at); });
    allCorrespondence.forEach(item => { item.days = daysSince(item.updated_at); });

    log('Rendering dashboard...', 'success');

    // Store all items for phase 2 (AI streaming)
    const allItems = [...allPRs, ...allIssues, ...allCorrespondence];
    rememberItems(pageSid, allItems);

    // Add all local checkouts to allItems for async PR discovery in Phase 2
    const defaultBranchSet = new Set(DEFAULT_BRANCHES);
    if (cloneIdx) {
      const checkoutEntries = [];
      for (const [repoKey, clones] of cloneIdx) {
        for (const clone of clones) {
          checkoutEntries.push({
            repo: repoKey,
            title: '',
            html_url: '',
            number: 0,
            updated_at: new Date().toISOString(),
            section: 'checkout',
            days: 0,
            isIssue: false,
            _checkoutPath: clone.path,
            _checkoutDisplayPath: clone.path.startsWith(home) ? '~' + clone.path.slice(home.length) : clone.path,
            _checkoutBranch: clone.currentBranch,
            _checkoutDirty: clone.dirty,
            _checkoutChangedFiles: clone.changedFiles.length,
            _checkoutSkipAI: !clone.currentBranch || defaultBranchSet.has(clone.currentBranch),
            _checkoutDivergeStatus: !clone.trackingHead ? 'no-remote' : clone.localHead === clone.trackingHead ? 'synced' : null,
          });
        }
      }
      checkoutEntries.sort((a, b) => a.repo.localeCompare(b.repo) || a._checkoutPath.localeCompare(b._checkoutPath));
      allItems.push(...checkoutEntries);
    }

    // Update persistent repo color assignments
    const allRepoNames = [...new Set(allItems.map(item => item.repo.split('/').pop()))];
    repoColorMap = updateRepoColors(allRepoNames);

    const date = todayStr();
    const myPRsForHtml = allPRs.filter(pr => pr.section === 'mine');
    const reviewPRsForHtml = allPRs.filter(pr => pr.section === 'review');
    const assignedIssuesForHtml = allIssues.filter(issue => issue.section === 'assigned-issue');
    const createdIssuesForHtml = allIssues.filter(issue => issue.section === 'created-issue');
    const mentionedPRsForHtml = allCorrespondence.filter(item => item.section === 'mentioned');
    const commentedPRsForHtml = allCorrespondence.filter(item => item.section === 'commented-pr');
    const mentionedIssuesForHtml = allCorrespondence.filter(item => item.section === 'mentioned-issue');
    const commentedIssuesForHtml = allCorrespondence.filter(item => item.section === 'commented-issue');
    const autoUnarchivedUrls = readAutoUnarchived(dataDir);
    const markedImportantUrls = readMarkedImportant(dataDir);
    const unimportantUrls = readUnimportant(dataDir);
    const checkoutItems = allItems.filter(item => item.section === 'checkout');
    const html = buildDashboardHtml(myPRsForHtml, reviewPRsForHtml, assignedIssuesForHtml, createdIssuesForHtml, mentionedPRsForHtml, commentedPRsForHtml, mentionedIssuesForHtml, commentedIssuesForHtml, date, updateInfo, { repoColorMap, installedIDEs, period, ghUsername, archivedUrls, autoUnarchivedUrls, unimportantUrls, markedImportantUrls, checkoutItems, pageSid });

    log(`Done: ${syscallCount} system calls`, 'success');

    if (!closed) {
      if (logsOnly) {
        res.write(`event: logs-done\ndata: {}\n\n`);
      } else {
        // Every line of this page's JS must come from /public/*.js, which the
        // static handler instruments. An inline <script> here would be code no
        // coverage report can attribute to a file — fail the run instead.
        if (COVERAGE) assertNoInlineScripts(html);
        res.write(`event: done\ndata: ${JSON.stringify({ html })}\n\n`);
      }
      res.end();
    }
    });
  } catch (err) {
    console.error('Fatal status stream error:', err);
    const errDetail = `${err.stack || err.message}\n\n[gh ${ghVersion}]`;
    log(`Error: ${errDetail}`, 'error');
    if (!closed) {
      res.write(`event: fatal\ndata: ${JSON.stringify({ error: errDetail })}\n\n`);
      res.end();
    }
  }
}

// === Server ===

const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url, 'http://localhost');
  const pathname = parsedUrl.pathname;

  if (pathname === '/' && req.method === 'GET') {
    // Read per request, like /public/* below: an edit to the shell shows up on
    // reload without a server restart.
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(readFileSync(join(PROJECT_DIR, 'public/index.html'), 'utf8'));
  } else if (pathname === '/api/status' && req.method === 'GET') {
    handleStatusStream(req, res);
  } else if (pathname === '/api/ai-stream' && req.method === 'GET') {
    // The page picks its own id before opening the stream, so it can enqueue
    // immediately without a round-trip to learn one.
    const sid = parsedUrl.searchParams.get('sid');
    if (!sid) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end('{"error":"/api/ai-stream requires ?sid="}'); return; }
    const streamDir = runDataDir(req);
    const streamItems = itemsForRequest(req);
    if (!streamItems) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `No PR data for sid=${sid}. Reload the page.` }));
      return;
    }
    handleAIStream(req, res, {
      allItems: streamItems,
      ghUsername,
      ghVersion,
      claudeVersion,
      // Register under THIS stream's id, and on close (callback === null) drop
      // only this entry — never anyone else's.
      onEnqueueReady: (callback) => { if (callback) aiStreams.set(sid, callback); else aiStreams.delete(sid); },
      archivedUrls: readArchive(streamDir),
      onAutoUnarchive: (url) => {
        const map = readArchive(streamDir);
        delete map[url];
        writeArchive(map, streamDir);
        const autoUnarchived = readAutoUnarchived(streamDir);
        if (!autoUnarchived.includes(url)) { autoUnarchived.push(url); writeAutoUnarchived(autoUnarchived, streamDir); }
      },
      clearAutoUnarchived: () => writeAutoUnarchived([], streamDir),
      onMarkUnimportant: (url, title, lastCommentAt, updatedAt) => {
        writeUnimportant(markUnimportantIn(readUnimportant(streamDir), readMarkedImportant(streamDir), url, title, lastCommentAt, updatedAt), streamDir);
      },
      unimportantUrls: readUnimportant(streamDir),
      onResetUnimportant: (url) => {
        const map = readUnimportant(streamDir);
        delete map[url];
        writeUnimportant(map, streamDir);
        const markedImportant = readMarkedImportant(streamDir).filter(itemUrl => itemUrl !== url);
        writeMarkedImportant(markedImportant, streamDir);
      },
    });
  } else if (pathname === '/api/ai-enqueue' && req.method === 'POST') {
    handlePost(req, res, (data) => {
      const { indices, sid } = data;
      // Fail loudly. This answered {"ok":true} whether or not it enqueued
      // anything, so a page whose stream had been clobbered waited forever on
      // events that were never coming, with no error anywhere. Per CLAUDE.md
      // every error goes to showError — handlePost turns this throw into a 500
      // with { error }, which the frontend's banner already surfaces.
      const enqueue = aiStreams.get(sid);
      if (!enqueue) throw new Error(`No open AI stream for sid=${sid}. Reload the page.`);
      if (!Array.isArray(indices)) throw new Error('ai-enqueue requires an indices array');
      enqueue(indices);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  } else if (pathname === '/api/chat' && req.method === 'POST') {
    handlePost(req, res, async (data) => {
      const { index, action, clonePath } = data;
      const pr = requireItems(req)[index];
      if (!pr) { res.writeHead(404); res.end(JSON.stringify({ error: 'Item not found. Reload the page.' })); return; }

      if (pr.section === 'checkout') {
        const checkoutPath = clonePath || pr._checkoutPath;
        const branch = (await runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: checkoutPath })).trim();
        const existingRefs = new Set(
          (await runCmd('git', ['for-each-ref', '--format=%(refname:short)', ...DEFAULT_BRANCHES.map(n => `refs/heads/${n}`)], { cwd: checkoutPath }))
            .split('\n').filter(Boolean)
        );
        const defaultBranch = DEFAULT_BRANCHES.find(name => existingRefs.has(name)) || null;
        let diff = '';
        if (defaultBranch && branch !== defaultBranch) {
          const mergeBase = (await runCmd('git', ['merge-base', defaultBranch, 'HEAD'], { cwd: checkoutPath })).trim();
          diff = await runCmd('git', ['diff', mergeBase, 'HEAD'], { cwd: checkoutPath });
          if (diff.length > 20000) diff = diff.slice(0, 20000) + '\n... (truncated)';
        } else {
          diff = '(on default branch, no diff)';
        }
        const repo = pr.repo;
        await launchChat({
          prompt: `## Diff against ${defaultBranch || 'default branch'} (merge-base)\n\n\`\`\`diff\n${diff}\n\`\`\``,
          url: '',
          repo,
          number: 0,
          title: `${branch} in ${repo.split('/').pop()}`,
          isIssue: false,
          branch,
          aiStatus: '',
          action: action || 'chat-here',
          clonePath: checkoutPath,
        });
      } else {
        await launchChat({
          prompt: pr.chatContext || '',
          url: pr.html_url,
          repo: pr.repo,
          number: pr.number,
          title: pr.title,
          isIssue: pr.isIssue,
          branch: pr.details?.headRefName || '',
          aiStatus: pr.aiStatus || '',
          action: action || 'chat-here',
          clonePath: clonePath || '',
        });
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  } else if (pathname === '/api/repo-scan' && req.method === 'POST') {
    handlePost(req, res, async (data) => {
      const { index, rescan } = data;
      const pr = requireItems(req)[index];
      if (!pr) { res.writeHead(404); res.end(JSON.stringify({ error: 'Item not found. Reload the page.' })); return; }

      if (rescan) cloneIndex = await buildCloneIndex();

      const scanResult = await scanForClones(
        pr.repo,
        pr.isIssue ? null : (pr.details?.headRefName || null),
        pr.isIssue ? null : (pr.details?.headRefOid || null),
        cloneIndex || new Map()
      );

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ...scanResult,
        title: pr.title,
        number: pr.number,
        isIssue: pr.isIssue,
        url: pr.html_url,
        aiStatus: pr.aiStatus || '',
      }));
    });
  } else if (pathname === '/api/repo-sync' && req.method === 'POST') {
    handlePost(req, res, async (data) => {
      const { action, clonePath, branch } = data;
      if (!clonePath) { res.writeHead(400); res.end(JSON.stringify({ error: 'No clone path.' })); return; }
      if (action === 'checkout' && branch) {
        await runCmd('git', ['fetch', 'origin'], { cwd: clonePath });
        await runCmd('git', ['checkout', branch], { cwd: clonePath });
      } else if (action === 'pull' && branch) {
        await runCmd('git', ['fetch', 'origin', branch], { cwd: clonePath });
        const localHead = (await runCmd('git', ['rev-parse', `refs/heads/${branch}`], { cwd: clonePath }).catch(() => '')).trim();
        const remoteHead = (await runCmd('git', ['rev-parse', `refs/remotes/origin/${branch}`], { cwd: clonePath }).catch(() => '')).trim();
        if (await checkDivergence(clonePath, localHead, remoteHead) === 'diverged') {
          cloneIndex = await buildCloneIndex();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ diverged: true }));
          return;
        }
        await runCmd('git', ['pull', 'origin', branch], { cwd: clonePath });
      } else {
        res.writeHead(400); res.end(JSON.stringify({ error: `Unknown sync action: ${action}` })); return;
      }
      cloneIndex = await buildCloneIndex();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  } else if (pathname === '/api/open-ide' && req.method === 'POST') {
    handlePost(req, res, (data) => {
      const { cmd, clonePath } = data;
      const ide = installedIDEs.find(entry => entry.cmd === cmd);
      if (!ide) { res.writeHead(400); res.end(JSON.stringify({ error: `IDE "${cmd}" not found.` })); return; }
      if (!clonePath) { res.writeHead(400); res.end(JSON.stringify({ error: 'No clone path provided.' })); return; }

      spawn(ide.cmd, [clonePath], { stdio: 'ignore', detached: true }).unref();

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  } else if (pathname === '/api/correspondence-archive' && req.method === 'GET') {
    const postDir = runDataDir(req);
    const archived = readArchive(postDir);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ archived }));
  } else if (pathname === '/api/correspondence-archive' && req.method === 'POST') {
    const postDir = runDataDir(req);
    handlePost(req, res, (data) => {
      const { url, action, title, lastCommentAt } = data;
      if (!url || !['archive', 'unarchive'].includes(action)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid url or action' }));
        return;
      }
      const map = readArchive(postDir);
      if (action === 'archive') {
        map[url] = { title: title || url, lastCommentAt: lastCommentAt || null };
        const autoUnarchived = readAutoUnarchived(postDir).filter(itemUrl => itemUrl !== url);
        writeAutoUnarchived(autoUnarchived, postDir);
      } else {
        delete map[url];
      }
      writeArchive(map, postDir);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, archivedCount: Object.keys(map).length }));
    });
  } else if (pathname === '/api/correspondence-unimportant' && req.method === 'GET') {
    const postDir = runDataDir(req);
    const items = readUnimportant(postDir);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ items }));
  } else if (pathname === '/api/correspondence-unimportant' && req.method === 'POST') {
    const postDir = runDataDir(req);
    handlePost(req, res, (data) => {
      const { url, action } = data;
      if (!url || action !== 'mark-important') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid url or action' }));
        return;
      }
      const map = readUnimportant(postDir);
      delete map[url];
      writeUnimportant(map, postDir);
      const markedImportant = readMarkedImportant(postDir);
      if (!markedImportant.includes(url)) { markedImportant.push(url); writeMarkedImportant(markedImportant, postDir); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, unimportantCount: Object.keys(map).length }));
    });
  } else if (pathname === '/api/period' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ period: readPeriod(runDataDir(req)) }));
  } else if (pathname === '/api/period' && req.method === 'POST') {
    const periodDir = runDataDir(req);
    handlePost(req, res, (data) => {
      if (!writePeriod(data.period, periodDir)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid period' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  } else if (pathname.startsWith('/public/') && req.method === 'GET') {
    const filePath = join(PROJECT_DIR, pathname);
    if (!filePath.startsWith(join(PROJECT_DIR, 'public'))) {
      res.writeHead(403); res.end('Forbidden'); return;
    }
    if (!existsSync(filePath)) {
      res.writeHead(404); res.end('Not found'); return;
    }
    const raw = readFileSync(filePath, 'utf8');
    const ext = filePath.split('.').pop();
    // Instrument served JS for browser coverage under `shaka-perf audit`.
    // Key by the repo-relative path (e.g. `public/repo-picker.js`) so host-side
    // nyc counts it — see coverage.js header.
    const content = COVERAGE && ext === 'js' ? instrumentJs(raw, pathname.replace(/^\//, '')) : raw;
    const mimeTypes = { js: 'application/javascript', css: 'text/css', html: 'text/html' };
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'text/plain' });
    res.end(content);
  } else {
    res.writeHead(404);
    res.end('Not found');
  }
});

server.listen(PORT, () => {
  console.log(`GitHub Status server running at http://localhost:${PORT}`);
});
