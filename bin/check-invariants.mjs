#!/usr/bin/env node
// Invariants that are INVISIBLE unless you know to look, each of which was a
// live bug that someone already paid for. They are asserted here rather than
// remembered, because every one of them fails SILENTLY: nothing errors, the page
// just quietly does the wrong thing.
//
// Run: node bin/check-invariants.mjs
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// Files get renamed under us (a TypeScript migration is in flight), and a check
// that greps a path that no longer exists PASSES VACUOUSLY — "pattern absent"
// is the success condition for half of these. So resolve the extension and fail
// loudly when nothing is found.
function read(base) {
  for (const ext of ['.ts', '.js', '']) {
    if (existsSync(base + ext)) return { path: base + ext, text: readFileSync(base + ext, 'utf8') };
  }
  throw new Error(`INVARIANT FILE MISSING: ${base}.{ts,js} — a check that cannot find its file is not a pass`);
}

/** Like read(), but for optional files: absent is '' rather than a throw. */
function readIfPresent(base) {
  for (const ext of ['.ts', '.js']) {
    if (existsSync(base + ext)) return readFileSync(base + ext, 'utf8');
  }
  return '';
}

const results = [];
const check = (name, pass, why) => results.push({ name, pass, why });

// The browser files are gone — the port moved every interaction into a
// Datastar expression, so the stream-error invariants now live in the rendered
// markup rather than in a .ts file. Same rules, new home.
const dashboard = read('server/render/dashboard-html');
const banner = read('public/error-banner');
const aiStatus = read('server/data/ai-status');

// --- the AI stream must be LOUD on failure, SILENT on navigation ------------
// A non-2xx on an SSE endpoint is fatal and readyState is ALREADY CLOSED when
// onerror fires, so an early return on CLOSED swallows exactly the case it
// needed to report: rows sit at "queued…" for ten minutes, no console, no
// banner. But fix #1 overshot — a reload also cuts the stream — hence the
// leavingPage flag. Both halves, or it is broken in one direction or the other.
check('the stream error handler has no readyState/CLOSED early return',
  !/readyState\s*===\s*EventSource\.CLOSED/.test(dashboard.text)   // Datastar owns the connection now; this can only come back by hand
  && /retries-failed/.test(dashboard.text),
  'that guard swallows fatal stream failures');
check('a dead stream is silenced on NAVIGATION only',
  /\$_?leaving/.test(dashboard.text)
  && /pagehide/.test(dashboard.text) && /beforeunload/.test(dashboard.text),
  'without the guard the banner fires on every reload — the cry-wolf that stops people reading it');
check('a dead stream still reaches console.error',
  /data-on:datastar-fetch="[^"]*console\.error\(/.test(dashboard.text),
  'a dead stream must be LOUD; console.error is what raises the sticky banner');
check('both fatal shapes are loud: retries-failed AND a 4xx',
  /retries-failed/.test(dashboard.text) && /detail\.type === 'error'/.test(dashboard.text),
  "a stale sid answers 400; datastar's retry:'auto' does NOT retry 4xx, discards the "
  + "body unread, and resolves as success. Listening only for retries-failed left that "
  + 'page hanging at "queued..." with a clean console — the exact case CLAUDE.md documents.');

// --- the row cell says "see dev console"; something must PUT it there -------
// A patch can change the DOM but cannot write to the console, and console.error
// is what error-banner.ts patches to raise the sticky banner. So the streamError
// signal is the TRANSPORT, not a callback smell — it is the only way the error
// text reaches the place the cell tells the user to look. It shipped once as a
// bare `true`, read nowhere: rows said "failed — see dev console" over an empty
// console, which is worse than silence because it is a wrong instruction.
check('the streamError signal is both carried and read',
  /streamError:\s*d\.error/.test(readIfPresent('server/render/stream-patch'))
  && /console\.error\(\$_?streamError\)/.test(dashboard.text),
  'a row that says "see dev console" must have put something in the console');

// --- a stale selector plus a swallowing guard is invisible by construction ---
check('no `if (!tab) return` swallow around the correspondence tab lookup',
  !/const tab = document\.querySelector[^\n]*\n\s*if \(!tab\) return;/.test(dashboard.text),
  'the tab always renders; null means the markup moved and must throw');

// The check above is a NEGATIVE one, so it passes when the code is simply gone.
// That is the vacuous pass this whole file exists to avoid, and it bit here for
// real: the Datastar port deleted updateCorrespondenceTab and the check stayed
// green while the behaviour was missing. So assert the behaviour is owned by
// SOMEBODY — the browser, the server, or the patch translator.
const owners = ['server/render/dashboard-html', 'server/server', 'server/render/stream-patch', 'server/render/row-render']
  .map(readIfPresent)
  .join('\n');
check('correspondence tab count is still maintained somewhere',
  /nav-tab-correspondence/.test(owners) || /correspondenceTab\(/.test(owners),
  'archiving a row must still move the "Correspondence (N)" count');

// --- a <script> that 404s never reaches window.onerror ----------------------
// This matters MORE the more of the UI Datastar owns: if the datastar bundle
// fails to serve, the page renders fine and every interaction is silently dead.
check('error-banner listens for script load failures in the CAPTURE phase',
  /addEventListener\(\s*['"]error['"][\s\S]{0,400}?\btrue\s*\)/.test(banner.text)
  && /tagName\s*===\s*['"]SCRIPT['"]|instanceof\s+HTMLScriptElement/.test(banner.text),
  'element error events do not bubble to window.onerror');
// Both idioms accepted on purpose: the TS conversion replaced the tagName string
// compare with `instanceof HTMLScriptElement`, which is the better test. Pinning
// the old spelling turned a passing invariant red and, left alone, is how a
// checker stops being read — the same vacuity this file guards against, just
// pointing the other way.

// --- never answer confidently when you do not know --------------------------
check('gh pr list has no `.catch(() => \'[]\')`',
  !/pr['"]\s*,\s*['"]list[\s\S]{0,400}?catch\(\(\)\s*=>\s*['"]\[\]['"]\)/.test(aiStatus.text)
  && !/catch\(\(\)\s*=>\s*['"]\[\]['"]\)/.test(aiStatus.text),
  'no-PR is already exit 0 with []; that catch only ever hid real failures');
check('branch lookup matches "Branch not found", not a bare HTTP 404',
  !/\/HTTP 404\//.test(aiStatus.text),
  'a lost-access repo also 404s; matching the code swallows it');

// --- Datastar-specific traps, all silent ------------------------------------
const html = dashboard;
const render = read('server/render/row-render').text;
const allMarkup = html.text + render;
check('no `$el` in a data-on expression (v1.0.3 binds `el`)',
  !/data-on:[a-z]+="[^"]*\$el\b/.test(allMarkup),
  '$el parses as a signal, evaluates undefined, and fails silently');
check('no bare boolean data-attr:aria-* (renders aria-x="")',
  !/data-attr:aria-[a-z]+="[^"]*"/.test(allMarkup)
  || /data-attr:aria-[a-z]+="[^"]*\?[^"]*'(true|false)'/.test(allMarkup),
  'Datastar renders booleans like `disabled`; ARIA needs the literal string');
check('fold-controls anchors stay adjacent (inline whitespace renders)',
  !/Fold all<\/a>\s+<a/.test(html.text),
  'a newline between inline anchors cost 181 diff pixels');
// The CLASS, not the text. settleAi selects `.status-text.loading,
// .status-loading` (shared.ts:244) — it has never read the words. Asserting the
// literal "queued..." tied this check to wording that legitimately changed when
// the four status states collapsed to three, and would have failed a correct
// change while missing an actual break of the class contract.
check('settleAi markers survive: status-text plus the loading class',
  /status-text/.test(allMarkup) && /\bloading\b/.test(allMarkup),
  'ab-tests/shared.ts waits on these; dropping them hangs the suite to timeout');

// --- every <script src> the page emits must exist on disk -------------------
// The static route serves by REQUESTED PATH (server.ts: `ext === 'ts' ?
// stripTypes(raw) : raw`) with no .js -> .ts fallback, so a rename that misses
// the tag 404s the script. The page still renders — it just has no behaviour,
// which reads as "the app broke" rather than "a file moved".
//
// tsc structurally cannot catch this: the tag is a STRING, and TypeScript
// resolves `./x.js` to `x.ts` anyway, so the mismatch is invisible to it. Caught
// live during the TS migration, when dashboard.js became dashboard.ts and the
// tag did not follow.
const emittedSrcs = [...html.text.matchAll(/src="\/public\/([^"]+)"/g)].map((m) => m[1]);
const missingSrcs = emittedSrcs.filter((rel) => !existsSync(`public/${rel}`));
check('every <script src> the page emits exists in public/',
  emittedSrcs.length > 0 && missingSrcs.length === 0,
  missingSrcs.length
    ? `404 on next load: ${missingSrcs.join(', ')} — emitted but not on disk`
    : 'found no /public/ script tags at all, so this check proved nothing');

// --- the picker dialog must be USABLE before its scan finishes --------------
// The rule this protects is "a user can dismiss a scan they are waiting on",
// and it is unchanged. What changed is WHERE that affordance lives.
//
// It used to demand a Cancel button in the scanning state, for two reasons.
// One was a test artifact: the suite waited on `.dlg-modal .dlg-footer`, so a
// footer that only arrived with the scan RESULT turned "open the picker" into
// "wait for a whole clone scan" — 22s under load against a 30s budget. Those
// waits now name `.dlg-clone-row`, which is the result and is MEANT to wait for
// it, so that reason is gone. The other reason was the UX rule below.
//
// The footer itself had to go: the pre-Datastar dashboard renders no footer
// while scanning, so shipping one made this state 51px taller and no screenshot
// of it could ever match. The overlay carries the affordance instead — clicking
// outside the modal clears $_dialogOpen — which is also how the old dashboard
// dismisses it.
const picker = readIfPresent('server/render/repo-picker-view')
  || readIfPresent('repo-picker-view');
// repoPickerScanning() is gone: the page now SHIPS the scanning state in
// dialogHost(), so there is nothing for the server to send first.
// dialogHost()'s BODY only: the slice used to run to end-of-file, which swept
// in DIALOG_CSS — where `.dlg-footer { ... }` is defined and must stay.
const scanningState = picker.slice(
  picker.indexOf('export function dialogHost'),
  picker.indexOf('export const DIALOG_CSS'),
);
check('the picker scanning state can be dismissed before the scan returns',
  /dlg-overlay/.test(scanningState) && /\$_dialogOpen = false/.test(scanningState),
  'a user stuck behind a slow scan would have no way out of the dialog');
check('the picker scanning state renders no footer',
  !/dlg-footer/.test(scanningState),
  'the pre-Datastar dashboard has none there, so a footer makes the state 51px taller and unmatchable');

// --- public/ must never reach into server/ ---------------------------------
// The folder layout IS the boundary; they meet only in shared/. A browser file
// importing a server module would also be a runtime break, since public/*.ts is
// type-stripped and served as a CLASSIC script with no module resolution.
// Whatever browser sources exist RIGHT NOW, discovered rather than listed: the
// port deleted two of the three this used to name, so it was checking one file
// while claiming three. A hardcoded list silently shrinks; an empty one would
// pass, because the test is negated and absence reads as success.
const browserSources = readdirSync('public', { withFileTypes: true })
  .filter((e) => e.isFile() && /\.(ts|js)$/.test(e.name) && !e.name.endsWith('.d.ts'))
  .map((e) => `public/${e.name}`);
const browserImports = browserSources.map((f) => readFileSync(f, 'utf8')).join('\n');
check('no browser file imports from server/',
  browserSources.length > 0 && !/from\s+['"][^'"]*\bserver\//.test(browserImports),
  browserSources.length === 0
    ? 'found NO browser sources under public/ — this check read nothing'
    : `public/ and server/ meet only in shared/ (checked ${browserSources.join(', ')})`);

// --- an `index` is meaningless without the `sid` that resolves it ----------
// Row indices are positions in a SNAPSHOT. Every endpoint that takes one calls
// requireItems(req), which reads ?sid=. Omit it and the request 500s in ~20ms
// with "No PR data for sid=(none)" — nothing is patched, the element the test
// waits for never appears, and it presents as a TIMEOUT rather than an error.
// That cost two separate debugging sessions (the scan trigger, then the picker
// button, 144 lines apart in the same file), which is why it is a rule now.
const renderers = ['server/render/row-render', 'server/render/dashboard-html',
                   'server/render/stream-patch', 'server/render/repo-picker-view']
  .map(readIfPresent).join('\n');
const indexCalls = [...renderers.matchAll(/@(?:get|post)\('([^']*\bindex=[^']*)'/g)].map(m => m[1]);
const sidless = indexCalls.filter(u => !/[?&]sid=/.test(u) && !/\$\{[a-zA-Z.]*query\}/.test(u));
check('every @get/@post carrying an index also carries the page query',
  indexCalls.length > 0 && sidless.length === 0,
  sidless.length
    ? `these 500 instantly and patch nothing (need sid= or \${query}): ${sidless.join(', ')}`
    : 'found no index-carrying actions at all, so this check proved nothing');

// --- the ARCHIVE button must actually become clickable ---------------------
// BEHAVIOURAL, not a grep, because the bug was a wrong string comparison that
// every grep would have called fine: the code tested
// `section.startsWith('correspondence')` and NO section is named that — they
// are mentioned / commented-pr / mentioned-issue / commented-issue. The TAB is
// called Correspondence; the sections are not. So the button rendered
// permanently disabled with no handler and clicking it timed out at 15s.
// Calling the real renderer is the only check that could see it.
//
// patchFor WRITES rather than returning frames, so this drives the real SDK
// generator against a stub response and keeps what it wrote. That is strictly
// more than the old `.join('')` did: the assertion now also proves the markup
// survives the wire format the browser actually parses, instead of inspecting
// strings that never went through it. stream()'s onStart runs synchronously, so
// `out` is complete by the time the call returns.
const { patchFor } = await import('../server/render/stream-patch.ts');
const { ServerSentEventGenerator } = await import('@starfederation/datastar-sdk/node');
const archiveFor = (section) => {
  let out = '';
  const req = { method: 'GET', url: '/api/ai-stream?sid=S', on: () => {} };
  const res = { writeHead: () => {}, flushHeaders: () => {}, write: (chunk) => { out += chunk; }, end: () => {} };
  ServerSentEventGenerator.stream(req, res, (patch) => patchFor(
    patch,
    'ai-done',
    { index: 7, statusText: 'ok', statusClass: 'good' },
    { query: 'sid=S', log: '', actions: '', item: { section, html_url: 'https://x/1' } },
  ));
  return out;
};
const CORR = ['mentioned', 'commented-pr', 'mentioned-issue', 'commented-issue'];
const wired = CORR.filter(sec => /correspondence-archive\/archive\?index=7&sid=S/.test(archiveFor(sec)));
check('ai-done wires the ARCHIVE button on every correspondence section',
  wired.length === CORR.length,
  `not wired for: ${CORR.filter(s => !wired.includes(s)).join(', ')} — the button stays disabled and a click times out`);
check('ai-done does NOT wire ARCHIVE on a non-correspondence row',
  !/correspondence-archive\/archive/.test(archiveFor('mine')),
  'a PR row would get an archive action it has no endpoint for');

// --- a backtick in an HTML comment closes the template literal -------------
// buildDashboardHtml is ONE template literal spanning hundreds of lines, so a
// backtick anywhere inside it — including inside an <!-- HTML comment --> —
// ends the string and the rest is parsed as JavaScript. This has now bitten
// three separate times today, and the compiler error points nowhere near the
// cause: you get "';' expected" or "Module declaration names may only use
// quoted strings" several lines LATER. Naming it here turns a confusing
// syntax error into a sentence.
const htmlSrc = readIfPresent('server/render/dashboard-html') || readIfPresent('dashboard-html');
const commentsWithTicks = [...htmlSrc.matchAll(/<!--[\s\S]*?-->/g)]
  .map(m => m[0])
  .filter(c => c.includes('`'));
check('no backticks inside HTML comments in the dashboard template',
  commentsWithTicks.length === 0,
  commentsWithTicks.length
    ? `a backtick here closes the template literal: ${commentsWithTicks[0].replace(/\s+/g, ' ').slice(0, 90)}…`
    : 'found no HTML comments at all, so this check proved nothing');

// --- source must stay VISIBLE TO GIT ---------------------------------------
// `.gitignore` carried an unanchored `data/` for years. The moment the server/
// reorg created server/data/, git stopped seeing the ENTIRE data layer — the
// service, the AI stream, every gh query. `git status` listed nothing, `git add
// -A` would have staged nothing, and a commit would have silently omitted five
// files. Nothing errored. The same rule also hid them from ugrep, which is how
// it was found at all.
const mustBeVisible = ['server/data/github-service', 'server/data/ai-status', 'server/server',
                       'server/render/dashboard-html', 'server/render/stream-patch'];
const invisible = mustBeVisible
  .map((base) => read(base).path)
  .filter((path) => spawnSync('git', ['check-ignore', '-q', path]).status === 0);
check('no source file is invisible to git',
  invisible.length === 0,
  `gitignored, so a commit would silently omit: ${invisible.join(', ')}`);

// --- no silent swallows anywhere -------------------------------------------
// CLAUDE.md: every error bubbles to the rendered report. `.catch(() => value)`
// is the shape that hides one, and eslint's try-catch ban cannot see it.
const sourceFiles = [];
function collect(dir) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'vendor'].includes(e.name)) continue;
    const full = `${dir}/${e.name}`;
    if (e.isDirectory()) collect(full);
    else if (/\.(ts|js)$/.test(e.name) && !e.name.endsWith('.d.ts')) sourceFiles.push(full);
  }
}
for (const dir of ['server', 'public', 'shared']) collect(dir);
const swallows = sourceFiles.filter((f) => /\.catch\(\(\)\s*=>/.test(readFileSync(f, 'utf8')));
check('no `.catch(() => …)` swallow in any source file',
  swallows.length === 0 && sourceFiles.length > 0,
  sourceFiles.length === 0
    ? 'walked no source files at all, so this check proved nothing'
    : `swallows in: ${swallows.join(', ')}`);

// --- a double quote inside a data-* value closes the attribute -------------
// Datastar expressions live in double-quoted HTML attributes, so ANY double
// quote inside one truncates it there. The failure is total and silent in the
// markup: `data-signals="{tab: ["` is what the browser receives, Datastar
// reports "Unexpected token ')'" from a compile step nobody is watching, and
// every signal on the page — tabs, folds, toasts, both dialogs — never exists.
// Caused once by an innocent-looking JSON.stringify(TABS).
const renderedForQuotes = readIfPresent('server/render/dashboard-html')
  + readIfPresent('server/render/row-render')
  + readIfPresent('server/render/repo-picker-view')
  + readIfPresent('server/render/correspondence-view');
// escapeHtml() turns a double quote into &quot;, so a wrapped stringify is
// safe. Only an UNWRAPPED one closes the attribute.
const jsonInAttr = [...renderedForQuotes.matchAll(/data-[a-z:-]+="[^"\n]*JSON\.stringify/g)]
  .map(m => m[0])
  .filter(hit => !/escapeHtml\(/.test(hit));
check('no JSON.stringify inside a data-* attribute value',
  jsonInAttr.length === 0,
  `double quotes close the attribute: ${jsonInAttr.join(' | ')}`);

// --- the inline-script guard, which NO dev-server check can reach ----------
// server.ts only calls assertNoInlineScripts() when COVERAGE is on, and COVERAGE
// is on only under TWIN_SERVERS. So an inline <script> renders perfectly on the
// :7777 dev server and 500s the instant it reaches a container — "live checks
// green" is true and structurally blind to it. That cost a rebuild.
//
// This calls the REAL guard on a REAL render rather than re-implementing its
// regex, so it cannot drift from the thing it is standing in for.
const { buildDashboardHtml } = await import('../server/render/dashboard-html.ts');
const { assertNoInlineScripts } = await import('../server/lib/coverage.ts');
const fixtureRow = {
  repo: 'me/x', number: 1, title: 't', html_url: 'https://x/1',
  author: 'a', days: 1, state: 'open', section: 'mine',
};
const rendered = buildDashboardHtml(
  [fixtureRow], [], [], [], [], [], [], [], '2026-01-01', null,
  {
    repoColorMap: {}, installedIDEs: [{ name: 'VS Code', cmd: 'code' }], period: '30d',
    ghUsername: 'u', archivedUrls: {}, autoUnarchivedUrls: [], unimportantUrls: {},
    markedImportantUrls: [], checkoutItems: [], pageQuery: 'sid=t',
  },
);
// The guard THROWS, and try-catch is banned here, so the rejection is turned
// into a value the same way the app does it — with .then/.catch.
const inlineScriptError = await Promise.resolve()
  .then(() => { assertNoInlineScripts(rendered); return ''; })
  .catch((e) => e.message);
check('the rendered page has no inline <script> (the container-only guard)',
  inlineScriptError === '',
  inlineScriptError);

// --- a role is a promise: ship the whole contract or none of it ------------
// `role="tab"` tells a screen reader "this is a tab, 1 of 4, activate it". With
// the roles but none of the states, all of that is a lie: the keyboard cannot
// reach a <span>, nothing says which panel a tab controls, and the panel does
// not name its tab. That is WORSE than the plain span it replaced, which
// promised nothing. Checked against the RENDER, so it cannot pass on intent.
const roleTabs = [...rendered.matchAll(/<span[^>]*role="tab"[^>]*>/g)].map(m => m[0]);
const panels = [...rendered.matchAll(/<div[^>]*role="tabpanel"[^>]*>/g)].map(m => m[0]);
const idOf = (tag, attr) => (tag.match(new RegExp(attr + '="([^"]+)"')) || [])[1];
const brokenTabs = roleTabs.filter(t =>
  !idOf(t, 'aria-controls') || !idOf(t, 'tabindex') || !/data-attr:aria-selected/.test(t)
  || !rendered.includes(`id="${idOf(t, 'aria-controls')}"`));
const brokenPanels = panels.filter(pn =>
  !idOf(pn, 'aria-labelledby') || !rendered.includes(`id="${idOf(pn, 'aria-labelledby')}"`));
check('every role="tab" carries aria-controls, tabindex and aria-selected, and resolves',
  roleTabs.length > 0 && brokenTabs.length === 0,
  roleTabs.length === 0 ? 'found no tabs at all, so this proved nothing'
    : `${brokenTabs.length} incomplete: a screen reader announces a tab the keyboard cannot use`);
check('every role="tabpanel" names its tab with a resolvable aria-labelledby',
  panels.length > 0 && brokenPanels.length === 0,
  `${brokenPanels.length} panels do not say which tab produced them`);

// --- persisting a state change is not the same as SHOWING it ---------------
// The AI can judge a correspondence row trivial; the server then writes it to
// correspondence-unimportant.json. Writing the file is invisible: the row stays
// on screen until something redraws it. The browser used to do that by hand in
// four separate statements, and the port dropped all four — control hid the rows,
// experiment did not, and every Correspondence capture came out 10-13% different
// because the page was 377px taller on one side.
//
// So the redraw must reach the OPEN page: ai-status has to hand the callback the
// live stream's patcher, and the callback has to draw the correspondence rows on
// it. Either half alone is the same bug with extra steps.
//
// This read `writeFrames(onMarkUnimportant(...))` plus a `return
// correspondencePatches(...)` until the SDK swap, when patches stopped travelling
// as strings somebody had to remember to write. The generator writes as it goes,
// so what needs asserting now is that the callback is handed the stream at all.
const aiStatusSrc = readIfPresent('server/data/ai-status');
const serverSrc = readIfPresent('server/server');
check('auto-archive redraws the rows it hides, not just the file it writes',
  // ai-status must CALL it with the patcher, and server.ts must redraw through it.
  // Writing the file is invisible; the row stays on screen until something patches.
  /onMarkUnimportant\(\s*patch,/.test(aiStatusSrc)
  && /onMarkUnimportant[\s\S]{0,900}?correspondencePatches\(\s*patch,/.test(serverSrc),
  'the row is persisted as unimportant but never re-rendered, so it stays visible on one side only');

// --- the hover tooltip shows the same log, and is a SEPARATE element -------
// #ai-log is display:none and sits at the bottom of the cell; .prompt-tooltip is
// what a hover actually reveals. The browser used to keep them in step in the
// ai-log handler; the port dropped that half and the tooltip was permanently
// EMPTY on the experiment side while control filled it. Behavioural, because the
// two selectors are built from template literals a grep reads as one string.
const logTargets = [];
patchFor({ patchElements: (_h, o) => logTargets.push(o?.selector ?? '(outer)'), patchSignals: () => {} },
  'ai-log', { index: 3, text: 'x' }, { query: 'sid=S', log: '', actions: '' });
check('ai-log fills BOTH the log and the hover tooltip',
  logTargets.includes('#ai-log-3') && logTargets.includes('#prompt-tooltip-3'),
  `only patched ${logTargets.join(', ')} — a tooltip nothing writes to renders empty`);

// --- the scanning dialog must not depend on a response ---------------------
// If #dialog-host ships EMPTY and the scanning state arrives as the first write
// of /api/repo-picker, then "the dialog is open" needs a network round-trip:
// the user waits on a blank screen, and a test that holds that request to
// photograph the scanning state gets no dialog at all because the server never
// runs. Shipping the state in the page makes it unraceable.
const host = readIfPresent('server/render/repo-picker-view');
const hostFn = host.slice(host.indexOf('export function dialogHost'));
check('the dialog host ships with its scanning state, not empty',
  /dlg-modal/.test(hostFn) && /dlg-footer/.test(hostFn) && /Scanning local repositories/.test(hostFn),
  'an empty host makes the scanning dialog depend on a response that a test can hold away');

// --- no write-only fields on a stream event --------------------------------
// shared/types.ts says it outright: "nothing asserts that a field written by
// ai-status.ts is one stream-patch.ts reads". That gap is not theoretical. The
// ai-done event carried `autoArchive` for a whole day; the server persisted it,
// NOTHING redrew the row, and control hid AI-judged-trivial rows while
// experiment kept showing them — 377px of height difference and a 10-13%
// mismatch on every Correspondence viewport. The field looked load-bearing, so
// nobody suspected it.
//
// patchFor is the ONLY consumer of these payloads, so a declared field it never
// reads is by definition dead — and worse, it is a lie about what sending the
// event does.
//
// 'auto-unarchive' and 'reset-unimportant' are excluded on purpose: their `url`
// is consumed by ai-status's own callbacks (onAutoUnarchive / onResetUnimportant),
// never by the renderer, and patchFor draws nothing for them by design.
const typesSrc = readIfPresent('shared/types');
const patchSrc = readIfPresent('server/render/stream-patch');
const eventFields = [];
// DERIVED, not hardcoded. The list used to name four interfaces literally, and
// `if (body)` skipped any that had gone — so when AiPhaseEvent was deleted this
// invariant quietly dropped to three interfaces and kept reporting PASS. A check
// that silently narrows its own scope is worse than no check.
const eventIfaces = [...typesSrc.matchAll(/^export interface (\w+Event) \{/gm)].map((m) => m[1]);
for (const iface of eventIfaces) {
  const body = typesSrc.match(new RegExp(`export interface ${iface} \\{([\\s\\S]*?)\\n\\}`));
  if (body) for (const m of body[1].matchAll(/^\s*(\w+)\??:/gm)) eventFields.push(`${iface}.${m[1]}`);
}
// The two payloads declared inline in the AiStreamEvents map.
for (const name of ['ai-log', 'syscall']) {
  const inline = typesSrc.match(new RegExp(`'${name}':\\s*\\{([^}]*)\\}`));
  if (inline) for (const m of inline[1].matchAll(/(\w+)\??:/g)) eventFields.push(`${name}.${m[1]}`);
}
const unread = eventFields.filter((qualified) => {
  const field = qualified.split('.')[1];
  return !new RegExp(`\\bd\\.${field}\\b`).test(patchSrc);
});
check('every field on a stream event is read by the renderer',
  eventIfaces.length >= 3 && eventFields.length > 10 && unread.length === 0,
  eventIfaces.length < 3 || eventFields.length <= 10
    ? `only parsed ${eventIfaces.length} interfaces / ${eventFields.length} fields, so this proved nothing`
    : `written but never rendered, so setting them does nothing: ${unread.join(', ')}`);

// --- warm-cache must lift BOTH visreg gates ---------------------------------
// Its screenshots are a by-product: both sides are captured while the cache is
// still filling, so their rows legitimately differ. mismatchThreshold is a
// ratio; maxNumDiffPixels is an absolute count (default 50) checked
// INDEPENDENTLY, so relaxing one still fails the test. Lost to three reverts
// already, each costing a full cold-cache run.
const warmCache = readIfPresent('ab-tests/warm-cache.abtest');
check('warm-cache lifts BOTH visreg gates, not just the ratio',
  /mismatchThreshold/.test(warmCache) && /maxNumDiffPixels/.test(warmCache),
  'warm-cache fails on an absolute pixel count its own comment says is irrelevant');

// --- UI signals stay OUT of every request body ------------------------------
// Datastar serializes the whole signal store into every @get/@post. The client
// bundle's own default is `exclude: /(^|\.)_/`, so an underscore-prefixed name
// is the ONLY thing that keeps a signal in the browser. A leading underscore on
// a root also drops its whole subtree, which is why `_fold` needs no change to
// its nine nested keys.
//
// Bare names are therefore a deliberate, checked exception: a signal is bare
// ONLY if the server actually reads it back. Both directions are asserted, so a
// name added to the allowlist without a matching reader fails just as loudly as
// a signal that forgot its underscore.
const BARE_OK = ['clonePath'];
const sigDecl = (dashboard.text.match(/<body data-signals="\{([\s\S]*?)\}"/) || [])[1] || '';
const rootKeys = [...sigDecl.matchAll(/(?:^|,)\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/g)]
  .map((m) => m[1]);
const leaked = rootKeys.filter((k) => !k.startsWith('_') && !BARE_OK.includes(k));
check('every UI-only signal is _-prefixed, so it is not uploaded on every request',
  rootKeys.length >= 10 && leaked.length === 0,
  rootKeys.length < 10
    ? `only parsed ${rootKeys.length} root signals, so this proved nothing`
    : `uploaded in every request body for nothing: ${leaked.join(', ')}`);

const serverText = read('server/server').text;
const unreadBare = BARE_OK.filter((k) => !new RegExp(`data\\.${k}\\b`).test(serverText));
check('every bare (uploaded) signal is actually read by the server',
  unreadBare.length === 0,
  `allowlisted as bare but nothing reads it, so it should be _-prefixed: ${unreadBare.join(', ')}`);


// --- event modifiers use __, never a dot ------------------------------------
// 1.0.3 parses an attribute name as `name.split("__")` for modifiers, then
// `split(/:(.+)/)` for plugin:key, and each modifier's ARGS on ".". So
// `data-on-intersect.once` resolves to a plugin literally named
// "on-intersect.once" (which does not exist) and `data-on:input.debounce_300ms`
// becomes the event key "input.debounce_300ms". Both are accepted by the DOM,
// produce no console error, and simply never fire. Upstream's own docs use the
// dot form, so this is easy to copy in.
const dotMod = [...allMarkup.matchAll(/data-(on[a-z-]*(?::[a-z]+)?)\.([a-z_0-9]+)/g)]
  .map((m) => `data-${m[1]}.${m[2]}`);
check('event modifiers use __, not a dot (a dot is silently dead in 1.0.3)',
  dotMod.length === 0,
  `parses as a plugin/key that does not exist, so it never fires: ${[...new Set(dotMod)].join(', ')}`);


// --- a declared signal that nothing reads is a write that does nothing -------
// The mirror of the stream-event invariant above, for the OTHER channel. The
// server can patch a signal that no expression reads, and it fails exactly as
// quietly: the frame goes over the wire, the store updates, the page does not
// move, and nothing anywhere errors. `_syncDiverged` lived like that — set by
// /api/repo-sync on a diverged checkout, read by nobody, while the actual
// "diverged - resolve manually" text came from the re-scanned clone.divergeStatus.
//
// Expressions live across ALL the render files, so the corpus has to be all of
// them or this reports false deaths.
const signalMarkup = ['dashboard-html', 'row-render', 'repo-picker-view', 'correspondence-view']
  .map((f) => read(`server/render/${f}`).text).join('\n');
const declLine = (dashboard.text.match(/<body data-signals="\{([\s\S]*?)\}"/) || [])[1] || '';
const declared = [...declLine.matchAll(/(?:^|,)\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/g)].map((m) => m[1]);
const unreadSignals = declared.filter((name) => {
  const uses = signalMarkup.split(`$${name}`).length - 1;
  return uses === 0;
});
check('every declared signal is read by at least one expression',
  declared.length >= 10 && unreadSignals.length === 0,
  declared.length < 10
    ? `only parsed ${declared.length} signals, so this proved nothing`
    : `declared and patched but never read, so writing them does nothing: ${unreadSignals.join(', ')}`);


// --- every SSE stream must pass onError -------------------------------------
// Omitting onError is not a degraded error message, it is a CRASH: the SDK does
// `res.end(); throw`, any outer catch then writes to an ended response, and the
// resulting ERR_STREAM_WRITE_AFTER_END is emitted on the ServerResponse where
// nothing catches it — the process exits. Meanwhile the browser holds a 200 with
// a truncated stream and shows the user nothing. This was fixed by hand three
// times (sendPatches, /api/repo-picker, the AI stream) before becoming a rule.
//
// Balanced parens, NOT a fixed window: a first attempt at this scan grepped 16
// lines after each call and wrongly reported a covered site as uncovered,
// because that callback is longer than 16 lines. A window silently under-reports
// on exactly the long call sites most likely to have been missed.
const streamCallFiles = ['server/server', 'server/data/ai-status', 'server/render/stream-patch'];
const streamCalls = [];
for (const base of streamCallFiles) {
  const src = readIfPresent(base);
  const needle = 'ServerSentEventGenerator.stream(';
  let at = src.indexOf(needle);
  while (at !== -1) {
    let depth = 0, end = at + needle.length - 1;
    for (let i = at + needle.length - 1; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')') { depth--; if (depth === 0) { end = i; break; } }
    }
    const call = src.slice(at, end + 1);
    streamCalls.push({ file: base, hasOnError: /\bonError\s*:/.test(call) });
    at = src.indexOf(needle, end);
  }
}
const uncoveredStreams = streamCalls.filter((c) => !c.hasOnError).map((c) => c.file);
check('every ServerSentEventGenerator.stream passes onError',
  streamCalls.length >= 3 && uncoveredStreams.length === 0,
  streamCalls.length < 3
    ? `only found ${streamCalls.length} stream call sites, so this proved nothing`
    : `stream(s) without onError — a failure there exits the process: ${uncoveredStreams.join(', ')}`);


// --- background work must yield to work someone is waiting on -------------
// The prefetch sweep and the AI stream each run 8 concurrent claude calls, so a
// page being served could put 16 in flight through ONE host proxy. Measured
// consequence: 6 rows finished in 600s and 13 never started — on the experiment
// side only, because control is pinned to a build with no prefetch and so never
// competed with itself. A background pass has no deadline; a row on screen does.
const svc = readIfPresent('server/data/github-service');
const ai = readIfPresent('server/data/ai-status');
check('the prefetch sweep yields while a stream is serving rows',
  /while \(liveAiDemand > 0\)/.test(svc)
  && /beginLiveAi\(\)/.test(ai) && /endLiveAi\(\)/.test(ai),
  'prefetch and the stream would run 16 concurrent claude calls through one proxy and starve the rows on screen');

// --- no render path may ignore a prefetched status -------------------------
// The service prefetches AI statuses so a page renders FINISHED on first paint.
// A render path that hardcodes {kind:'loading'} silently discards that for its
// section, and the page still looks plausible — just permanently loading.
//
// This cost four rounds: row-render.ts rendered correspondence rows with a
// hardcoded loading state while dashboard-html rendered PRs and issues
// conditionally. Three successive fixes moved the number by EXACTLY ZERO,
// because each cause was individually sufficient to hide the others. A fix that
// changes nothing means you have found A cause, not THE cause.
const rowRender = readIfPresent('server/render/row-render');
const dashHtml = readIfPresent('server/render/dashboard-html');
const honoursPrefetch = (src) => /aiStatus/.test(src);
check('every first-paint status renderer honours a prefetched status',
  honoursPrefetch(rowRender) && honoursPrefetch(dashHtml),
  'a renderer hardcoding {kind:\'loading\'} leaves its section permanently loading');

// --- the write stub must catch BOTH architectures' URL shapes ---------------
// control POSTs /api/correspondence-unimportant (action in the body); the
// servicified side POSTs /api/correspondence-unimportant/restore. A stub group
// ending at `?` or end-of-string matched only control, so every triage test
// wrote for real on ONE side. The twins then disagreed on which rows were
// archived — 11 unimportant vs 8 — for the rest of the run, which reads as an
// AI-caching problem and is not one.
const sharedTs = readIfPresent('ab-tests/shared');
check('the mutating-endpoint stub covers sub-path writes',
  /MUTATING_ENDPOINT_ROUTE[\s\S]{0,400}\[\/\?#\]/.test(sharedTs),
  'a /restore sub-path dodges the stub, so one twin mutates real data and the two drift apart');

// Every test that clicks a correspondence write button needs BOTH halves:
// allowCorrespondenceWrites (or the write is stubbed and proves nothing) and
// startOwnRunDirectory (or it writes into the shared data/ dir and poisons
// every test that runs after it).
const manageTs = readIfPresent('ab-tests/correspondence-manage.abtest');
const clickingTests = manageTs.split(/^abTest\(/m).slice(1)
  .filter((body) => /\.unarchive-btn'\)\.click\(\)|clickFirstArchive\(/.test(body));
check('every correspondence click-test writes into its own run directory',
  clickingTests.length > 0 && clickingTests.every((body) =>
    /writableRun\.beforeNavigate|shared: writableRun/.test(body) && /startOwnRunDirectory\(page\)/.test(body)),
  'a click-test without both halves either proves nothing (stubbed) or pollutes the shared data/ dir');

// --- prefetched auto-archive must reach EVERY data directory ----------------
// The prefetch runs outside any request, so it cannot know which directory a
// page will read. Writing its decisions only to data/ left every ?test_run_id
// directory empty, and the twins disagreed on which rows were hidden.
const srv = readIfPresent('server/server');
check('auto-archive decisions are materialised for the rows the page shows',
  /applyAutoArchive\(dataDir, new Set\(/.test(srv)
  && /if \(!shown\.has\(d\.url\)\) continue;/.test(srv),
  'unscoped, a 7-day page advertises unimportant rows it does not contain; unapplied, a ?test_run_id dir stays empty');

// computeItemStatus can blank item.html_url, so anything the sweep needs from
// the item must be read BEFORE the await. Reading it after dropped 10 of 11
// auto-archive decisions, and the only symptom was rows staying on screen.
check('the sweep reads the item\'s identity before computeItemStatus mutates it',
  /const archive = \{[\s\S]{0,300}?const status = await computeItemStatus/.test(svc)
  && !/autoArchived\.set\(item\.html_url/.test(svc),
  'reading item.html_url after the await silently skips the decision');

// --- the repo-sync dry run is TWIN_SERVERS-only ----------------------------
// disable_git_checkout_mutations_for_tests makes /api/repo-sync report success without running git. That exists
// so an A/B run can photograph the post-checkout row without moving one of the
// user's real clones. Ungated, a stray `?disable_git_checkout_mutations_for_tests=1` would silently turn every
// checkout into a no-op that still claims it worked.
check('the repo-sync dry run cannot fire outside TWIN_SERVERS',
  /const skipGitMutations =[\s\S]{0,120}TWIN_SERVERS === 'true'[\s\S]{0,80}disable_git_checkout_mutations_for_tests/.test(srv),
  'a checkout would report success without touching the branch');

// --- the suite must not rewrite the nav-tab counts -------------------------
// Those counts are the app's own answer to "how many rows survived the AI's
// unimportant judgement". Overwriting them with "(0)" made the nav bar — which
// rides along on every [document] capture — incapable of failing. The counts
// separated because the pre-Datastar side judges rows lazily, so the fix is to
// fire its observers (triggerLazyRows), not to edit what it printed.
check('the nav-tab counts are never rewritten',
  !/nav-tab[\s\S]{0,200}replace\([\s\S]{0,40}\(0\)/.test(sharedTs)
  // What makes the two sides agree: settleAi posts every row's data-idx, so the
  // lazily-judging side judges the whole list rather than what fits on screen.
  && /querySelectorAll\('tr\[data-idx\]'\)/.test(sharedTs)
  && /ai-enqueue/.test(sharedTs),
  'pinning the counts blinds every document capture to a real regression in them');

// --- a prefetched status must not outlive the day count it quotes ----------
// The prompt says "Days since last update: N" and the answer quotes it back.
// An item older than a week is on the daily tier, so once midnight moves N the
// held answer keeps yesterday's wording while a dashboard that judges on demand
// uses today's — "17 days ago" against "18 days", on every capture that shows
// the row.
check('a changed day count re-judges the row',
  /aiJudgedDays/.test(svc)
  && /judgedDays !== undefined && judgedDays !== item\.days/.test(svc),
  'a status older than midnight keeps quoting the wrong age');

let failed = 0;
for (const r of results) {
  if (!r.pass) failed++;
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : `\n        WHY: ${r.why}`}`);
}
console.log(`\n${results.length - failed}/${results.length} invariants hold`);
process.exit(failed ? 1 : 0);
