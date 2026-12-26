#!/usr/bin/env node
// Invariants that are INVISIBLE unless you know to look, each of which was a
// live bug that someone already paid for. They are asserted here rather than
// remembered, because every one of them fails SILENTLY: nothing errors, the page
// just quietly does the wrong thing.
//
// Run: node bin/check-invariants.mjs
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { spawnSync } from 'node:child_process';

// A check that greps a path that no longer exists PASSES VACUOUSLY — "pattern
// absent" is the success condition for half of these. So fail loudly when a
// file is missing.
function read(path) {
  if (!existsSync(path)) throw new Error(`INVARIANT FILE MISSING: ${path} — a check that cannot find its file is not a pass`);
  return readFileSync(path, 'utf8');
}

const results = [];
const check = (name, pass, why) => results.push({ name, pass, why });

const dashboard = read('server/render/dashboard-html.ts');
const rowRender = read('server/render/row-render.ts');
const picker = read('server/render/repo-picker-view.ts');
const popup = read('server/render/correspondence-view.ts');
const patchSrc = read('server/render/stream-patch.ts');
// A tmux client's attach is not typing: a VS Code window reconnecting after sleep started a work timer (2026-12-05).
{
  const tmuxSrc = readFileSync(new URL('../server/data/tmux.ts', import.meta.url), 'utf8');
  check('a tmux client attaching does not count as typing',
    /#\{client_created\}/.test(tmuxSrc) && /Number\(at\) > Number\(created\) \+ ATTACH_SECONDS/.test(tmuxSrc));
}
// The line typed on is read from the screen, frames and prompt sign off: a password the terminal hides is never on it.
{
  const { typedLine } = await import('../server/data/tmux.ts');
  check('the typed line drops an input box frame and the prompt sign',
    typedLine('│ > make it   blue          │') === 'make it blue' && typedLine('❯ git status') === 'git status' && typedLine('   ') === ''
      && typedLine('sh-3.2$ alala oohoo') === 'alala oohoo' && typedLine('me@mac ~/repo % echo a > b') === 'echo a > b' && typedLine('│ >  │') === '');
}
const banner = read('public/error-banner.ts');
const aiStatus = read('server/data/ai-status.ts');
const svc = read('server/data/github-service.ts');
const srv = read('server/server.ts');
const types = read('shared/types.ts');
const sharedTs = read('ab-tests/shared.ts');
const proxy = read('twin-servers/host-cmd-proxy.mjs');
const sshView = read('server/render/ssh-view.ts');
const skillsView = read('server/render/skills-view.ts');
const allMarkup = dashboard + rowRender + picker + popup + sshView + read('server/render/terminal-view.ts') + read('server/render/artifact-view.ts') + skillsView + read('server/render/prompt-view.ts') + read('server/render/checkout-actions-view.ts') + read('server/render/host-view.ts') + read('server/render/new-project-view.ts');

// --- a dead request must be LOUD on failure, SILENT on navigation ----------
// A non-2xx on an SSE endpoint is fatal and Datastar's retry:'auto' does NOT
// retry 4xx — it discards the body unread and resolves as success. Listening
// only for retries-failed left a page hanging at "queued..." with a clean
// console. But the fix must not overshoot: a reload also cuts every open
// request, and firing the banner there is the cry-wolf that stops people
// reading it. Both halves, or it is broken in one direction or the other.
check('a dead request still reaches console.error',
  /data-on:datastar-fetch="[^"\n]*console\.error\(/.test(dashboard),
  'console.error is what raises the sticky banner');
check('both fatal shapes are loud: retries-failed AND a 4xx',
  /retries-failed/.test(dashboard) && /detail\.type === 'error'/.test(dashboard),
  'a 4xx is not retried and resolves as success; only retries-failed would leave it silent');
check('a dead request is silenced on NAVIGATION only',
  /\$_leaving/.test(dashboard) && /pagehide/.test(dashboard) && /beforeunload/.test(dashboard),
  'without the guard the banner fires on every reload');

// --- the row cell says "see dev console"; something must PUT it there -------
// A patch can change the DOM but cannot write to the console, and console.error
// is what error-banner.ts patches to raise the sticky banner. So the signal is
// the TRANSPORT: the only way the error text reaches the place the cell tells
// the user to look. It shipped once as a bare `true`, read nowhere: rows said
// "failed — see dev console" over an empty console.
check('the _streamError signal is both carried and read',
  /patchError\(patch, `\$\{err\.stack/.test(patchSrc) && /_streamError: '' \}\);\s*signals\(patch, \{ _streamError: message \}\)/.test(patchSrc)
  && /console\.error\(\$_streamError\)/.test(dashboard),
  'a row that says "see dev console" must have put something in the console');

// --- a <script> that 404s never reaches window.onerror ----------------------
// If the datastar bundle fails to serve, the page renders fine and every
// interaction is silently dead. Element error events do not bubble.
check('error-banner listens for script load failures in the CAPTURE phase',
  /addEventListener\(\s*['"]error['"][\s\S]{0,400}?\btrue\s*\)/.test(banner)
  && /instanceof\s+HTMLScriptElement/.test(banner),
  'element error events do not bubble to window.onerror');

// --- every action tells the user it is running, and what failed -------------
// A click whose request failed used to raise only "There are errors in dev
// console" — easy to miss behind a dialog — and a click still running looked
// exactly like one that did nothing (the skill Apply, 2026-12-04).
check('a failure pops up with its message above every dialog, and a running request spins next to what was clicked',
  /popup\.id = '_errPopup'/.test(banner) && /setAttribute\('role', 'alert'\)/.test(banner)
    && /z-index: 2147483000/.test(banner)
    && /console\.error = \(\.\.\.args: unknown\[\]\) => \{ origError\.apply\(console, args\); report\(args\); \}/.test(banner)
    && /addEventListener\('datastar-fetch'/.test(banner)
    && /type === 'started' && control\) mark\(control, 1\)/.test(banner) && /type === 'finished' && control\) mark\(control, -1\)/.test(banner)
    && /type === 'error'\) console\.error/.test(banner) && /type === 'retries-failed'\) console\.error/.test(banner)
    && /\[data-ghd-busy\]::after/.test(banner)
    // A form field draws no ::after: its spinner goes on its label or row (a select's too).
    && /el instanceof HTMLSelectElement\) return el\.closest\('label'\) \?\? el\.parentElement/.test(banner),
  'the user clicks, nothing visible happens, and a failure is one red line at the top of the page');
check('every page loads the error popup and logs the server\'s errors, and none uses alert()',
  ['dashboard-html.ts', 'tray-html.ts', 'terminals-page-html.ts'].every((file) => {
    const page = read(`server/render/${file}`);
    return /error-banner/.test(page) && /data-effect="\$_streamError && console\.error\(\$_streamError\)"/.test(page);
  }) && !readdirSync(new URL('../server/render/', import.meta.url)).some((file) => /\balert\(/.test(read(`server/render/${file}`))),
  'a page where a failed click says nothing, or a modal alert() that blocks the whole page');

// --- never answer confidently when you do not know --------------------------
check('gh pr list has no `.catch(() => \'[]\')`',
  !/catch\(\(\)\s*=>\s*['"]\[\]['"]\)/.test(aiStatus),
  'no-PR is already exit 0 with []; that catch only ever hid real failures');
check('branch lookup matches "Branch not found", not a bare HTTP 404',
  /Branch not found/.test(aiStatus) && !/\/HTTP 404\//.test(aiStatus),
  'a lost-access repo also 404s; matching the code swallows it');

// --- Datastar-specific traps, all silent ------------------------------------
check('no `$el` in a data-on expression (v1.0.3 binds `el`)',
  !/data-on:[a-z_:-]+=(?:"[^"\n]*|\{[^\n]*)\$el\b/.test(allMarkup),
  '$el parses as a signal, evaluates undefined, and fails silently');
check('no bare boolean data-attr:aria-* (renders aria-x="")',
  [...allMarkup.matchAll(/data-attr:aria-[a-z]+=([^\n]*)/g)].every((m) => /\?[^\n]*'(true|false)'/.test(m[1])),
  'Datastar renders booleans like `disabled`; ARIA needs the literal string');
// `data-on-intersect.once` resolves to a plugin that does not exist: accepted by
// the DOM, no console error, never fires. Upstream's docs use the dot form.
const dotMod = [...allMarkup.matchAll(/data-(on[a-z-]*(?::[a-z]+)?)\.([a-z_0-9]+)/g)].map((m) => `data-${m[1]}.${m[2]}`);
check('event modifiers use __, not a dot (a dot is silently dead in 1.0.3)',
  dotMod.length === 0,
  `parses as a plugin/key that does not exist, so it never fires: ${[...new Set(dotMod)].join(', ')}`);
// The CLASS, not the text: settleAi selects `.status-text.loading,
// .status-loading` and has never read the words.
check('settleAi markers survive: status-text plus the loading class',
  /status-text/.test(allMarkup) && /\bloading\b/.test(allMarkup),
  'ab-tests/shared.ts waits on these; dropping them hangs the suite to timeout');

// --- every callback URL carries the page query -----------------------------
// The write endpoints resolve their data directory from ?test_run_id, so a URL
// missing it writes an A/B run's archive into the container's real data/ and
// the run reads back something it never wrote. href() is the one place that
// appends it, so no data-* action may spell a URL by hand.
const handSpelled = [...allMarkup.matchAll(/@(?:get|post)\('\/api\/[^']*'/g)].map((m) => m[0]);
const viaHref = [...allMarkup.matchAll(/@(?:get|post)\('\$\{href\(/g)].length;
check('every callback URL goes through href(), so it carries the page query',
  viaHref >= 8 && handSpelled.length === 0,
  viaHref < 8 ? `only ${viaHref} href() actions found, so this proved nothing`
    : `spelled by hand, so they lose ?test_run_id: ${handSpelled.join(', ')}`);

// --- every <script src> the page emits must exist on disk -------------------
// The static route serves by REQUESTED PATH with no .js -> .ts fallback, so a
// rename that misses the tag 404s the script and the page has no behaviour.
const emittedSrcs = [...dashboard.matchAll(/src="\/public\/([^"]+)"/g)].map((m) => m[1]);
const missingSrcs = emittedSrcs.filter((rel) => !existsSync(`public/${rel}`));
check('every <script src> the page emits exists in public/',
  emittedSrcs.length > 0 && missingSrcs.length === 0,
  missingSrcs.length ? `404 on next load: ${missingSrcs.join(', ')}` : 'found no /public/ script tags at all');

// --- the picker dialog must be USABLE before its scan finishes --------------
// The page SHIPS the scanning state (dialogHost), so a test can hold the scan
// request and still photograph it, and the overlay dismisses it — the old
// dashboard renders no footer there, and a footer made the state 51px taller.
const hostFn = picker.slice(picker.indexOf('export function dialogHost'), picker.indexOf('export const DIALOG_CSS'));
check('the dialog host ships with its scanning state, dismissable, with no footer',
  /const SCANNING = \([\s\S]{0,300}Scanning local repositories/.test(picker) && hostFn.includes('+ SCANNING') && /dlg-overlay/.test(hostFn)
  && /\$_dialogOpen = false/.test(hostFn) && !/dlg-footer/.test(hostFn),
  'an empty host makes the scanning dialog depend on a response a test can hold away; a footer makes it unmatchable');

// --- public/ must never reach into server/ ---------------------------------
// public/*.ts is type-stripped and served as a CLASSIC script with no module
// resolution, so this would also be a runtime break.
const browserSources = readdirSync('public', { withFileTypes: true })
  .filter((e) => e.isFile() && /\.(ts|js)$/.test(e.name) && !e.name.endsWith('.d.ts'))
  .map((e) => `public/${e.name}`);
const browserImports = browserSources.map((f) => readFileSync(f, 'utf8')).join('\n');
check('no browser file imports from server/',
  browserSources.length > 0 && !/from\s+['"][^'"]*\bserver\//.test(browserImports),
  browserSources.length === 0 ? 'found NO browser sources under public/' : 'public/ and server/ meet only in shared/');

// --- the ARCHIVE button must actually become clickable ---------------------
// BEHAVIOURAL, not a grep, because the bug was a wrong string comparison every
// grep would have called fine: `section.startsWith('correspondence')`, and NO
// section is named that. The button rendered permanently disabled.
const { statusCell, ctxFor } = await import('../server/render/row-render.ts');
const verdict = { statusText: 'ok', statusClass: 'good', correspondence: null, autoArchive: false, lastCommentAt: null,
  branch: 'b', headRefOid: null, failing: [], prContext: '', updatedAt: 'u', days: 1, at: 0 };
const cellFor = (section) => {
  const item = { section, html_url: 'https://x/1', repo: 'me/x', number: 1, title: 't', updated_at: 'u', days: 1, ai: verdict };
  return statusCell(item, ctxFor(item, 'test_run_id=deadbeef', []));
};
const CORR = ['mentioned', 'commented-pr', 'mentioned-issue', 'commented-issue'];
const wired = CORR.filter((sec) => /correspondence-archive\/archive\?key=[^']*&test_run_id=deadbeef'/.test(cellFor(sec)));
check('a judged correspondence row has a live ARCHIVE button, in every section',
  wired.length === CORR.length,
  `not wired for: ${CORR.filter((s) => !wired.includes(s)).join(', ')} — the button stays disabled and a click times out`);
check('a PR row gets no ARCHIVE button',
  !/correspondence-archive\/archive/.test(cellFor('mine')),
  'a PR row would get an archive action it has no endpoint for');

// --- the gear next to a status opens the prompt behind it --------------------
// The row names ITSELF, not a prompt: which prompt wrote a status (haiku's, or
// opus's once the in-depth judge has spoken) is the service's to say.
const cell = cellFor('mine');
check('a status cell has a gear that asks for its row\'s prompt through href(), and no copy-prompt button',
  /data-testid="prompt-gear"[^>]*data-on:click="@get\('\/api\/prompt-editor\?key=[^']*&test_run_id=deadbeef'\)"/.test(cell)
  && !/copy-prompt|ai-log/.test(cell + srv + dashboard)
  && /const wanted = id \?\? this\.promptOf\(item!\);/.test(svc) && /githubService\.promptFor\(/.test(srv) && !/promptOf|promptIdFor/.test(srv),
  'the gear is gone or hand-spelled, the removed copy-prompt button is back, or the view decides which prompt a row used');

// --- source must stay VISIBLE TO GIT ---------------------------------------
// `.gitignore` carried an unanchored `data/` for years; the moment server/data/
// existed, git stopped seeing the entire data layer and nothing errored.
const invisible = ['server/data/github-service.ts', 'server/data/ai-status.ts', 'server/server.ts',
  'server/render/dashboard-html.ts', 'server/render/stream-patch.ts']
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
  sourceFiles.length === 0 ? 'walked no source files at all' : `swallows in: ${swallows.join(', ')}`);

// A port opens at its own number on every machine or fails (the user, 2026-12-16): an agent's address with its
// own host name and that port then opens wherever the user looks from. No search for the next free number.
check('a port opens at the same number on the main and every display, or fails, and ports forward refuses it',
  /const local = remote;/.test(read('server/data/port-forwards.ts'))
    && !/SEARCH/.test(read('server/data/port-forwards.ts'))
    && /writePortsOpen\(host, this\.of\(host\)\.map\(\(port\) => this\.everywhere\(port\)\)\)/.test(read('server/data/port-forwards.ts'))
    && /refused/.test(read('skills/github-ai-dashboard-superpowers/scripts/ports')),
  'an agent writes http://my.app.localhost:7100 in a report, and the user\'s machine opened the port at 7101');

// --- the model/view boundary -------------------------------------------------
// The model (server/data, and the lib helpers it uses) owns every command and
// every file under data/. The view (server/render) turns plain data into
// markup. The controller (server.ts) carries one to the other and decides
// nothing. Each direction is checked, because each has been crossed: routes
// once ran git and rewrote data files themselves, and the page template once
// imported the service.
const renderFiles = readdirSync('server/render').filter((f) => /\.ts?$/.test(f)).map((f) => `server/render/${f}`);
const viewReachesModel = renderFiles.filter((f) => /from '\.\.\/data\//.test(readFileSync(f, 'utf8')));
// An AI is run in ONE place. Three call sites once each spelled the command,
// its environment and its time budget, and the terminal namer imported the PR
// judge to borrow one of them.
const claudeSpawners = ['server/data', 'server/lib', 'server/render'].flatMap((dir) => readdirSync(dir).filter((f) => /\.ts?$/.test(f)).map((f) => `${dir}/${f}`))
  .concat('server/server.ts')
  .filter((f) => f !== 'server/data/claude.ts' && /\(\s*'claude'|\['claude'/.test(readFileSync(f, 'utf8')));
check('every claude call asks for JSON and logs its cost, tokens and reason on a `claude $` line',
  /const args = \['-p', '--model', model, '--output-format', 'json', \.\.\.PLAIN, \.\.\.\(flags\.includes\('--tools'\) \? \[\] : \['--tools', ''\]\), \.\.\.flags\];/.test(read('server/data/claude.ts'))
  && /claude \$\$\{cost\.toFixed\(4\)\}/.test(read('server/data/claude.ts'))
  // A resumed session reports its running total: the call's own cost is the difference.
  && /const cost = total - \(kept \? sessionCosts\.get\(kept\) \?\? 0 : 0\);/.test(read('server/data/claude.ts')),
  'without the cost in the log nobody can tell which AI call is expensive');
// The hooks once took over the dashboard's own `claude -p` row judges (13 turns, a report, no verdict).
// "What problem are you trying to solve now?" — asked of a report that never said.
check('every report states its problem: report new refuses one without --what-problem, and the page opens with it',
  /problem: limit\('--what-problem', need\('--what-problem', a\.one\('what-problem'\), `: \$\{PROBLEM_HINT\}`\), 45\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/report'))
  && /if \(!r\.problem\) out\.push\(/.test(read('skills/github-ai-dashboard-superpowers/scripts/report'))
  && /head\.append\(el\('p', 'problem', `<b>Problem:<\/b> \$\{rich\(R\.problem\)\}`\)\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')),
  'a report the user reads without learning what it is for');
check('the Decisions hooks act only in a terminal the dashboard opened',
  /sh\('dashboard-terminal', \[input\.session_id\], input\.cwd\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/context.ts'))
  && ['ask-hook', 'stop-hook'].every((hook) => /const context = loadContext\(input\);\nif \(!context\) process\.exit\(0\);|let context = loadContext\(input\);\nif \(!context\) process\.exit\(0\);/.test(read(`skills/github-ai-dashboard-superpowers/scripts/hooks/${hook}.ts`)))
  && /#\{@ghs_checkout\}/.test(read('skills/github-ai-dashboard-superpowers/scripts/dashboard-terminal'))
  && /'scripts\/dashboard-terminal'/.test(read('server/data/skill-install.ts')),
  'a hook that reaches every claude session turns the dashboard\'s JSON questions into agents building reports');
// A background claude session (`claude attach <id>` in the pane) runs its hooks in claude's daemon, with no
// TMUX_PANE: the hooks pass the session id, and the pane is found by its `claude attach` (romex-ubuntu, 2026-12-10).
// The user, 2026-12-25: "Keep non dashboard terminals vanilla claude and tmux". Two review bots of a script, in tmux sessions of their own, stood among the
// checkout's terminals, and every script here wrote for whoever ran it.
{
  const dir = 'skills/github-ai-dashboard-superpowers/scripts';
  // film.ts is no command: `report`, which asks, loads it.
  const free = ['checkout-dir', 'tmux', 'tmux-picker.sh', 'dashboard-terminal', 'dashboard-only', 'film.ts'];
  const open = readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true }).filter((entry) => entry.isFile() && !free.includes(entry.name))
    .map(({ name }) => name).filter((name) => !(name === 'report' ? /spawnSync\('sh', \[join\(HERE, 'dashboard-only'\), 'report'\][^\n]*process\.exit\(1\);\nconst git = / : new RegExp(`\\nset -eu\\n[^\\n]*sh "\\$\\(dirname "\\$0"\\)/dashboard-only" ${name} \\|\\| exit 1`)).test(read(`${dir}/${name}`)));
  check('outside a terminal the dashboard opened, its scripts refuse, its hooks are silent and `code` is the ordinary command',
    !open.length && /const where = process\.env\.GHD_STOP_HOOK \? null : terminalOf\(input\);\nif \(where\) \{/.test(read(`${dir}/hooks/notices.ts`))
      && /&& terminalOf\(input\)\) \{/.test(read(`${dir}/hooks/instructions.ts`)) && /#\{@ghs_checkout\}' 2>\/dev\/null\)" \]; then\n\s*code\(\) \{/.test(read(`${dir}/tmux-picker.sh`)),
    `a bot in a tmux session of its own writes on the user's dashboard${open.length ? `: ${open.join(', ')} asks nothing` : ''}`);
}
// The user, 2026-12-25: "dashboard should refuse non-dashboard agents". A claude a script started inside a dashboard terminal has its TMUX_PANE.
check('a claude started by a script or another claude, or marked GITHUB_AI_DASHBOARD_OUTSIDE, is refused in a dashboard terminal too',
  /\[ -z "\$\{GITHUB_AI_DASHBOARD_OUTSIDE:-\}" \] \|\| exit 1/.test(read('skills/github-ai-dashboard-superpowers/scripts/dashboard-terminal'))
  && /if \(claude\[at\] && \(n\+\+ \|\| !starts\[above\[at\]\]\)\) exit 1;/.test(read('skills/github-ai-dashboard-superpowers/scripts/dashboard-terminal')),
  'an agent of some script gets SKILL.md, is held by the stop hook and writes on the user\'s dashboard');
// The user, 2026-12-25: "Can we skip loading superpowers for non-dashboard agents?"
check('claude lists none of the dashboard\'s skills by itself; the hook names them to the agents in its terminals',
  ['superpowers', 'explain-diff', 'suggest-improvements'].every((name) => /^---\n(?:[^\n]+\n)*?disable-model-invocation: true\n/.test(read(`skills/github-ai-dashboard-${name}/SKILL.md`)))
  && /const OTHER_SKILLS = \['github-ai-dashboard-explain-diff', 'github-ai-dashboard-suggest-improvements'\];/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/instructions.ts')),
  'an agent outside the dashboard starts a skill whose scripts refuse it, or the dashboard\'s own agents never hear of one');
check('the Decisions hooks also act in a background claude session attached in a dashboard terminal',
  /sh\('dashboard-terminal', \[input\.session_id\], input\.cwd\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/context.ts'))
  && /pgrep -P "\$pid" -f "claude attach \$id"/.test(read('skills/github-ai-dashboard-superpowers/scripts/dashboard-terminal')),
  'an agent in a background session ends every turn unchecked: questions answered only in the chat, choices left in prose');
// Three views of one checkout took the six connections a browser gives its host name: the keys typed in them never left (linux-fast, 2026-12-10).
// 2026-12-15: the newest view wins: the one just opened is the one looked at; the oldest lets go and says so.
check('a terminals view the browser has no connection left for says so instead of taking keys it cannot send; the newest view keeps working',
  /const letGo = heldViews\.take\(`\$\{req\.headers\['x-ghd-viewer'\] \?\? 'here'\} \$\{req\.headers\.host\}`, \(\) => \{ evicted = true; \}\);/.test(read('server/server.ts'))
  && /if \(evicted\) \{ patch\.patchElements\(\(param\(req, 'alone'\) === '1' \? tooManyRows : tooManyViews\)\(VIEWS_PER_CHECKOUT\)\); return; \}/.test(read('server/server.ts'))
  // 2026-12-26, the user: "The message should be rendered correctly in that case": a report's top row cut the dialog off.
  && /href\('\/api\/terminals\/row', \{ clonePath, alone: 1 \}, query\)/.test(read('server/render/terminals-page-html.ts'))
  && /while \(views\.length >= VIEWS_PER_CHECKOUT\) views\.shift\(\)!\(\);/.test(read('server/lib/held-views.ts'))
  && /export const VIEWS_PER_CHECKOUT = 2;/.test(read('server/lib/held-views.ts')),
  'terminals that show their screens and silently drop every key');
// Each call loaded ~120k tokens of the user's own setup, and the Stop hook made a row judge write reports.
check('every claude the dashboard asks runs plain: no CLAUDE.md, skills, plugins, hooks or MCP, low effort, no tools unless named',
  /const PLAIN = \['--safe-mode', '--effort', 'low'\];/.test(read('server/data/claude.ts')),
  'a dashboard question that pays for the user\'s whole setup, or an agent\'s hook taking it over');
// A forward handed to the shared ssh master outlived the dashboard; one under -N outlives it too when the dashboard is killed.
{
  const fwd = read('server/data/port-forwards.ts');
  const portsScript = read('skills/github-ai-dashboard-superpowers/scripts/ports');
  check('a forwarded port is one ssh of its own, bound to loopback, that ends with the dashboard, and the skill and reader share one ports.md per machine',
    /'-o', 'ControlPath=none'/.test(fwd) && /`127\.0\.0\.1:\$\{local\}:localhost:\$\{remote\}`/.test(fwd) && /'cat >\/dev\/null'/.test(fwd)
      && /asked="\$dir\/ports\.md"/.test(portsScript) && /const PORTS_DIR = '"\$HOME\/\.local\/state\/github-ai-dashboard"';/.test(fwd) && /dir="\$HOME\/\.local\/state\/github-ai-dashboard"/.test(portsScript)
      && /'scripts\/ports'/.test(read('server/data/skill-install.ts')),
    'a tunnel left holding a port after the dashboard stops, one open to the LAN, or agents asking where nobody reads');
}
// 2026-12-11: a port link opened on linux-fast (a display) reached linux-fast's own server on 3000: the tunnel was the
// main's. A display holds its own tunnel to each port the main opens, learned from /api/peer, and the main draws its pages with them.
{
  const srv = read('server/server.ts');
  check('a port link on a display opens the port it names: the display holds a tunnel to each of the main\'s ports, and its pages link there',
    /await openTunnel\(this\.alias, remote, localPorts\(this\.held\.values\(\)\)/.test(read('server/data/display-ports.ts'))
      && /ports: DISPLAY \? \[\] : githubService\.portsOpenHere\(\),/.test(srv)
      && /ports: githubService\.portsOf\(addr, viewerOf\(req\)\),/.test(srv)
      && /mainLink\.onPorts = \(ports\) => displayPorts\.want\(ports\)/.test(srv)
      && /else this\.onPorts\(info\.ports \?\? \[\]\);/.test(read('server/data/peer-link.ts'))
      && /return viewer === this\.machine \? ports : this\.forwards\.forDisplay\(ports, viewer\);/.test(read('server/data/github-service.ts')),
    'a port link on a display that opens whatever that machine serves on the same number');
}
check('claude is started only by server/data/claude.ts',
  /export async function askClaude\(/.test(read('server/data/claude.ts')) && claudeSpawners.length === 0,
  `files that start claude themselves: ${claudeSpawners.join(', ')}`);
check('the view never imports from the model',
  renderFiles.length >= 4 && viewReachesModel.length === 0,
  renderFiles.length < 4 ? 'found fewer than four render files, so this proved nothing' : `renders that reach into server/data: ${viewReachesModel.join(', ')}`);
// A renderer is a function from data to a string. One that writes to the row it
// was handed is a decision hiding in the view — patchFailure() once deleted the
// row's verdict on its way to drawing "failed".
const viewWritesRow = renderFiles.filter((f) =>
  /\bdelete (?:item|row|pr|clone)[.[]|\b(?:item|row|pr|clone)\.\w+(?:\.\w+)* = /.test(readFileSync(f, 'utf8')));
check('a renderer never changes the row it draws',
  viewWritesRow.length === 0,
  `renders that assign to or delete from a row: ${viewWritesRow.join(', ')}`);
check('the controller never shells out and never touches a data file',
  !/\b(?:runCmd|gh|spawn)\(|writeFileSync|mkdirSync|\.json'/.test(srv),
  'a route that runs a command or writes a file is a decision the service should own');
const shellers = sourceFiles.filter((f) => !/^server\/(?:data|lib)\//.test(f) && /\b(?:runCmd|gh|spawn)\(/.test(readFileSync(f, 'utf8')));
check('every command is spawned under server/data or server/lib',
  shellers.length === 0,
  `commands spawned outside the model: ${shellers.join(', ')}`);

// --- the inline-script guard, which NO dev-server check can reach ----------
// assertNoInlineScripts() runs only under TWIN_SERVERS, so an inline <script>
// renders perfectly on :7777 and 500s the instant it reaches a container. This
// calls the REAL guard on a REAL render, so it cannot drift from the thing it
// stands in for.
const { buildDashboardHtml } = await import('../server/render/dashboard-html.ts');
const { DEFAULT_COLUMN_LAYOUTS } = await import('../shared/types.ts');
const { assertNoInlineScripts } = await import('../server/lib/coverage.ts');
const fixtureRow = { repo: 'me/x', number: 1, title: 't', html_url: 'https://x/1', author: 'a', days: 1, updated_at: 'u', state: 'open', section: 'mine' };
const rendered = buildDashboardHtml({
  model: { username: 'u', fetchedAt: 0, prs: [fixtureRow], issues: [], correspondence: [], stacks: [{ repo: 'me/x', number: 7, base: 'main', prs: ['https://x/1'], conflicts: ['stack is missing locally'] }] },
  checkouts: [], triage: { archived: {}, unimportant: {}, markedImportant: [], autoUnarchived: [] },
  period: '30d', updateInfo: null, repoColors: {}, vscode: true, attention: { rows: [], idle: null, voice: false, focus: { projects: [{ repo: 'me/x', checkouts: 1, watched: true }], all: true } }, unsent: [], sshHosts: [], hostLoads: [], artifacts: [], skillHosts: [], prompts: [], activity: { active: [], frozen: [] }, now: 0, columnWidths: { myPrs: { 'repo-col': 12.5 } }, columnLayouts: DEFAULT_COLUMN_LAYOUTS, peer: { me: 'mac', version: '1', state: null, query: '' }, query: '', pluginTabs: [],
});

// A plugin's tab: there only while a plugin holds one, drawn from its data, with a gear and `bad` on what an AI wrote.
{
  const sampleTab = {
    title: 'Sample <tab>', from: 0, legend: 'bars: work', eventsTitle: 'activity', spansTitle: 'work',
    spans: [{ id: 's1', start: Date.now() - 3_600_000, stop: null, title: 'a <span>', facts: [{ name: 'Ticket', value: '42', tone: 'good' }], output: { prompt: 'naming', label: 'name', text: 'an AI name', before: [], after: [] } },
      { id: 'old', start: 1000, stop: 2000, title: 'not in today' }],
    events: [{ at: Date.now() - 1_800_000, lane: 'typing', tag: '<repo>', color: '#123456', label: 'typed in <here>', detail: 'kept it' }],
  };
  const withTab = buildDashboardHtml({
    model: { username: 'u', fetchedAt: 0, prs: [], issues: [], correspondence: [], stacks: [] },
    checkouts: [], triage: { archived: {}, unimportant: {}, markedImportant: [], autoUnarchived: [] },
    period: '30d', updateInfo: null, repoColors: {}, vscode: true, attention: { rows: [], idle: null, voice: false, focus: { projects: [{ repo: 'me/x', checkouts: 1, watched: true }], all: true } }, unsent: [], sshHosts: [], hostLoads: [], artifacts: [], skillHosts: [], activity: { active: [], frozen: [] }, now: Date.now(), columnWidths: {}, columnLayouts: DEFAULT_COLUMN_LAYOUTS, peer: { me: 'mac', version: '1', state: null, query: '' }, query: '', live: false, build: 'b',
    pluginTabs: [{ plugin: 'some-plugin', tab: sampleTab, period: 'today' }], tab: 'plugin-someplugin',
  });
  check('no plugin, no plugin tab: the page carries no trace of one',
    !/nav-tab-plugin-|tab-panel-plugin-|plugin-timeline|\.pt-bar|\.pt-event/.test(rendered));
  check('a plugin tab: its button, its panel, its calendar (a box per event with what happened, in lanes; spans), the period it picked, escaped, with gear and bad on the bar an AI wrote for, zoomable, no table',
    /id="nav-tab-plugin-someplugin"/.test(withTab) && /id="tab-plugin-someplugin"/.test(withTab) && /data-testid="plugin-span"/.test(withTab)
      && /data-testid="plugin-event"[^>]*><div class="pt-event-text">typed in &lt;here&gt;<\/div><div class="pt-pop"[^]*?pt-pop-note">typed in &lt;here&gt;/.test(withTab)
      && /pt-pop-title">a &lt;span&gt;<\/span>[^]*?pt-pop-name">Ticket<\/span><span class="pt-tone-good">42</.test(withTab) && !withTab.includes('not in today')
      && /\/api\/plugin-period\?plugin=some-plugin/.test(withTab)
      && /Sample &lt;tab&gt;/.test(withTab) && /\/api\/prompt-editor\?plugin=some-plugin&span=s1/.test(withTab) && /\/api\/bad-output\?plugin=some-plugin&span=s1/.test(withTab)
      && /data-testid="plugin-lane"/.test(withTab) && /data-testid="plugin-tag-keys"[^]*?#123456[^]*?&lt;repo&gt;/.test(withTab) && /data-testid="plugin-event"[^>]*background:#123456/.test(withTab) && /pt-pop-detail">kept it/.test(withTab)
      && /data-signals__ifmissing="\{_ptZoom: \d+\}"/.test(withTab) && /data-testid="plugin-zoom-in"/.test(withTab) && !/plugin-table|plugin-row/.test(withTab)
      && /_tab: 'plugin-someplugin'/.test(withTab) && /class="tab-panel active"[^>]*data-testid="tab-panel-plugin-someplugin"/.test(withTab)
      && /class="nav-tab active" role="tab" id="nav-tab-plugin-someplugin"/.test(withTab) && !/class="nav-tab active" role="tab" id="nav-tab-prs"/.test(withTab));
  // Nothing in this repository names a plugin or what one does (CLAUDE.md, Plugins).
  const named = [new RegExp('ticket' + '-timer', 'i'), new RegExp('\\btog' + 'gl\\b', 'i'), new RegExp('short' + 'cut\\.com', 'i')];
  const mentions = execSync(`git ls-files -co --exclude-standard server shared public bin twin-servers ab-tests CLAUDE.md`, { encoding: 'utf8' }).split('\n').filter(Boolean)
    .filter((file) => existsSync(file) && !file.includes('/vendor/') && named.some((name) => name.test(readFileSync(file, 'utf8'))));
  check('no plugin is named in the repository', mentions.length === 0, `named in: ${mentions.join(', ')}`);
}
// The guard THROWS, and try-catch is banned here, so the rejection is turned
// into a value the same way the app does it — with .then/.catch.
const inlineScriptError = await Promise.resolve()
  .then(() => { assertNoInlineScripts(rendered); return ''; })
  .catch((e) => e.message);
check('the rendered page has no inline <script> (the container-only guard)',
  inlineScriptError === '',
  inlineScriptError);
// The two anchors are inline, so a space between them shifts "Unfold all" a few
// pixels right of where the old dashboard puts it.
check('fold-controls anchors stay adjacent (inline whitespace renders)',
  /Fold all<\/a><a /.test(rendered),
  'a space between inline anchors cost 181 diff pixels');

// --- the page and the patches must number a row the SAME way ---------------
// Every cell id carries the row's slot, and a patch lands by id. When the page
// numbered rows by position while the routes hashed the key, every patch went
// to an id that did not exist: Datastar reports that as a console WARNING, not
// an error, so the suite's console gate saw nothing and the first warm run
// simply hung at "loading…". Checked against the RENDER, with the same
// function the routes use.
const { rowSlot } = await import('../server/render/row-render.ts');
const { rowKey } = await import('../shared/types.ts');
check('the page paints a row under the slot the routes patch it by',
  rendered.includes(`id="status-${rowSlot(rowKey(fixtureRow))}"`),
  'first paint and the patches disagree on a row\'s id, so no patch ever lands and nothing says so');

// --- a role is a promise: ship the whole contract or none of it ------------
// `role="tab"` with none of the states is WORSE than the plain span it replaced.
// Checked against the RENDER, so it cannot pass on intent.
const roleTabs = [...rendered.matchAll(/<span[^>]*role="tab"[^>]*>/g)].map((m) => m[0]);
const panels = [...rendered.matchAll(/<div[^>]*role="tabpanel"[^>]*>/g)].map((m) => m[0]);
const idOf = (tag, attr) => (tag.match(new RegExp(attr + '="([^"]+)"')) || [])[1];
const brokenTabs = roleTabs.filter((t) =>
  !idOf(t, 'aria-controls') || !idOf(t, 'tabindex') || !/data-attr:aria-selected/.test(t)
  || !rendered.includes(`id="${idOf(t, 'aria-controls')}"`));
const brokenPanels = panels.filter((pn) =>
  !idOf(pn, 'aria-labelledby') || !rendered.includes(`id="${idOf(pn, 'aria-labelledby')}"`));
check('every role="tab" carries aria-controls, tabindex and aria-selected, and resolves',
  roleTabs.length > 0 && brokenTabs.length === 0,
  roleTabs.length === 0 ? 'found no tabs at all' : `${brokenTabs.length} incomplete: a screen reader announces a tab the keyboard cannot use`);
check('every role="tabpanel" names its tab with a resolvable aria-labelledby',
  panels.length > 0 && brokenPanels.length === 0,
  `${brokenPanels.length} panels do not say which tab produced them`);

// --- persisting a state change is not the same as SHOWING it ---------------
// The AI can judge a correspondence row trivial; the server then writes it to
// correspondence-unimportant.json. Writing the file is invisible: the row stays
// on screen until something redraws it. Control hid the rows, experiment did
// not, and every Correspondence capture came out 10-13% different.
check('a row judged unimportant live is redrawn on the page that asked, not just written',
  /if \(triage\.hideTrivial\(\[item\]\)\) patchCorrespondence\(patch, await correspondenceView\(req, triage\)\)/.test(srv),
  'the row is persisted as unimportant but never re-rendered, so it stays visible on one side only');
// The sweep judges rows outside any request, so it cannot know which data
// directory a page will read: a ?test_run_id directory starts empty, and the
// twins disagreed on which rows were hidden. Scoped to the rows THIS page shows,
// or a 7-day page advertises unimportant rows it does not contain.
check('the sweep\'s unimportant verdicts are materialised for the rows the page shows',
  /triage\.hideTrivial\(model\.correspondence\)/.test(srv),
  'unapplied, a ?test_run_id dir stays empty; unscoped, a 7-day page advertises rows it lacks');

// --- no write-only fields on a verdict -------------------------------------
// A field the renderer never reads looks load-bearing, so nobody suspects it.
// `autoArchive` once rode along unread for a day: persisted, never drawn, 377px
// of height difference between the twins.
const verdictBody = (types.match(/export interface AiVerdict \{([\s\S]*?)\n\}/) || [])[1] ?? '';
const verdictFields = [...verdictBody.matchAll(/^\s*(\w+)\??:/gm)].map((m) => m[1]);
const readers = [rowRender, dashboard, patchSrc, srv, svc, read('server/data/triage.ts'), read('server/data/notifications.ts'), read('server/data/deep-judge.ts')].join('\n');
const unread = verdictFields.filter((f) => !new RegExp(`\\bai[?!]?\\.${f}\\b`).test(readers));
check('every field on a verdict is read by the renderer or a route',
  verdictFields.length >= 10 && unread.length === 0,
  verdictFields.length < 10 ? `only parsed ${verdictFields.length} fields, so this proved nothing`
    : `written but never read, so setting them does nothing: ${unread.join(', ')}`);

// --- warm-cache must lift BOTH visreg gates ---------------------------------
// mismatchThreshold is a ratio; maxNumDiffPixels an absolute count checked
// INDEPENDENTLY. Lost to three reverts already, each costing a cold-cache run.
const warmCache = read('ab-tests/warm-cache.abtest.ts');
check('warm-cache lifts BOTH visreg gates, not just the ratio',
  /mismatchThreshold/.test(warmCache) && /maxNumDiffPixels/.test(warmCache),
  'warm-cache fails on an absolute pixel count its own comment says is irrelevant');

// --- UI signals stay OUT of every request body ------------------------------
// Datastar serializes the whole signal store into every @get/@post; the
// bundle's default `exclude: /(^|\.)_/` is the ONLY thing that keeps a signal in
// the browser. A bare name is a checked exception: bare ONLY if the server
// reads it back, and both directions are asserted.
const BARE_OK = ['clonePath', 'sshHost', 'coBranch', 'coPath', 'projectName', 'projectHost'];
const sigDecl = (dashboard.match(/<body data-signals="\{([\s\S]*?)\}"`/) || [])[1] || '';
const rootKeys = [...sigDecl.matchAll(/(?:^|,)\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/g)].map((m) => m[1]);
const leaked = rootKeys.filter((k) => !k.startsWith('_') && !BARE_OK.includes(k));
check('every UI-only signal is _-prefixed, so it is not uploaded on every request',
  rootKeys.length >= 10 && leaked.length === 0,
  rootKeys.length < 10 ? `only parsed ${rootKeys.length} root signals` : `uploaded in every request body for nothing: ${leaked.join(', ')}`);
const unreadBare = BARE_OK.filter((k) => !new RegExp(`data\\.${k}\\b`).test(srv));
check('every bare (uploaded) signal is actually read by the server',
  unreadBare.length === 0,
  `allowlisted as bare but nothing reads it, so it should be _-prefixed: ${unreadBare.join(', ')}`);
// The server can patch a signal no expression reads, and it fails just as
// quietly: the store updates, the page does not move.
// A `data-bind` reads its signal too: the input shows it.
const unreadSignals = rootKeys.filter((name) => allMarkup.split(`$${name}`).length - 1 === 0 && !allMarkup.includes(`data-bind="${name}"`));
check('every declared signal is read by at least one expression',
  rootKeys.length >= 10 && unreadSignals.length === 0,
  `declared and patched but never read, so writing them does nothing: ${unreadSignals.join(', ')}`);

// --- every SSE stream must pass onError -------------------------------------
// Omitting onError is a CRASH: the SDK does `res.end(); throw`, any outer catch
// then writes to an ended response, and ERR_STREAM_WRITE_AFTER_END exits the
// process while the browser holds a 200 with a truncated stream.
const streamCalls = [...srv.matchAll(/ServerSentEventGenerator\.stream\([\s\S]*?\n  \);/g)].map((m) => m[0]);
check('every ServerSentEventGenerator.stream passes onError',
  streamCalls.length >= 1 && streamCalls.every((call) => /\bonError\s*:/.test(call)),
  streamCalls.length < 1 ? 'found no stream call sites, so this proved nothing' : 'a stream without onError exits the process on failure');

// --- background work must yield to work someone is waiting on -------------
// The sweep and a page's rows each run up to 8 claude calls through ONE host
// proxy. Measured: 6 rows finished in 600s and 13 never started. A background
// pass has no deadline; a row on screen does.
check('the sweep yields while a page is waiting on rows',
  /while \(this\.live > 0\)/.test(svc) && /this\.live\+\+/.test(svc) && /this\.live--/.test(svc) && /judgeLive\(/.test(srv),
  'the sweep and the page would run 16 concurrent claude calls through one proxy and starve the rows on screen');

// --- one status cell for first paint and every patch ------------------------
// Each row kind used to render its own cell, and one of them hardcoded
// {kind:'loading'} — its section stayed permanently loading while the others
// painted finished. Three successive fixes moved the number by exactly zero.
const cellCalls = (rowRender.match(/\bstatusCell\((?:item|pr|issue), ctx\)/g) || []).length;
check('every row kind renders its status through the one statusCell()',
  cellCalls >= 4 && !/kind: 'loading'/.test(dashboard) && !/kind: 'loading'/.test(patchSrc),
  'a renderer that hardcodes its own cell drifts from the others, and a hardcoded loading state never finishes');

// --- the write stub must catch BOTH architectures' URL shapes ---------------
// control POSTs /api/correspondence-unimportant; the servicified side POSTs
// /api/correspondence-unimportant/restore. A group ending at `?` matched only
// control, so every triage test wrote for real on ONE side.
check('the mutating-endpoint stub covers sub-path writes',
  /MUTATING_ENDPOINT_ROUTE[\s\S]{0,400}\[\/\?#\]/.test(sharedTs),
  'a /restore sub-path dodges the stub, so one twin mutates real data and the two drift apart');
// Every test that clicks a correspondence write button needs BOTH halves:
// allowCorrespondenceWrites (or the write is stubbed and proves nothing) and
// startOwnRunDirectory (or it writes into the shared data/ dir).
const manageTs = read('ab-tests/correspondence-manage.abtest.ts');
const clickingTests = manageTs.split(/^abTest\(/m).slice(1)
  .filter((body) => /\.unarchive-btn'\)\.click\(\)|archiveFirstRow\(/.test(body));
check('every correspondence click-test writes into its own run directory',
  clickingTests.length > 0 && clickingTests.every((body) =>
    /writableRun\.beforeNavigate|shared: writableRun/.test(body) && /startOwnRunDirectory\(page\)/.test(body)),
  'a click-test without both halves either proves nothing (stubbed) or pollutes the shared data/ dir');

// --- the repo-sync dry run is TWIN_SERVERS-only ----------------------------
// Ungated, a stray `?disable_git_checkout_mutations_for_tests=1` would silently
// turn every checkout into a no-op that still claims it worked.
check('the repo-sync dry run cannot fire outside TWIN_SERVERS',
  /const dryRun = TWIN_SERVERS && [\s\S]{0,80}disable_git_checkout_mutations_for_tests/.test(srv),
  'a checkout would report success without touching the branch');

// --- the suite must not rewrite the nav-tab counts -------------------------
// Those counts are the app's own answer to "how many rows survived the AI's
// unimportant judgement". Overwriting them with "(0)" made the nav bar —
// on every [document] capture — incapable of failing. Both sides load rows
// LAZILY, so settleAi walks every row through the viewport instead, and it
// must return to the top: the tab switch saves scrollY and restores it later.
check('the nav-tab counts are never rewritten; settleAi scrolls every row in and back to the top',
  !/nav-tab[\s\S]{0,200}replace\([\s\S]{0,40}\(0\)/.test(sharedTs)
  && /querySelectorAll\('tr\[data-idx\]'\)/.test(sharedTs)
  && /scrollIntoView\(/.test(sharedTs) && /window\.scrollTo\(0, 0\)/.test(sharedTs),
  'pinning the counts blinds every document capture to a real regression in them');

// --- a verdict must not outlive the row it answered ------------------------
// The prompt says "Days since last update: N" and the answer quotes it back, so
// once midnight moves N the held answer keeps yesterday's wording while a
// dashboard that judges on demand uses today's — "17 days ago" against "18
// days", on every capture that shows the row. Same for a row that gained a
// comment: updated_at moved, the prompt changed, the answer is to a different
// question.
check('a verdict is dropped when the row\'s day count or updated_at moves',
  /row\.ai\.updatedAt !== row\.updated_at \|\| row\.ai\.days !== row\.days/.test(svc),
  'a status older than midnight keeps quoting the wrong age');
// judgeItem() rewrites a checkout row's html_url when it finds the PR, so the
// key the in-flight map is cleaned under must be taken BEFORE the await — or
// the entry is never deleted and every later judge returns the first answer.
check('the in-flight key is read before judgeItem can move the row',
  /const key = rowKey\(item\);\s*\n\s*return coalesce\(this\.judging, key, \(\) => judgeItem\(item/.test(svc),
  'reading the key after the await leaves a resolved promise in the map forever');

// --- the host proxy must not cache a failure that was ITS OWN -----------------
// Code 127 is a spawn failure on the host — Claude Code replaces its own binary
// when it self-updates, and three sweeps' prompts hit that window. Cached, every
// later identical call on BOTH A/B sides failed for the proxy's lifetime.
check('the proxy never caches a spawn failure',
  /commandCache\(cache, \(result\) => result\.code !== 127 && !isConnectTimeout\(result\)\)/.test(proxy) && /if \(keep\(result\)\) store\.set\(key, result\)/.test(read('twin-servers/command-cache.mjs')),
  'a transient EACCES on the host would be served as the permanent answer');
// Same for a TCP connect timeout to GitHub: the request never left the host,
// and one cached blip left a row `failed — see dev console` for the whole run.
check('the proxy never caches a connect timeout',
  /function isConnectTimeout[\s\S]*?dial tcp[\s\S]*?operation timed out\|i\\\/o timeout/.test(proxy),
  'a network blip would be served as the permanent answer');

// --- the tray window must be the page the A/B suite captures ----------------
// tray/main.mjs is a shell: it shows the server's `/tray` and draws nothing. That
// is only testable while its page and the `tray` viewport agree on a size, so
// the default share of the screen lives in ONE file (read by the server, which
// the window asks, and by the A/B config), and the window sizes its content.
const trayMain = read('tray/main.mjs');
const abConfig = read('abtests.config.ts');
check('the tray window and the `tray` A/B viewport read one default size, and a test captures it',
  /fetch\(`\$\{SERVER\}\/api\/tray-window`\)/.test(trayMain) && /useContentSize: true/.test(trayMain) && /resizable: false/.test(trayMain)
  && /tray\/window\.json/.test(read('server/data/tray-window.ts'))
  && /tray\/window\.json/.test(abConfig) && /TRAY_VIEWPORT\]/.test(abConfig)
  && /narrowViewports\(\['tray'\]\)/.test(read('ab-tests/tray-window.abtest.ts'))
  && /startingPath: '\/tray'/.test(read('ab-tests/tray-window.abtest.ts')) && /loadURL\(`\$\{SERVER\}\/tray`\)/.test(trayMain)
  && /pathname === '\/tray'/.test(srv),
  'a window sized apart from the viewport shows a layout no screenshot ever saw');
// The shell loads the server's page and nothing else; markup written in it is
// markup the suite cannot reach. One data: page is allowed — "cannot reach the
// server", which by definition no server can render.
check('the tray app renders no dashboard content of its own',
  (trayMain.match(/data:text\/html/g) || []).length === 1 && !/executeJavaScript|insertCSS|preload/.test(trayMain),
  'content injected by the shell is invisible to the A/B suite');
// What counts as a notification is the model's call and its wording the renderer's;
// the controller only carries one to the other.
check('notifications are decided in the model and worded in the view',
  /this\.notifications\.list\(this\.rows\.values\(\), \{ login: this\.username, teams: this\.teams \}\)/.test(svc)
  && /notificationsJson\(githubService\.popups\(/.test(srv),
  'a route or the tray app deciding what is news is a decision outside the model');
// The notifications are a view of the rows, like a table: nothing that happened
// is stored, so the list is the same after an install, a restart or a server
// that was down. Only my read marks and the AI's answers are kept, by key.
check('the notifications are read from the rows\' verdicts; only read marks and AI answers are kept',
  (() => {
    const notes = read('server/data/notifications.ts');
    return /interface Kept \{ at: number; read\?: true; judged\?: EventJudgement \}/.test(notes) && /writeJson\(this\.file, this\.kept\)/.test(notes)
      && /ai!\.commentStamps/.test(notes) && /ai!\.happenings/.test(notes)
      && !/runCmd|\bgh\(/.test(read('server/data/happenings.ts')) && /happeningsOf\(details as DatedDetails, me, /.test(read('server/data/ai-status.ts'));
  })(),
  'an event stored on the side drifts from GitHub, and is lost or kept wrong when the store is (the stray server of 2026-12-08 overwrote it for days)');
// Every kind is listed and the setting only narrows what is handed out, per data directory.
check('the event settings filter what is read, never what is listed',
  !/EventSettings|event-settings/.test(read('server/data/notifications.ts').replace(/^\s*\/\/.*$/gm, '')) && !/EventSettings/.test(svc)
  && /popups\(Number\(param\(req, 'since'\)\), eventSettingsFor\(req\)\.kinds\(\)\)/.test(srv)
  && /\.\.\.githubService\.notices\(kinds\)/.test(srv) && /\.filter\(\(event\) => kinds\.includes\(event\.kind\)\)/.test(svc),
  'one A/B run\'s switch would decide what every other data directory sees');
// A notification is about a row, and shows it: the same renderer as the
// row's own tab, so what the tray says can never differ from the dashboard.
check('a notice in the tray is the reason and the row itself, drawn by the dashboard\'s own row renderers',
  /\(drawn \? itemRow\(row, trayCtx\(row, view\), /.test(read('server/render/tray-html.ts')) && /escapeHtml\(headline\(event\)\)/.test(read('server/render/tray-html.ts'))
  && /export function itemRow\(/.test(rowRender) && !/function prRow|function issueRow/.test(dashboard)
  && /title: event\.what === 'comment' \? [^\n]*: headline\(event\),/.test(read('server/render/notification-view.ts'))
  && /const drawn = new Set<DashItem>\(\)/.test(svc),
  'a feed line written by hand drifts from the row it is about');
// The tray shell sends every new window to the real browser, so a plain
// target=_blank link IS the "open in browser" button — no shell code, and the
// A/B suite can see it.
check('the tray page opens the dashboard and every event in the real browser',
  /data-testid="open-dashboard" href="\/[^"\n]*" target="_blank"/.test(read('server/render/tray-html.ts'))
  && /setWindowOpenHandler\(\(\{ url \}\) => \{ openInBrowser\(url\); return \{ action: 'deny' \}; \}\)/.test(trayMain),
  'a link that navigates the 480px tray window to the dashboard instead');

// --- the in-depth judge and the editable prompts ----------------------------
const deep = read('server/data/deep-judge.ts');
const deepArgs = deep.slice(deep.indexOf('const FENCES'), deep.indexOf('];', deep.indexOf('const FENCES')));
// It runs inside the user's checkouts. Read-only is the tool list, not a
// sentence in a prompt the user can edit.
check('the in-depth judge has no tool that writes or runs anything',
  /'--restricted', '--tools', 'Read,Grep,Glob'/.test(deepArgs)
  && !/Bash|Edit|Write|allowedTools|permission-mode|dangerously|add-dir/.test(deepArgs),
  'an opus agent with Bash or Edit, loose in every checked-out repository');
// "Caged in a JSON API": the CLI validates the reply against a schema, and the
check('a checkout\'s checklist is its prompt\'s "- [ ]" lines, then the items added; an added item is typed into its own box and sent alone',
  /return \[\.\.\.text\.matchAll\(\/\^- \\\[ \\\] \(\.\+\)\$\/gm\)\]/.test(deep)
  && /defaultChecklist\(prompts\.fill\(this\.isReview\(subject\) \? 'reviewSteps' : 'nextSteps'/.test(svc)
  && /^- \[ \] Finish and commit the initial implementation$/m.test(read('server/data/prompts.ts')) && /^- \[ \] Approve the PR or request changes$/m.test(read('server/data/prompts.ts'))
  && /filterSignals: \{include: \/\^_todoNew\\\\\.\$\{field\}\$\//.test(read('server/render/checklist-view.ts'))
  && /pathname === '\/api\/todo-add' && req\.method === 'POST'[\s\S]{0,400}githubService\.addItem\(param\(req, 'subject'\), typed\)/.test(srv),
  'a checklist that ignores the prompt the user edited, or a typed item that leaks into every TODO\'s box');

check('the Decisions list holds the red checkouts with a terminal open, the ones I touched last first, then the latest red; a decision asked with report ask is a row of its own that opens its report; kept current by the row\'s stream',
  /needingAction\(hosts: string\[\]\): Omit<ActionRow, 'asks'>\[\] \{\s*const touched = \(row: DashItem\) => this\.touchedAt\.get\(row\._checkoutPath!\) \?\? 0;\s*return this\.checkoutRows\(hosts\)\.filter\(\(row\) => row\.ai\?\.statusClass === 'bad' && this\.withTerminals\.has\(row\._checkoutPath!\) && this\.focus\.watches\(row\.repo\)\)[\s\S]{0,160}\.sort\(\(a, b\) => touched\(b\.row\) - touched\(a\.row\) \|\| b\.since - a\.since\)/.test(svc)
  && /noteActive\(checkout: string, kind: 'terminals' \| 'artifact', artifactId\?: string\): void \{\s*this\.touchedAt\.set\(checkout, Date\.now\(\)\);/.test(svc)
  && /\(asks\.length \? asks : \[null\]\)\.map\(\(ask\) =>[\s\S]{0,600}href="\$\{attr\(artifactUrl\(ask\.checkout, ask\.id, ask\.open\)\)\}"/.test(read('server/render/terminal-view.ts'))
  && /const attention = attentionView\(drawn\.attention, drawn\.query\);\s*if \(attention !== sentAttention\) patch\.patchElements\(attention\);/.test(read('server/server.ts'))
  && /ai\.statusAt = deep\.at;/.test(svc),
  'a list in another order than the checkouts I touched last, a decision I must hunt for in a checkout\'s artifacts, one that goes stale while the page is open, or one that lists checkouts nobody has a terminal in');

check('a keystroke that answers a red status turns it green at once, with no AI, and has it judged again, once per red status; an Enter on the page counts without waiting for the next look',
  /if \(was !== undefined && at > was\) this\.noteAnswer\(clone\.path, at\);/.test(svc)
  && /if \(!this\.answers\(addr, at\)\) return;\s*this\.answeredAt\.set\(addr, at\);\s*this\.restatedAt\.set\(addr, Date\.now\(\)\);[\s\S]{0,160}this\.restate\(row\);\s*this\.hasNews\(addr\);/.test(svc)
  && /if \(answeredAt <= judgedAt\) return;\s*ai\.statusClass = 'good';/.test(svc)
  && /entered\(addr: string, terminal: Agent, line: string\): void \{\s*this\.noteAnswer\(addr, Date\.now\(\)\);/.test(svc)
  && /tmux\.typeInto\(param\(req, 'sid'\), bytes, \(terminal, line\) => githubService\.entered\(addr, terminal, line\)\);/.test(srv)
  // The line an Enter sends is read off the screen before the Enter lands, and cleaned as the watch cleans a line: one cleaner.
  && /this\.command\(`capture-pane -p -t \$\{this\.pane\}`, \(lines\) => entered\(terminal, typedLine\(\(lines\[y\] \?\? ''\)\.padEnd\(x\) \+ sentWith\)\)\);\s*this\.send\(data\.subarray\(enter\)\);/.test(read('server/data/tmux.ts'))
  && /if \(at <= since \|\| this\.answered\.get\(addr\) === since\) return false;/.test(svc),
  'a status that stays red after I answered until an AI has read the whole checkout, or a judge run on every keystroke');

check('a status is green or red, never a third color: green is "no action needed now", red "it needs my action"',
  /export type StatusClass = 'good' \| 'bad';/.test(read('shared/types.ts'))
  && ['deep-judge.ts', 'ai-status.ts'].every((file) => /statusClass: \{ type: 'string', enum: \['good', 'bad'\] \}/.test(read(`server/data/${file}`)))
  && /askJson<StatusAnswer>\(\{ model, prompt: text, schema,/.test(aiStatus)
  && (read('server/data/ai-status.ts').match(/<good\|bad>/g) || []).length === 2 && !/warning/.test(read('server/data/ai-status.ts'))
  && !/^- warning:/m.test(read('server/data/prompts.ts')) && !/status-warning/.test(read('server/render/row-render.ts')),
  'a yellow the AI is told about again, or a page that colors one');

check('a renamed checklist item is a rename on top of the defaults and adds, so the × and the add box keep working, and the rename sends only its own box',
  /const titled = \(title: string\): string => renamed\[title\] \?\? title;/.test(svc)
  && /filterSignals: \{include: \/\^_todoName\\\\\.\$\{field\}\$\/, exclude: \/\^\$\/\}/.test(read('server/render/checklist-view.ts')),
  'a renamed list frozen as a copy that × and the add box no longer change, or a rename that uploads every TODO\'s signals');

check('an item taken off a checklist stays off: the judge cannot add it back, and keep() forgets it with its subject',
  /if \(this\.removed\(subject\)\.includes\(title\)\) \{\s*if \(auto\) return;/.test(read('server/data/todo-progress.ts'))
  && /this\.saved\.added, this\.saved\.removed, this\.saved\.renamed, this\.saved\.judged, this\.saved\.reopened\]/.test(read('server/data/todo-progress.ts'))
  && /\.filter\(\(title\) => !removed\.has\(title\)\)/.test(svc),
  'a removed item the judge re-adds on its next run, or a removed list that outlives its PR');

check('the dashboard heading has the same "require action" button as the terminals page, kept current by the page\'s stream',
  /\+ attentionView\(attention, query\)/.test(read('server/render/dashboard-html.ts'))
  && /attention: githubService\.attention\(hosts, todosOf\(req\)\),/.test(read('server/server.ts'))
  && /const attended = githubService\.attention\(hosts, todosOf\(req\)\);\s*const attention = attentionView\(attended, requestQuery\(req\)\);/.test(read('server/server.ts')),
  'a button only on the terminals page, or one that stays as it was drawn');

{
  const { attentionView } = await import('../server/render/terminal-view.ts');
  const todo = { group: 'review', subject: 'https://github.com/o/repo/pull/12', url: 'https://github.com/o/repo/pull/12', repo: 'o/repo', title: 't', state: 'none', steps: [], done: [], checkoutTo: { addr: 'ssh://h/~/repo', host: 'h', path: '~/repo' } };
  const offered = attentionView({ rows: [], idle: todo, voice: false, focus: { projects: [], all: true } }, '', false, '');
  check('nothing requires action: the heading offers a PR to check out on a machine with no terminal; the voice, muted by default, shows only while nothing needs me, speaks only when that ends, and never on the twins',
    /data-testid="term-idle"[^>]*@post\('\/api\/idle-checkout\?subject=/.test(offered) && />Review repo#12 on h</.test(offered) && !/term-voice/.test(offered) && /🔇/.test(attentionView({ rows: [], idle: null, voice: false, focus: { projects: [], all: true } }, '', false, ''))
    && /if \(was !== true \|\| this\.quiet\) return;/.test(svc)
    && /const idle = rows\.length \? null :/.test(svc)
    && /readJson<\{ on: boolean \}>\(PATH, \{ on: false \}\)/.test(read('server/data/voice.ts'))
    && /const SPEAKS = process\.env\.TWIN_SERVERS !== 'true';/.test(svc) && /if \(this\.attentionDue \|\| !SPEAKS\) return;/.test(svc),
    'an offer while a checkout is red, a voice that speaks before the user unmuted it, or a twin that talks');
}

check('an artifact\'s and a question\'s "hide" take the row off the page at the click, before the server answers',
  /el\.closest\('\.art-row'\)\.style\.display = 'none'; @post\('\$\{href\('\/api\/artifact-hide'/.test(read('server/render/artifact-view.ts'))
  && /el\.closest\('\.q-row'\)\.style\.display = 'none'; @post\('\$\{href\('\/api\/artifact-hide'/.test(read('server/render/artifact-view.ts')),
  'a hide that waits on ssh before the row goes');

check('a ticked TODO step can be unticked, and the AI cannot tick it again until I do',
  /if \(auto && reopened\.includes\(title\)\) return;/.test(read('server/data/todo-progress.ts'))
  && !/checked disabled/.test(read('server/render/checklist-view.ts') + read('server/render/tray-html.ts'))
  && /'\/api\/todo-undone'/.test(read('server/render/checklist-view.ts')) && /pathname === '\/api\/todo-undone'/.test(read('server/server.ts')),
  'a tick I cannot take back, or one the judge puts back after I took it back');

{
  const renders = readdirSync('server/render').filter((f) => f.endsWith('.ts')).map((f) => [f, read(`server/render/${f}`)]);
  check('every dialog closes with the one sticky ×, and Esc closes the one on top on every page — never from a terminal or a text box',
    renders.every(([f, src]) => f === 'row-render.ts' || !/class="dlg-x/.test(src)) && renders.every(([, src]) => !/>Close</.test(src))
    && ['dashboard-html.ts', 'tray-html.ts', 'terminals-page-html.ts', 'tv-html.ts'].every((f) => /\+ ESC_CLOSES\n/.test(read(`server/render/${f}`)))
    && /!evt\.target\.closest\('tmux-term, input, textarea, \[contenteditable\]'\)/.test(read('server/render/row-render.ts'))
    && /\.dlg-x \{[^}]*position:sticky;top:0;/.test(read('server/render/row-render.ts')),
    'a dialog with a Close of its own that Esc does not reach, or an Esc that interrupts the agent in a terminal');
}
check('a TODO\'s whole checklist folds behind its count: the click flips a page-only signal, nothing is asked of the server',
  /const open = `\$_todoOpen\.t\$\{stepId\(todo\.subject, ''\)\}`;[\s\S]{0,400}data-on:click="\$\{attr\(`\$\{open\} = !\$\{open\}`\)\}"/.test(read('server/render/checklist-view.ts'))
  && (read('server/render/checklist-view.ts').match(/data-show="\$_todoOpen\./g) || []).length === 2
  // The terminals page's TODOs button is the same count, and its answers come back to that page.
  && /checklistToggle\(todo, todo\.checklist, 'term-back', 'TODOs: '\)/.test(read('server/render/terminal-view.ts'))
  && /if \(param\(req, 'page'\) !== 'terminals'\) return trayLive\(trayView\(req\)\);/.test(srv)
  // Every judged checkout has it, not only the ten the TODO tab lists.
  && /todo: githubService\.checkoutTodo\(\{ addr \}\),/.test(srv)
  && /items: this\.progressOf\(subject\)\.checklist/.test(svc)
  // Right after a start too: the list is saved, so the button does not wait for the judge's first pass.
  && /The judge has not reached the checkout since the start[\s\S]{0,900}state: 'loading', verdict: null/.test(svc),
  'a list that opens with a request per click, or an add box shown with the list folded');

// editable texts are only ever placed INSIDE a frame the code writes.
check('the in-depth judge gets the whole picture first, then only patches to it for as long as its frame stays the same; an edited frame or a failed run starts fresh, and a retired session is deleted from the machine',
  /const resume = last !== undefined && last\.frame === frame;/.test(deep)
  && /if \(last && !resume\) void forgetSession\(clone\.path, last\.id\)/.test(deep)
  && /if \(SESSIONS\) void forgetSession\(clone\.path, session\)[^\n]*\n\s*throw err;/.test(deep)
  && /const SESSIONS = process\.env\.TWIN_SERVERS !== 'true';/.test(deep)
  && /import \{ fullDiff, lineDiff, lines \} from '\.\.\/lib\/line-diff\.ts';/.test(read('server/data/skill-sync.ts')),
  'a judge that forgets what it saw and reads the whole checkout again, patches against a frame the judge never saw, or judge sessions piling up in the user\'s claude --resume list');
check('the in-depth judge answers through a schema, whatever its prompts say',
  /'--json-schema', JSON\.stringify\(answerSchema\(\)\)/.test(deepArgs) && /reply\.structured_output/.test(deep)
  && !/JSON\.parse\(reply\.result/.test(deep)
  // The judge changes the list in the four verbs, and only an open item, word for word: a made-up title changes nothing.
  && /enum: \[\.\.\.TODO_VERBS\]/.test(deep) && /const flags = !SESSIONS \? \[\.\.\.FENCES, '--no-session-persistence'\] : \[\.\.\.FENCES, /.test(deep)
  && /if \(!open\.includes\(item\)\) \{ console\.error\(/.test(svc),
  'an edited prompt that asks for prose breaks the TODO panel, or the judge ticks an item that is not on the list');
check('an editable prompt is only the rules: the data and the "Return:" shape stay in code, the shape after the rules',
  /\$\{guarded\(`Rules:\\n\$\{rules\}`\)\}\n\nReturn: \$\{returnShape\}\n\nLength: /.test(aiStatus) && /return assemble\(id, ghUsername, buildContext\(item, d, me\), prompts\.fill\(id, \{ username: ghUsername \}\)\);/.test(aiStatus)
  && !/Return:|returnShape|JSON API/.test(read('server/data/prompts.ts').replace(/^\s*\/\/.*$/gm, '')),
  'a saved prompt version that changes what the parser is handed');
// The user's text can be anything pasted from anywhere. Every prompt that writes
// a status carries it between the two guard markers, ONCE — the end marker says
// a second one is an injection — and the built-in rules after it.
check('a status prompt carries the user\'s text once, between the guard markers, with the fixed rules after it',
  (aiStatus.match(/guarded\(/g) || []).length === 1 && (deep.match(/\$\{guarded\(/g) || []).length === 1
  && /\$\{guarded\(`# What to judge\\n\\n\$\{judge\}\\n\\n# The checklist\\n\\n\$\{steps\}`\)\}\n\n# Rules for the answer/.test(deep)
  && /export function guarded\(text: string\): string \{\s*return `\$\{USER_PROMPT_START\}\\n\$\{text\}\\n\$\{USER_PROMPT_END\}`;/.test(read('server/data/prompts.ts')),
  'a pasted prompt that ends the user block early and writes its own rules after it');
// claude is proxied to the host under twin-servers: the container's checkout is
// not there, and a claude with tools is exactly what the proxy exists to refuse.
check('the in-depth judge stays out of the A/B containers unless TWIN_DEEP_JUDGE asks for it, and then runs only read-only in a staged checkout',
  /const DEEP_JUDGE = process\.env\.TWIN_SERVERS !== 'true' \|\| process\.env\.TWIN_DEEP_JUDGE === 'true';/.test(svc) && /if \(!DEEP_JUDGE \|\|/.test(svc)
  && /TWIN_DEEP_JUDGE: "\$\{TWIN_DEEP_JUDGE:-false\}"/.test(read('twin-servers/docker-compose.yml'))
  && /'--tools',/.test(proxy.slice(proxy.indexOf('CLAUDE_BANNED_FLAGS = new Set'), proxy.indexOf(']);', proxy.indexOf('CLAUDE_BANNED_FLAGS = new Set'))))
  // Let through only with the proxy's own switch, the judge's exact read-only flags, no other banned flag, and a folder inside the staged checkouts.
  && /const DEEP_JUDGE = process\.env\.TWIN_DEEP_JUDGE === 'true';/.test(proxy) && /const DEEP_FLAGS = \['--restricted', '--tools', 'Read,Grep,Glob'\];/.test(proxy)
  && /\.length === 1;\s*if \(deep && stagedDir\(cwd\)\) return null;/.test(proxy) && /dir\.startsWith\(`\$\{STAGED\}\/`\)/.test(proxy),
  'opus runs on the host in a directory that only exists in the container, or with a tool that writes, or on every A/B run');
// A draft is kilobytes. Unprefixed, Datastar would upload all seven with every
// row request the page makes.
const settingsView = read('server/render/prompt-view.ts');
const promptDocs = read('server/data/prompt-docs.ts');
check('the fixed text a prompt dialog shows is built by the function that builds the real prompt',
  /if \(of\) return assemble\(id, of\.username, of\.context, slot\);/.test(aiStatus) && /return assemble\(id, '‹your GitHub username›', data, slot\);/.test(aiStatus)
  && /export function deepFrame[\s\S]{0,900}return assemble\(\{/.test(deep) && /const parts: Parts = \{[\s\S]{0,160}\.\.\.await deepData\(ai, clone, progress, review, activity, since\),/.test(deep) && /const prompt = resume \? patches\(last\.parts, live\) : assemble\(parts\);/.test(deep)
  && /return namePrompt\(slot, /.test(read('server/data/tmux.ts')) && /const prompt = namePrompt\(prompts\.text\('terminalName'\)/.test(read('server/data/tmux.ts'))
  && /const shown = frame\(id, data\)\.replace\(/.test(promptDocs) && /shown\.replace\([^\n]*\.split\(SLOT\)\.map\(parts\)/.test(promptDocs)
  && /<pre class="prompt-fixed"/.test(settingsView) && !/<textarea[^>]*prompt-(before|after)/.test(settingsView),
  'a dialog showing a frame nobody sends, or a fixed part that can be typed into');
// A branch without a PR is judged in depth too, and kept under its checkout:
// under the PR url every such checkout would share '' and only one would be judged.
check('a checkout without a pull request gets its own in-depth judgement',
  /function deepSubject\(row: DashItem\): string \{[\s\S]{0,200}`checkout:\$\{row\._checkoutPath\}`/.test(svc)
  && /const url = deepSubject\(item\);/.test(svc) && /new Set\(\[\.\.\.this\.rows\.values\(\)\]\.map\(deepSubject\)\)/.test(svc)
  && /if \(!ai\.prContext\) \{[\s\S]{0,80}subject: NO_PR_SUBJECT/.test(deep) && /You are inside a checkout of \$\{subject\}\$\{where\}/.test(deep),
  'unpushed work is exactly where the TODO panel has nothing else to go on');

// "no PR" is not a status: a default branch and a detached HEAD are checkouts
// like any other, drawn by the same cell and judged in depth by the same sweep.
check('every checkout is judged, whatever its branch',
  !/skipAI|SkipAI/.test(rowRender + svc) && /data-testid="checkout-row"\$\{attrs\(rowAttrs\(ctx, 'Checkout'\)\)\}/.test(rowRender)
  && /new Set\(\[\.\.\.this\.checkoutRows\(this\.allHosts\), \.\.\.this\.listedRows\(\)\]\)/.test(svc)
  && /if \(item\._checkoutNoPrLookup \|\| !await discoverPr\(item\)\)/.test(read('server/data/ai-status.ts')),
  'a clone on main with a week of uncommitted work reads "no PR" and nothing else');


// The dialog opens on the text that can be edited. The fixed part is one click
// away, and every page that has the dialog has to declare the signal it reads.
check('a prompt dialog keeps its built-in text folded until asked, on every page that has one',
  (settingsView.match(/data-show="\$_promptFixed"/g) || []).length === 3 && (settingsView.match(/<pre class="prompt-fixed[^>]*style="display:none" data-show="\$_promptFixed"/g) || []).length === 2
  && /data-testid="prompt-fixed-toggle"/.test(settingsView)
  && /_promptFixed: localStorage\.getItem\('promptFixed'\) === 'true'/.test(dashboard) && /_promptFixed: localStorage\.getItem\('promptFixed'\) === 'true'/.test(read('server/render/tray-html.ts')),
  'an undeclared signal reads as undefined: the built-in text could never be shown');
// The dialog shows what THIS line's agent is sent, not a description of it: the
// gear names its row or terminal, and the data comes from the functions that
// build the real prompt. A terminal's screen is as private as the terminal.
check('a gear names the line it is on, and the dialog is filled with that line\'s data',
  /promptGear\(\{ id: 'terminalName', clonePath: addr, session: session\.id \}, query\)/.test(read('server/render/terminal-view.ts'))
  && /const stepsPrompt = todo\.group === 'review' \? 'reviewSteps' : 'nextSteps';/.test(read('server/render/tray-html.ts')) && /promptGear\(todo\.url \? \{ id: stepsPrompt, url: todo\.url \} : \{ id: stepsPrompt, key: ctx\.key \}, view\.query\)/.test(read('server/render/tray-html.ts'))
  && /\{ deep: \{ \.\.\.await deepData\(ai, clone, this\.progressOf\(subject\), review, this\.activityOf\(clone\.path\), this\.deeps\.get\(subject\)\?\.verdict\?\.at \?\? 0\), username: this\.username, review \} \}/.test(svc) && /\{ screen: await screenOf\(terminal\.addr, terminal\.id\) \}/.test(svc)
  && /\{ haiku: \{ username: this\.username, context: ai\.prContext \} \}/.test(svc)
  && /if \(at\.session \|\| at\.key \|\| at\.url \|\| onPlugin\) requireLocal\(req\);/.test(srv)
  && /\{ id: other\.id, \.\.\.at \}/.test(settingsView),
  'a dialog back to ‹placeholders›, or a terminal\'s screen served to another machine');
// A review request nobody checked out offers ONE clone: one nobody works in.
// Once it is checked out, its TODO steps come from the review prompt, and that
// prompt is part of the cache key only for those PRs.
check('a PR offers a free clone to check out to, every TODO has a checkbox, and review steps come from the review prompt',
  /const checkoutTo = group !== 'reply' && row\.ai\.branch \? this\.freeClone\(row\.repo, shown\) : null;/.test(svc)
  // Every TODO has its box: a step, a checkout offer, a step done by hand, or loading... while its step is not known.
  && /function loadingStep\(\)/.test(read('server/render/tray-html.ts')) && /!step \? \(todo\.state === 'loading' \? loadingStep\(\) : manualStep\(todo, view\)\)/.test(read('server/render/tray-html.ts'))
  && /\.filter\(\(clone\) => !clone\.dirty && !this\.withTerminals\.has\(clone\.path\) && shown\(clone\.path\)\)/.test(svc)
  // A hidden checkout is not in the TODO: not drawn, not offered.
  && /\.filter\(\(row\) => shown\(row\._checkoutPath \?\? ''\)\)/.test(svc) && /const there = !!clone && shown\(clone\.path\);/.test(svc)
  && /githubService\.todos\(triage\.period\(\), hidden, todoOrderFor\(req\)\.order\(\), new Set\(hiddenFor\(req\)\.list\(\)\)\)/.test(srv)
  && /steps: prompts\.fill\(review \? 'reviewSteps' : 'nextSteps'/.test(deep)
  && /\.\.\.\(review \? \['review', prompts\.text\('reviewSteps'\)\] : \[\]\)/.test(deep)
  && /pathname === '\/api\/todo-checkout'/.test(srv) && /githubService\.cloneAddr\(param\(req, 'to'\)\)/.test(srv)
  // One the AI could not read is a manual review, with the error whole on the page, not only in the console.
  && /item\.aiError = err instanceof Error \? err\.message : String\(err\)/.test(svc) && /failure: row\.aiError \?\? '\(no message\)'/.test(svc)
  && /<pre class="todo-error" data-testid="todo-error"[^>]*>[^`]*\$\{escapeHtml\(todo\.failure\)\}/.test(read('server/render/tray-html.ts')),
  'a review checked out over someone\'s work, review steps answered from a cache made by another prompt, or a review request that says only "see dev console"');
// What is wording and what is one row's data is told apart by colour, and the
// marks that carry that never reach the page or a real prompt.
const { promptDoc: docFor } = await import('../server/data/prompt-docs.ts');
const plainDoc = docFor('prStatus');
const filledDoc = docFor('prStatus', { haiku: { username: 'me', context: 'THE-PR \x01x' } });
check('the data in a prompt dialog is marked off from the wording',
  plainDoc.before.some((part) => part.data && part.text.startsWith('‹the pull request')) && plainDoc.before.some((part) => !part.data && part.text.includes('You are a JSON API'))
  && filledDoc.before.some((part) => part.data && part.text === 'THE-PR x') && !JSON.stringify([plainDoc, filledDoc]).match(/\\u000[012]/)
  && /class="prompt-data prompt-data-\$\{paint\(\)\}/.test(settingsView),
  'data and wording in one grey block again, or a control byte shown in the dialog');
check('a prompt draft is uploaded only by its own Save',
  /data-bind="_prompt\.\$\{attr\(doc\.id\)\}"/.test(settingsView) && /filterSignals: \{include: \/\^_prompt\\\\\.\$\{doc\.id\}\$\/, exclude: \/\^\$\/\}/.test(settingsView),
  'every request carries every prompt, or Save sends none');
// Every question to claude takes its model from the picker (models.ts): a model
// spelled at a call is one the user cannot change.
{
  const fixed = readdirSync(new URL('../server/data/', import.meta.url)).filter((file) => file.endsWith('.ts'))
    .filter((file) => /askClaude\(\{[^}]*model: '/.test(read(`server/data/${file}`)));
  check('every claude call takes its model from the model pickers',
    fixed.length === 0, `a model spelled out at a call: ${fixed.join(', ')}`);
}
// The `bad` button: its own prompt is built in (no gear, no PROMPT_IDS entry),
// what it reads is as private as the gear's dialog, it judges the prompt as it
// was SENT (sent-prompts.ts), not rebuilt at the click, it asks what is wrong
// before any model runs, and its rule is appended as a new version — only the
// draft each step takes goes up with that step's request.
{
  const bad = srv.slice(srv.indexOf("pathname === '/api/bad-output'"), srv.indexOf("pathname === '/api/new-comments'"));
  const badView = read('server/render/bad-output-view.ts');
  const service = read('server/data/github-service.ts');
  const badOutput = service.slice(service.indexOf('  badOutput('), service.indexOf('  pluginBadOutput('));
  const remembered = ['ai-status.ts', 'deep-judge.ts', 'tmux.ts', 'event-judge.ts'].filter((file) => !/rememberSent\(sentSubject\./.test(read(`server/data/${file}`)));
  check('"bad" asks what is wrong, then a built-in prompt about the answer as it was sent, this machine only, and appends its rule as a new version',
    (bad.match(/requireLocal\(req\)/g) ?? []).length === 2 && !/'bad/.test(read('shared/types.ts').match(/PROMPT_IDS = \[[^\]]*\]/)[0])
    && /models\.pick\('badRule'\)/.test(service) && /await askJson<\{ rule: string \}>\(\{ model, prompt: assemble\(output, why\), schema: ANSWER/.test(read('server/data/bad-output.ts'))
    && /sentFor\(subject\)/.test(badOutput) && !/promptFor\(|screenOf\(|deepData\(/.test(badOutput) && remembered.length === 0
    && !/badRule\(/.test(bad.slice(0, bad.indexOf("pathname === '/api/bad-rule'")))
    && /prompts\.save\(id, `\$\{prompts\.text\(id\)\.trimEnd\(\)\}/.test(srv)
    && /filterSignals: \{include: \/\^_badWhy\$\/, exclude: \/\^\$\/\}/.test(badView) && /filterSignals: \{include: \/\^_badRule\$\/, exclude: \/\^\$\/\}/.test(badView)
    && /href\('\/api\/bad-output', of, query\)/.test(read('server/render/row-render.ts')),
    `a "bad" that a remote page can trigger, rebuilds the prompt at the click, guesses before the user says what is wrong, overwrites the prompt, or uploads a draft with every request${remembered.length ? `; answers not kept in: ${remembered.join(', ')}` : ''}`);
}
// History is append-only: the store has no way to change or drop a version.
check('a prompt version is never overwritten or deleted',
  !/unlinkSync|rmSync|splice|\.pop\(|\.shift\(/.test(read('server/data/prompts.ts')) && /const saved = \[\.\.\.versions\.slice\(1\), version\];/.test(read('server/data/prompts.ts')),
  'a restore that rewrites history instead of adding to it');
{
  const { PromptStore } = await import('../server/data/prompts.ts');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(`${tmpdir()}/ghd-prompts-`);
  const history = (last) => writeFileSync(`${dir}/prStatus.json`, JSON.stringify([{ n: 1, at: 1, text: 'mine', restoredFrom: null }, { n: 2, at: 2, text: 'an old built-in', restoredFrom: last }]));
  history(0);
  const reset = new PromptStore(dir).versions('prStatus');
  history(null);
  const edited = new PromptStore(dir).text('prStatus');
  rmSync(dir, { recursive: true });
  check('a prompt reset to its built-in text follows that text when it changes, and an edited one stays as written',
    reset.at(-1).text === reset[0].text && reset[1].text === 'mine' && edited === 'an old built-in',
    'a prompt reset months ago still asks for a color the dashboard no longer knows');
}

// Claude Code gets SKILL.md from a hook, in the dashboard's terminals only (the user, 2026-12-25). No other agent is
// supported: the installer writes into no instructions file, and takes out what its earlier versions wrote, line for line.
const { oldLinesScript, OLD_LINES } = await import('../server/data/skill-install.ts');
const lineScript = oldLinesScript();
check('the installer writes nothing into an agent\'s own instructions file, and takes exactly its old lines out',
  !/>> /.test(lineScript) && !/\bsed\b|\bmv\b/.test(lineScript)
  && OLD_LINES.length === 3 && OLD_LINES.includes('@~/.claude/skills/github-ai-dashboard-superpowers/SKILL.md') && OLD_LINES.every((line) => !line.includes('\n') && lineScript.includes(line))
  && ['.codex/AGENTS.md', '.gemini/GEMINI.md', '.copilot/copilot-instructions.md'].every((file) => lineScript.includes(`"$HOME/${file}"`))
  && /oldLinesScript\(\),\n(\s*\/\/[^\n]*\n)?\s*`\$\{SKILLS\.map\(\(\{ name \}\) => `\[ "\$\(cat "\$HOME\/\.claude\/skills\/\$\{name\}\/VERSION"/.test(read('server/data/skill-install.ts')),
  'an installer that rewrites the user\'s own instructions file, or leaves its line there');

// Every report is built by ONE CLI into ONE page (superpowers' scripts/report
// and assets/report.html). Three hand-filled templates once drew the same
// arrows three ways, and the reproduction steps floated away from the
// screenshots they lead to.
{
  const page = read('skills/github-ai-dashboard-superpowers/assets/report.html');
  const cli = read('skills/github-ai-dashboard-superpowers/scripts/report');
  const gone = ['annotated-diff.html', 'decision.html', 'chunk-review.html', 'check-report', 'explain-diff/scripts/report'];
  const sources = ['server/data/skill-install.ts', 'server/data/prompts.ts', 'skills/github-ai-dashboard-superpowers/SKILL.md', 'skills/github-ai-dashboard-explain-diff/SKILL.md'].map(read).join('\n');
  check('one report CLI and one report page; any section, steps too, can go inside another with --under',
    gone.every((name) => !sources.includes(name))
    // A pair is a triage of two (2026-12-17): one way to place labels (bands), for screenshots and for code; no label in a gap between two sides.
    && !/drawPairs/.test(page) && (page.match(/function bands\(/g) || []).length === 1 && (page.match(/function arrow\(/g) || []).length === 1
    && /const SHOT = \{ 2: \{ gap: 28,/.test(page) && /function colGap\(\) \{ return 28; \}/.test(page) && !/const pair = /.test(cli)
    && /function codeBox\(f\)/.test(page) && /f\.texts \? variantRows\(f\) : patchRows\(f\)/.test(page)
    && (page.match(/el\('table', 'diff'\)/g) || []).length === 1
    && /else if \(s\.type === 'steps'\) card\.append\(repro\(s\)\);/.test(page) && /under\(s\.id\)\.forEach\(\(child, k\) => card\.append\(draw\(child, k, s\)\)\);/.test(page)
    && /const parent = a\.has\('under'\) \? section\(r, a\.one\('under'\)\) : null;/.test(cli) && /type: 'steps', title: title \|\| 'Reproduction steps'/.test(cli)
    && /artifact'\), 'add'/.test(cli) && /if \(found\.length\) \{/.test(cli)
    // attach checks before it adds: the rules, then the page's red boxes in headless Chrome.
    && /const found = rules\(r\);\n    if \(!found\.length\) found\.push\(\.\.\.redBoxes\(draft\)\);/.test(cli)
    // And builds a draft: only a report that passed replaces the page the user has open (2026-12-23: a check took a decision's chat away).
    && (cli.match(/'report\.html'\), 'utf8'|join\(dirOf\(slug\), 'report\.html'\)/g) || []).length === 2 && /postDecision\(slug, publish\(slug, draft\), title/.test(cli)
    // Hidden rows never ride in the page, and every change is counted: coverage after an attach, and on demand.
    && /const whole = Buffer\.byteLength\(oldText\) \+ Buffer\.byteLength\(newText\) <= WHOLE_FILE_MAX \* 2;/.test(cli) && /foreignNotes\(gap\.rows\)\.map\(patchNote\)/.test(page) && /if \(command === 'coverage'\)/.test(cli) && /printCoverage\(\.\.\.\[\.\.\.pairs\]\[0\]\.split\('\\t'\), true\)/.test(cli)
    // The sides are named once per report, with report option for every kind (a change's A and B too): no --left-/--right- flag
    // anywhere, no per-pair heading flag, and the page heads pairs and diffs with them.
    && /function changeSide\(a, r, key\)/.test(cli) && !/'(left|right)-(side|image|x|output-file)'/.test(cli) && !/\bpair\(a, r, slug\)/.test(cli) && !/'left-heading'/.test(cli) && /el\('div', 'sides', SIDES\.map\(\(side, i\) =>/.test(page)
    // One screenshot per side, and one outcome per side: the CLI refuses another count (onePerSide, which has a decision with
    // more to show remade with more options), the page draws a red box for one.
    && /onePerSide\(r, images\.length,/.test(cli) && /onePerSide\(r, outcomes\.length,/.test(cli)
    && /if \(n !== SIDES\.length\) throw/.test(page) && /\(st\.outcomes \|\| \[\]\)\.length !== SIDES\.length/.test(page) && !/'expect'|'outcome-option'|'left-option'/.test(cli)
    // A move is declared, never faked: each moved file is a code file diffed against its old path, one with the
    // same content folded; no section of its own. Every outcome has its color.
    && /move\(a, r\) \{/.test(cli) && /if \(!all\.length && !f\.oldPath\) refuse/.test(cli) && !/'moves'/.test(cli) && !/function moves\(/.test(page)
    // One color per side, for its name, outcome and bars. An arrow may have its own, or its label's (the user, 2026-12-24:
    // "Restore the coloring API"), and has a dark edge, so it stands out on white and on black.
 && /color: a\.has\('color'\) \? color\('--color', a\.one\('color'\)\) : was\.color/.test(cli) && !/'outcome-colors'|'left-color'|'higher-is-better'/.test(cli) && /const ownColor = /.test(cli) && /'new-color'\], many: \[[^\]]*'target-color'\]/.test(cli)
    && /class: 'edge'/.test(page)
    && /if \(a\.left\) a\.left\.arrow_color = a\.left\.color \?\? a\.color \?\? SIDES\[0\]\.color;/.test(page) && /t\.arrow_color = t\.color \?\? a\.color \?\? SIDES\[t\.shot\]\?\.color;/.test(page) && /class="\$\{TONE\[SIDES\[i\]\.color\]\}"/.test(page)
    // A hunk no note points into is left out, and coverage counts it as explained nowhere.
    && /const unrelated = all\.filter\(\(h\) => !annotations\.some/.test(cli) && !/'Not this decision'/.test(cli)
    // Identical lines can be told apart: --old-match/--new-match, and a range's end is looked for from its start.
    && /'old-match'/.test(cli) && /lineOf\(all, to, which, `\$\{what\} --\$\{which\}-last-line-containing`, \{ after: line \}\)/.test(cli)
    // A pair speaks through its marks only: no caption or verdict flags on a pair or a console pair.
    && !/'left-caption'|'left-verdict'|'right-caption'|'right-verdict'/.test(cli)
    && /if \(!g\.rows\)/.test(page) && /\*\*Every change is explained\.\*\*/.test(read('skills/github-ai-dashboard-explain-diff/SKILL.md')),
    'a second template, an attach that skips the check, steps apart from their screenshots, hidden rows that ride in the page, or changes nobody counts');
}


// The review skill is installed with superpowers, and superpowers sends agents to it:
// a skill no agent is told about is a skill no agent loads.
{
  const installer = read('server/data/skill-install.ts');
  const listed = [...installer.matchAll(/name: '([a-z-]+)', files: \[([^\]]*)\]/g)].map((m) => [m[1], [...m[2].matchAll(/'([^']+)'/g)].map((f) => f[1])]);
  check('the explain-diff and suggest-improvements skills are installed next to superpowers, and their descriptions say when to use them',
    listed.some(([name]) => name === 'github-ai-dashboard-explain-diff')
    && listed.some(([name]) => name === 'github-ai-dashboard-suggest-improvements')
    && /^description: Use when the user asks .*without settling its details/m.test(read('skills/github-ai-dashboard-suggest-improvements/SKILL.md'))
    && listed.every(([name, files]) => files.every((file) => existsSync(new URL(`../skills/${name}/${file}`, import.meta.url))))
    && /^description: Use whenever the user wants to review something/m.test(read('skills/github-ai-dashboard-explain-diff/SKILL.md'))
    && /watch\(dir, \{ recursive: true \}/.test(installer) && /new URL\('\.\.\/\.\.\/skills', import\.meta\.url\)/.test(installer),
    'a skill that never reaches the machines, or one no agent is told to use');
}

// A decision an agent waits on blocks its work: its artifact says so in red, and is never folded under "older".
// Made or abandoned, it is history: read-only, under "older", and an open page turns read-only the moment its agent stops waiting.
// The user, 2026-12-23: "I don't want to see pending decision chip while you are working on it", and "AI has to respond immediately with
// either the answer or letting you know that it is working on it".
check('the user\'s answer takes the chip away at once, only a decision asked again brings it back, and the agent answers before it runs anything else',
  /Object\.assign\(this\.askedReport\(checkout, id, key\)\.artifact, \{ answer: text, held: true, busy, waiting: false/.test(read('server/data/github-service.ts'))
    && /register\('PreToolUse', 'answer-first'/.test(read('server/data/skill-install.ts')),
  'the chip says the agent is blocked by the user while the user waits for the agent');
// The user, 2026-12-23: "I responded but it kept hanging on the screen with the spinner in Agent chat. Agent should respond, report should
// auto-navigate to the waiting for next decision screen".
// The user, 2026-12-24: "When I ask something in the decision's chat, I expect a reply, I don't want to see another report immediately,
// I don't want to see same report without the answer to my response".
// The user, 2026-12-25: "If the agent resolves the decision it closes, and the awaiting next decision flow is activated".
check('words typed on a decision are answered, its page stays until the agent resolved it, then waits for the next question with the reply on it',
  /const takesWords = later \|\| stays \|\| !!promised \|\| saysToo\(command, held\);/.test(read('skills/github-ai-dashboard-superpowers/scripts/report'))
    && /if \(waits\(now\)\) afterHeld = \(reply\) => \(talked\(now\) \? leaveSoon\(now\.answer\) : waitNext\(now\.answer, reply\)\);\s*if \(now\.state === 'answered' && !back\) awaitNext\(talked\(now\)\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    && /\(!own \|\| decisionOf\(each\) === decisionOf\(artifact\)\)/.test(read('server/data/github-service.ts'))
    && /const reply = a\.one\('answer'\)\?\.trim\(\);\s*wordsToAnswer\(chain, slug, reply\);/.test(read('skills/github-ai-dashboard-superpowers/scripts/report'))
    && /reply: this\.lastReply\(addr, artifact\),/.test(read('server/data/github-service.ts')),
  'the reply is gone before it is read, or the chat spins for one that never comes');
check('a decision report takes a pick until it is picked, asked again or withdrawn: then it carries a red "pending decision" chip among the fresh artifacts; otherwise it is read-only, under "older", and its open page is told at once',
  /const pending = !!row\.artifact\.ask && this\.askState\(row\.artifact, terminated\) === 'pending';\s*[^\n]*\n\s*return \{ \.\.\.row, fresh: pending \|\| \(!row\.artifact\.ask && row\.fresh\),/.test(read('server/data/github-service.ts'))
    && /pending \? ` <span class="art-pending" data-testid="art-pending" title="This agent is blocked by your decision">/.test(read('server/render/artifact-view.ts'))
    && /if \(!artifact\.waiting\) return 'stopped';/.test(read('server/data/github-service.ts'))
    && /if \(asked && !answered && !there\(a "\/stopped"\) && \(!old \|\| system\("kill -0 "/.test(read('server/data/artifacts.ts'))
    && /artifacts\/\*\/stopped \$\{ALL_DIRS\}\/\*\/artifacts\/\*\/queued; cat \$\{ALL_DIRS\}\/\*\/artifacts\/\*\/held; for q in/.test(read('server/data/host-watch.ts'))
    && /this\.tellAskWaiters\(\);\s*this\.tellStateWatchers\(\);/.test(read('server/data/github-service.ts'))
    && /listen\('\/api\/pick-state'/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    && /writeFileSync\(join\(folder, 'stopped'\), why\);/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/chain.ts'))
    // Closed with its cross while it waited: discarded, as a withdrawn one is (2026-12-17: a closed decision still "waited" for the hooks).
    && /if \[ -f "\$d\/ask" \] && \[ ! -f "\$d\/answer" \] && \[ ! -f "\$d\/stopped" \]; then printf 'closed by the user on the dashboard' > "\$d\/stopped"; fi/.test(read('server/data/artifacts.ts'))
    && !/typePick/.test(read('server/data/tmux.ts') + read('server/data/github-service.ts'))
    // Next leads to another checkout only once this checkout's decisions are all made
    && /pendingHere: this\.askedDecisions\(addr\)\.length,/.test(read('server/data/github-service.ts'))
    && /b\.hidden = !here && pendingHere > 0;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    // a row of screenshots or videos has one size, set by the buttons at its section's title (a decision's page together, its columns one width); no handle to drag
    && /row\.sizing = sizing\(stage\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    && /row\.sizing = sizing\(null\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    // the large view (Enlarge) borrows the page's own video and player, puts them back on close, and keeps its keys from the report: Esc closes it alone
    && /dialog\.onclose = \(\) => \{ putBack\(\); if \(player\) \{ barHome\.append\(player\.bar\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    && /dialog\.onkeydown = \(e\) => \{\s*[^\n]*\n\s*e\.stopPropagation\(\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    // a screencast at ×1 is never taller than 70% of the window as it is at 100% browser zoom, so it shrinks with Cmd − as the columns do
    && /\.cast-side video \{ width: min\(100%, calc\(\(70vh \* var\(--browser-zoom, 1\) - 2px\) \* var\(--zoom, 1\) \* var\(--shape, 100\)\)\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    // − 100% + beside a section's title are the only way to size a row
    && /const by = \(k\) => \{ const to = rows\[0\]\.sizing\.now\(\) \* k; rows\.forEach\(\(row\) => row\.sizing\.size\(to\)\); \};/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    && !/zoomControls|ZOOMS|zoom-in|sizer/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    && /addEventListener\('scroll', floatHeads, \{ passive: true \}\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    && /input, textarea'\)\) return;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')),
  'an agent waits for my pick and its report sits grey under "older"; or it stopped waiting and the page still takes a pick nobody reads (2026-12-14)');

// The skills dialog opened on a fresh scan of both machines, file reads and a
// diff per file: seconds before anything showed. It opens on what the last
// scan worked out, and a fresh look follows on the same stream.
check('the skills dialog shows the state worked out after the last scan before it looks again',
  (() => {
    const route = read('server/server.ts').split("pathname === '/api/skill-host'")[1]?.split('} else if')[0] ?? '';
    return route.indexOf('readyHostSkills(') > -1 && route.indexOf('readyHostSkills(') < route.indexOf('await ')
      && /changedHostSkills\(host, ready\)/.test(route);
  })()
  && /void this\.describe\(host\)\.catch/.test(read('server/data/skill-sync.ts')),
  'a skills dialog that stays empty while both machines are scanned and every differing file is read and diffed');

// The AI names a terminal again as its work changes, keeping the old name
// while it fits; a name the user typed is theirs and is never replaced.
check('terminals the AI named are named again on status updates, with their old name offered; typed names, and names an agent gave itself, stay',
  /if \(session\.typed \|\| session\.agentNamed\) continue;/.test(read('server/data/tmux.ts'))
  && /const current = session\.placeholder \|\| session\.typed \? null : session\.name;/.test(read('server/data/tmux.ts'))
  && /# Its name now/.test(read('server/data/tmux.ts'))
  && /void renameAutoNamed\(addr\)\.then\(\(\) => this\.lookAgain\(addr\)\)\.catch/.test(svc),
  'a terminal named after its first task forever, or a name the user typed replaced by the AI');

check('a terminal has ONE name: its title and its artifacts\' group both come from the last look (terminalNames), looked at again after every rename, sent on the row\'s stream',
  /await this\.lookAgain\(addr\);\s*const names = this\.terminalNames\(addr\);/.test(svc)
  && /const names = terminalNameSignals\(githubService\.terminalNames\(addr\)\);\s*if \(names !== sentNames\) patch\.patchSignals\(names\);/.test(read('server/server.ts'))
  && /data-text="\$_termNames\.\$\{nameKey\(session\.id\)\}"/.test(read('server/render/terminal-view.ts'))
  && /if \(live\) return \{ group: live\.session, terminated: false \};/.test(svc),
  'a title and an artifact group that name the same terminal differently until the page is reloaded');

// Two artifact reads at once can end in the wrong order (a slow host holds
// one back), and the older list would hide a report attached in between.
check('artifacts are read one at a time, and a read asked for during one runs after it',
  (svc.match(/this\.readArtifacts\(\)/g) || []).length === 1
  && /private scanArtifacts\(\): Promise<void> \{\s*this\.artifactsAgain = true;\s*return coalesce\(this\.loading, 'artifacts', async \(\) => \{\s*while \(this\.artifactsAgain\) \{\s*this\.artifactsAgain = false;\s*await this\.readArtifacts\(\);/.test(svc),
  'a report the agent attached that the row never shows, until something else is attached');

// An edit to the dashboard's own skill is installed as it is saved: on this
// machine and every connected ssh host — never from an A/B container.
check('the skill in this checkout is watched and installed on every machine on every edit',
  /watch\(dir, \{ recursive: true \}, \(\) => \{/.test(read('server/data/skill-install.ts')) && /return now \? this\.ensure\(host\) : undefined;/.test(read('server/data/skill-install.ts'))
  && /if \(INSTALL_SKILL\) this\.skills\.watchSource\(\(\) => this\.skillsEdited\(\)\);/.test(svc)
  && /for \(const host of \[null, \.\.\.this\.allHosts\]\) this\.skills\.outdated\(host, host === null \|\| this\.watchedHosts\.includes\(host\)\);/.test(svc),
  'an edited SKILL.md that agents on this machine or an ssh host do not read until the next restart');

// One watch over the home directory replaces looking again on a timer (this
// machine's skills) and on a click (the walk before the checkout dialog).
const homeWatch = read('server/data/home-watch.ts');
check('this machine\'s skills and checkouts are followed by one home-directory watch, and the checkout dialog skips the walk where it runs',
  (homeWatch.match(/\bwatch\(/g) || []).length === 1 && /watch\(home, \{ recursive: true \}/.test(homeWatch)
  && /if \(process\.platform !== 'darwin' && process\.platform !== 'win32'\) return false;/.test(homeWatch)
  && /if \(this\.watchingHome\) await Promise\.all\(\[this\.rereadLocal\(clonePaths\(this\.clones, item\.repo\)\), this\.refreshRemotes\(item\.repo\)\]\);\s*else await this\.rescanClones\(\);/.test(svc)
  // It says WHICH checkouts changed, and only those are read again: not the whole home on every branch switch.
  && /\(dirs\) => void this\.rereadLocal\(dirs\)/.test(svc) && /onRepos: \(dirs: string\[\]\) => void/.test(homeWatch)
  && /this\.skillSync\.scan\(\[\.\.\.\(this\.watchingHome && this\.scannedSkills \? \[\] : \[''\]\), \.\.\.this\.allHosts\.filter\(\(host\) => !this\.watchedHosts\.includes\(host\)\)\]\)/.test(svc)
  // The watch only says WHEN to look; what it finds still comes from the same scan and the same walk.
  && !/runCmd|shOn|readFileSync/.test(homeWatch),
  'a checkout dialog that walks the home directory on every click, or a second watcher on the same tree');

// A row's "N changed" chip follows a commit or an add: the watches answer the
// checkout's index being written, here and on a host — and nothing else in the
// working tree, or every save would run a `git status`. The dashboard's own
// `git status` must not write the index, or reading a checkout makes the watch
// read it again, for ever.
const gitStatusCalls = ['server/data/repo-scan.ts', 'server/data/github-service.ts'].map(read).join('\n').match(/'status', '--porcelain'|git\b[^\n]*\bstatus --porcelain/g) || [];
check('the "N changed" chip follows a commit, by the index only, and the dashboard\'s own git status writes no index',
  /inside\[0\] !== 'HEAD' && inside\[0\] !== 'index'/.test(homeWatch) && /stat -c %Y "\$o\/index"/.test(read('server/data/host-watch.ts'))
  && gitStatusCalls.length >= 3 && ['server/data/repo-scan.ts', 'server/data/github-service.ts'].map(read).join('\n').split('\n')
    .filter((line) => /'status', '--porcelain'|\bstatus --porcelain/.test(line)).every((line) => line.includes('--no-optional-locks')),
  'a chip that reads "27 changed" after the commit, or a git status that rewrites the index the watch is following');

// A checkout the user ignored (Settings) is never walked, listed or read: by
// the same rule as an "ignored-by-dashboard" path, here and in the scripts a
// host runs — set before the first walk, and a change walks everything again.
{
  const scan = read('server/data/repo-scan.ts');
  check('an ignored checkout is never walked, here or on a host, from the first walk on',
    /const ignored = \(path: string, machine: string\): boolean =>\n\s*ignoredPieces\.some\(\(\{ machine: only, piece, regex \}\) => \(!only \|\| only === machine\) && \(regex \? withFoldersAbove\(path\)\.some\(\(at\) => regex\.test\(at\)\) : path\.includes\(piece\)\)\);/.test(scan)
    && /if \(ignored\(full, machineName\(\)\)\) continue;/.test(scan) && /pieces\.filter\(\(\{ regex \}\) => !regex\)\.map\(\(\{ piece \}\) => `-o -path '\*\$\{piece\}\*'`\)/.test(scan)
    // What a regex ignores is out of a host's list before anything in it is read.
    && /2>\/dev\/null\$\{drop\(\[\.\.\.everyMachines, \.\.\.own\]\)\}`;/.test(scan)
    // A `name:` piece is that machine's only: a host's find script picks its own by the name it prints.
    && /case "\$\(\$\{MACHINE_NAME_SH\}\)" in/.test(scan) && /if \(ignored\(parseCloneAddr\(clone\.path\)\.path, machine\)\) return;/.test(scan)
    && /gits=\$\(\$\{hostFindGits\(\)\}\)/.test(read('server/data/host-watch.ts')) && /ssh\.stdin!\.end\(script\(\)\);/.test(read('server/data/host-watch.ts'))
    && /\{ stdin: hostWalkScript\(\),/.test(scan)
    && /async start\(period: PeriodValue, hosts: string\[\], ignored: readonly string\[\]\): Promise<void> \{\n[^\n]*\n    ignoreCheckouts\(ignored\);/.test(svc)
    && /new IgnoredCheckouts\(DATA_DIR\)\.pieces\(\)\);/.test(srv) && /await githubService\.ignoreCheckoutsNow\(/.test(srv),
    'a "_control" in Settings while the _control checkouts are still listed, or a host walk that reads them anyway');
}

// The same for an ssh host, by a script that runs ON the host over one held
// connection. It may only look, it must end when its reader is gone, and no
// A/B container starts one.
const hostWatch = read('server/data/host-watch.ts');
// From the template's backtick on: the `=>` before it is not a redirect.
const hostWatchScript = hostWatch.slice(hostWatch.indexOf('const script = (): string => `') + 'const script = (): string => '.length, hostWatch.indexOf('done\n`;'));
check('an ssh host is watched by a read-only script that ends with its connection, and a click reads only that repo\'s clones there',
  !/\b(rm|mv|cp|mkdir|touch|chmod|tee|git)\b|>(?!\/dev\/null)/.test(hostWatchScript.replace(/2>\/dev\/null/g, '')) && /\n  echo \.\n/.test(hostWatchScript)
  && /if \(!stopped\) retry = setTimeout\(connect, RETRY_MS\);/.test(hostWatch) && /if \(!WATCH_HOSTS \|\| this\.hostWatches\.has\(host\)\) return;/.test(svc)
  && /this\.hostWatches\.get\(host\)\?\.stop\(\);/.test(svc)
  && /return this\.rereadRemote\(host, clonePaths\(remote\.index, repo\)/.test(svc)
  && /\(dirs\.length \? this\.rereadRemote\(host, dirs\) : this\.walkRemote\(host, \{ retry: true \}\)\)/.test(svc) && /print "repo " g/.test(hostWatchScript)
  && /--no-optional-locks status --porcelain/.test(read('server/data/repo-scan.ts')) && /<<'GHD_CLONES'/.test(read('server/data/repo-scan.ts')),
  'a watch that writes on a machine it was only asked to look at, a script left running on a host nobody is connected to, or a checkout dialog that walks every host on every click');

// The checkout and change-branch dialogs open on what is already known, and
// only then run anything; a branch switch or a new clone reads that one
// checkout again, never every checkout on every machine.
check('the checkout dialogs draw from memory first, and an action re-reads only its own checkout',
  /patchPicker\(patch, item, ctx, TWIN_SERVERS \? await githubService\.picker\(item, hosts\) : await githubService\.scan\(item, hosts, true\)\);/.test(srv)
  && /const found = await githubService\.branches\(item, TWIN_SERVERS\);\s*patch\.patchElements\(branchDialog\([\s\S]{0,500}?if \(!TWIN_SERVERS\) patch\.patchElements\(branchList\(\{[^\n]*githubService\.branches\(item, true\)/.test(srv)
  && /quick \? \(onPRBranch \? \{ localHead: clone\.localHead, trackingHead: clone\.trackingHead \} : none\)/.test(read('server/data/repo-scan.ts'))
  // The one walk of everything left on a click is the picker's, where the home directory cannot be watched.
  && (svc.match(/this\.rescanClones\(\)/g) || []).length === 1 && /else await this\.rescanClones\(\);/.test(svc)
  && /if \(githubService\.checkoutsChangedSince\(since\) \|\| hiddenMoved\)/.test(srv),
  'a dialog that waits for git status, ssh round trips or a fetch before it shows anything, or a branch switch that walks every machine again');

// --- skills that differ between machines -------------------------------------
const skillSync = read('server/data/skill-sync.ts');
const scanScript = skillSync.slice(skillSync.indexOf('const SCAN = `'), skillSync.indexOf('done`;'));
// The scan runs on every machine every pass, unasked. It may look and nothing else.
check('listing the skills of a machine is read-only',
  /find -L "\$d" -type f/.test(scanScript) && !/\b(rm|mv|cp|mkdir|touch|chmod|tee)\b|>/.test(scanScript.replace(/2>\/dev\/null/g, '')),
  'a background pass that writes into ~/.claude on machines that were only asked to be looked at');
// A copy overwrites files in ~/.claude/skills, and a delete removes a skill.
// Both must copy what was there aside first, and refuse when the skill is no
// longer what the user was shown — before anything is touched.
check('a skill copy carries its archive inside the script: shOn() refuses a second stdin',
  /base64 --decode <<'GHD_PACKED' \| tar -xzf - --strip-components 1\n\$\{packed\}\nGHD_PACKED/.test(skillSync)
    && !/stdin: packed/.test(skillSync),
  'every Apply that copies a skill to a machine fails with "shOn() sends its script on stdin"');
check('a skill copy or delete backs up first and refuses a stale decision',
  (skillSync.match(/cp -RL "\$d" "\$HOME\/\.claude\/skills-backup\//g) || []).length === 2
  && skillSync.indexOf('cp -RL "$d"', skillSync.indexOf('private async remove(')) < skillSync.indexOf('rm -rf -- "$d"')
  && skillSync.lastIndexOf('cp -RL "$d"') < skillSync.indexOf("base64 --decode <<'GHD_PACKED' | tar -xzf")
  && (skillSync.match(/rm -rf/g) || []).length === 1 && !/find [^\n]*-delete/.test(skillSync)
  && /if \(difference\?\.signature !== decision\.signature\) throw new Error/.test(skillSync)
  && skillSync.indexOf('difference?.signature !== decision.signature') < skillSync.indexOf("if (action === 'push') return this.copy("),
  'a decision made about one diff is carried out on another, with no way back');
// Nothing is changed by a background pass: only the route behind Apply reaches
// apply(), and a machine that could not be read takes no part.
check('skills are only ever changed by the user\'s Apply, and only between machines that were read',
  (svc.match(/skillSync\.apply\(/g) || []).length === 1 && /resolveSkills\(host: string, decisions: SkillDecision\[\]\)/.test(svc)
  && (srv.match(/githubService\.resolveSkills\(/g) || []).length === 1 && /pathname === '\/api\/skill-apply' && req\.method === 'POST'/.test(srv)
  && /if \(!this\.scans\.has\(HERE\) \|\| !this\.scans\.has\(host\)\) return \[\];/.test(skillSync)
  && /if \(!this\.scans\.has\(HERE\) \|\| !this\.scans\.has\(host\)\) throw new Error/.test(skillSync),
  'a sweep that "syncs" a half-edited skill, or a copy onto a host it guessed was empty');
// A row starts on the recommended decision, which is never a delete; the
// decisions travel only with Apply, and "decide later" rows are left out.
// Where both sides changed it, or nobody knows who did, the default is to go
// through it by hand; a merge with overlapping edits is never preselected. The
// decisions and the hunk picks travel only with Apply.
check('every skill row starts on a copy, a clean merge or "resolve manually", never a delete, and the decisions are uploaded only by Apply',
  /data-bind="_skillDo\.s\$\{n\}"/.test(skillsView) && /filterSignals: \{include: \/\^_skill\(Do\|Hunk\)\\\\\.\/, exclude: \/\^\$\/\}/.test(skillsView)
  && /skills\.map\(\(skill, n\) => \[`s\$\{n\}`, skill\.recommended\]\)/.test(skillsView) && /recommended: 'push' \| 'pull' \| 'manual' \| 'merge' \| '';/.test(read('shared/types.ts'))
  && /: newest\('there'\) > newest\('here'\) \? 'pull' : 'push',/.test(skillSync) && /\.filter\(\(\[, action\]\) => action\)/.test(srv)
  && /if \(parts && \(difference\.changed === 'both' \|\| difference\.changed === null\)\) difference\.recommended = 'manual';/.test(skillSync)
  && /else if \(difference\.recommended === 'merge' && !merge\?\.clean\) difference\.recommended = '';/.test(skillSync),
  'a skill deleted because a default said so, a copy preselected over edits on both sides, a merge with overlapping edits preselected, or every request carrying the decisions');
// A hand resolution is worked out in full, and refused when a pick is missing,
// before any machine is touched.
check('a hand resolution with a missing pick changes nothing',
  skillSync.indexOf('a pick is missing for one of its hunks') > 0
  && skillSync.indexOf('a pick is missing for one of its hunks') < skillSync.indexOf('const stamp = new Date()', skillSync.indexOf('async apply(')),
  'an Apply that writes half of a hand resolution, or one built from picks for another diff');
// ~/.claude/CLAUDE.md is written over like a skill: what was there is copied
// aside first, and the write goes THROUGH the file, so a link into a dotfiles
// folder stays one. A merge whose edits overlap refuses before anything is touched.
check('CLAUDE.md is backed up before it is written or deleted, written through a link, and a merge with overlaps changes nothing',
  (skillSync.match(/cp -L "\$f" "\$HOME\/\.claude\/skills-backup\/\$\{GLOBAL_FILE\}-\$\{stamp\}"\n(fi\n)?\$\{bytes|cp -L "\$f" "\$HOME\/\.claude\/skills-backup\/\$\{GLOBAL_FILE\}-\$\{stamp\}"\nrm -f -- "\$f"/g) || []).length === 2
  && /base64 --decode > "\$f" <<'GHD_PACKED'/.test(skillSync)
  && skillSync.indexOf("if (!merge.clean) throw new Error(") > 0
  && skillSync.indexOf("if (!merge.clean) throw new Error(") < skillSync.indexOf('const stamp = new Date()', skillSync.indexOf('async apply(')),
  'an Apply that overwrites the global instructions with no way back, replaces a linked CLAUDE.md with a plain file, or half-merges');
// One button per host, in a row of its own under the tabs: beside them, long
// buttons squeezed the tab labels onto two lines.
const { skillBar, skillDialogBody } = await import('../server/render/skills-view.ts');
const hostSkills = { host: 'm1', here: 'mac', skills: [
  { skill: 'both', here: true, there: true, newer: 'there', recommended: 'pull', files: [{ path: 'SKILL.md', here: 1, there: 2, diff: [{ kind: '-', text: 'a' }, { kind: '+', text: 'b' }] }], signature: 's1' },
  { skill: 'mine', here: true, there: false, newer: 'here', recommended: 'push', files: [{ path: 'SKILL.md', here: 1, there: null, diff: [{ kind: '+', text: 'a' }] }], signature: 's2' },
] };
const barHtml = skillBar([hostSkills], '');
const text = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
const dialogText = text(skillDialogBody(hostSkills, ''));
check('one resolver per ssh host, and its options say in plain words what they do',
  barHtml.includes('Resolve 2 differing skills between mac and m1') && skillBar([], '') === '<span id="skill-bar"></span>'
  && /navTab\('checkouts', `Checkouts [^\n]*\n[\s\S]{0,2700}?\n\s*\+ `<\/header>`\n\s*\+ skillBar\(skillHosts, query\)/.test(dashboard)
  && ['copy skill from mac to m1', 'copy skill from m1 to mac', 'delete skill on mac', 'ignore the difference in this skill'].every((label) => dialogText.includes(label))
  // A skill the host does not have cannot be copied from it; a delete is offered only for a skill one side lacks.
  && dialogText.split('copy skill from m1 to mac').length === 2 && dialogText.split('delete skill on mac').length === 2
  && /decision\.action\.startsWith\('delete'\) && difference\.here && difference\.there\) throw new Error/.test(skillSync)
  && dialogText.includes('copy skill from m1 to mac (Recommended: newest)') && dialogText.includes('copy skill from mac to m1 (Recommended: m1 does not have it)')
  && dialogText.includes('delete skill on mac (removes the only copy)') && /order: order|\{ host, order \}/.test(skillsView),
  barHtml + dialogText);

check('an Apply in the skills dialog answers in the dialog: what was done, what is left, and the buttons under the tabs counted again',
  /patch\.patchElements\(skillDialogBody\(left, requestQuery\(req\), decisions\.map\(\(\{ skill, action \}\) => skillDone\(left, skill, action\)\)\)\)/.test(read('server/server.ts'))
    && /patch\.patchElements\(skillBar\(githubService\.skillDifferences\(hostsOf\(req\)\), requestQuery\(req\)\)\)/.test(read('server/server.ts'))
    && /data-testid="skill-done" role="status"/.test(skillsView),
  'the user clicks Apply and cannot tell whether anything happened');

// A row's button must find its dialog on EVERY page that draws the row: a patch
// to a missing id is only a console warning, so the button just does nothing.
check('the tray page holds the terminals dialog its rows open, and shows a TODO checkout\'s artifacts',
  /\+ terminalHost\(\)\n/.test(read('server/render/tray-html.ts')) && /_termOpen: false/.test(read('server/render/tray-html.ts'))
  && /src="\/public\/terminal\.ts"/.test(read('server/render/tray-html.ts')) && /\$\{TERMINAL_CSS\}\$\{ARTIFACT_CSS\}/.test(read('server/render/tray-html.ts'))
  && !/tmux-action"\] \{ display: none/.test(read('server/render/tray-html.ts'))
  && /return checkoutWithArtifacts\(todo\.row, ctx, view\.repoColors\[repo\] \|\| '#8b949e', view\.artifacts\);/.test(read('server/render/tray-html.ts'))
  && /\.dlg-overlay \{/.test(read('server/render/row-render.ts'))
  && /\+ dialogHost\(\)\n/.test(read('server/render/tray-html.ts')) && /_dialogOpen: false, _dialogFor: '', _dialogReady: false, _newClone: false, clonePath: ''/.test(read('server/render/tray-html.ts'))
  && !/checkout-btn"\][^\n]*display: none/.test(read('server/render/tray-html.ts')),
  'a "tmux terminals" button in the tray that opens nothing, or a TODO without the reports attached to its checkout');

// Read is a mark kept by the notification's key: the read ones are simply the marked ones.
check('a notification marked as read moves to the read ones, one line at a time, and "mark all" never reaches past what the page showed',
  /'key' in mark \? event\.key === mark\.key : !event\.read && event\.at <= mark\.upTo/.test(read('server/data/notifications.ts'))
  && /href\('\/api\/events-read', \{ key: event\.key \}, view\.query\)/.test(read('server/render/tray-html.ts'))
  && /important\.filter\(\(event\) => !event\.read\)/.test(svc) && /important\.filter\(\(event\) => event\.read\)/.test(svc) && /pathname === '\/api\/events-read' && req\.method === 'POST'/.test(srv)
  && /href\('\/api\/events-read', \{ upTo: newest \}, view\.query\)/.test(read('server/render/tray-html.ts'))
  && /<div data-show="\$_old" style="display:none">/.test(read('server/render/tray-html.ts')),
  'a line that cannot be marked as read on its own, or a "mark all" that swallows a notification nobody saw');

// A review request is listed by code, whatever an AI says or does (the user,
// 2026-12-25: "That shouldn't be AI deciding, it should be code. Review
// requested, I need to review!"). Everything else is read by an AI before it
// is listed; a failed question still lists it.
check('a review request is listed at once, by code; every other notification is read by an AI first, and listed even when the AI fails',
  (() => {
    const notes = read('server/data/notifications.ts');
    return /if \(event\.what === 'review-requested'\) \{ found\.push\(event\); continue; \}\s*if \(\(!kept\?\.judged \|\| kept\.judged\.failed\) && !this\.asked\.has\(key\)\) questions\.push/.test(notes)
      && /row\._happenings \?\? row\.ai\?\.happenings/.test(notes) && /item\._happenings = happenings;[\s\S]*await coalesce\(asking, cacheKey, ask\)/.test(read('server/data/ai-status.ts'))
      && /console\.error\([^)]*err\);\s*return \{ important: true, text: '', thread: \[\], failed: true \};/.test(notes);
  })(),
  'a review request held back or set aside by an AI, a notification shown before its AI read it pops up though nothing is expected of me, or one lost when its AI fails');
// What the AI judged unimportant pops up nothing and is listed apart; nothing else filters.
check('a notification the AI judged unimportant pops up nothing and is folded apart; CI is only about my PRs',
  /event\.at > since && !event\.read && event\.judged\?\.important !== false/.test(svc)
  && /unimportant: events\.filter\(\(event\) => event\.judged\?\.important === false\)/.test(svc)
  && /classified by AI as unimportant/.test(read('server/render/tray-html.ts'))
  && /if \(mine && checks\.length\)/.test(read('server/data/happenings.ts')),
  'a comment between two other people pops up on the desktop, or CI of somebody else\'s PR does');
check('the Pick bar of a decision is hidden until a column is picked',
  /bar\.id = 'pickbar';[^;]*?bar\.hidden = true;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /picked = side;\s*bar\.hidden = false;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')),
  'a decision without a recommended option opens with a dead Pick button over its chat');
// The user, 2026-12-25: "When user opens the dashboard and reloads the page, it should re-scan".
check('opening or reloading the dashboard searches GitHub again, at most every 30 seconds, and a row that joins or leaves the lists reaches the open page',
  /handleGet\(req, res, \(\) => renderDashboard\(req\)\);[^;]*?if \(!TWIN_SERVERS\) void githubService\.searchAgain\(/.test(srv)
  && /const RELOAD_SEARCH_MS = 30 \* 1000;/.test(svc) && /Date\.now\(\) - \(this\.fetchedAt \?\? 0\) < RELOAD_SEARCH_MS \|\| this\.searching\.size/.test(svc)
  && /if \(moved \|\| repicked\) await patchPeriod\(patch, req, triage\);/.test(srv)
  && /if \(!el\.ghdAsked\) \{ el\.ghdAsked = true;/.test(read('server/render/row-render.ts')),
  'a review asked for a minute ago is missing until the next pass, a reload held down spends the 30 searches GitHub gives a minute, or every list change scans the checkouts of every row again');
check('who is in a checkout is noted before its machine counts as looked at',
  /const noted = paths\.map\([^;]*;\s*this\.presentLooked\.set\(host, Date\.now\(\)\);/.test(svc),
  'after a restart an open decision reads "Its terminal ended" while its terminal is there, until the page is loaded again');
check('my own ticks and items of a checkout are forgotten only once every machine was read',
  /if \(this\.clonesWalked && !unread\.size && this\.allHosts\.every\(\(host\) => this\.walked\.has\(host\) && !this\.remotes\.get\(host\)\?\.error\)\) this\.progress\.keep\(subjects\);/.test(svc),
  'a restart, or an ssh host asleep for one pass, deletes every TODO change the user made on a checkout');
// The notification prompts are editable like every other, and the dialog shows the frame that is sent.
// Development only: a saved prompt rewrites its built-in text in the source.
// The switch is a file in this checkout's data/ (not in git, not synced), and
// an A/B container never rewrites the code it measures.
check('saving a prompt rewrites the built-in text only when this checkout\'s data/dev.json asks, never under TWIN_SERVERS',
  (() => {
    const dev = read('server/data/prompt-defaults.ts');
    return /if \(process\.env\.TWIN_SERVERS === 'true' \|\| !existsSync\(FLAG\)\) return false;/.test(dev)
      && /join\(import\.meta\.dirname, '\.\.\/\.\.\/data\/dev\.json'\)/.test(dev)
      && /if \(!isPluginPrompt\(id\) && promptsAsDefaults\(\) && normalized\(text\) !== DEFINITIONS\[id\]\.builtIn\)/.test(read('server/data/prompts.ts'))
      && !/dev\.json/.test(read('server/data/settings-sync.ts'));
  })(),
  'an A/B run or a synced machine rewrites prompts.ts behind the user\'s back');
check('the notification prompts are built by one frame for the dialog and for the question',
  /eventFrame\(prompts\.fill\('needsMe', \{ username: of\.username \}\), of\)/.test(read('server/data/event-judge.ts'))
  && /return eventFrame\(SLOT, of\.event\)/.test(read('server/data/prompt-docs.ts'))
  && /\$\{guarded\(rules\)\}/.test(read('server/data/event-judge.ts')),
  'the prompt dialog of a notification shows a frame that is not what the AI is sent');

// --- the TODO panel: finishing a step, and looking again ----------------------
// What is finished is the model's to remember (a restart must not bring a step
// back), and the judge is asked again only when the USER did something: its
// own "this step is done" must not be a reason to ask it once more.
const todoProgress = read('server/data/todo-progress.ts');
const deepSrc = read('server/data/deep-judge.ts');
check('a ticked TODO step is remembered, crossed out, and makes the judge name the next one; refresh asks about every TODO',
  /finishStep\(subject: string\): void \{[\s\S]*?this\.progress\.markDone\(subject, step\.title, false\);\s*this\.redeepen\(subject\);/.test(svc)
  && /refreshTodos\(\): void \{\s*for \(const subject of this\.deeps\.keys\(\)\) \{\s*this\.progress\.ask\(subject\);\s*this\.redeepen\(subject\);/.test(svc)
  // Judge and agent changes do not move the stamp. Manual checklist changes and refreshes can do so.
  && /if \(verdict\.at >= asked \|\| !this\.progress\.knows\(url\)\) for \(const change of verdict\.todo\) this\.applyTodo\(url, change, 'judge', true\);/.test(svc) && /this\.progress\.add\(subject, item, auto, /.test(svc)
  && /for \(const change of changes\) this\.applyTodo\(subject, change, change\.by, !change\.user\);/.test(svc)
  && /this\.done\(subject\)\.filter\(\(step\) => !step\.auto\)/.test(todoProgress) && /\.filter\(\(item\) => !item\.auto\)\.map\(\(item\) => item\.title\)/.test(todoProgress)
  && /'deep\/\d+', stamp, item\.html_url,/.test(deepSrc) && /required: \['statusText', 'statusClass', 'todo', 'detail'\]/.test(deepSrc)
  && /pathname === '\/api\/todo-done' && req\.method === 'POST'/.test(srv) && /pathname === '\/api\/todo-refresh' && req\.method === 'POST'/.test(srv)
  && /id="todo-check-\$\{attr\(stepId\(todo\.subject, step\.title\)\)\}"/.test(read('server/render/tray-html.ts')) && /<s>\$\{escapeHtml\(step\.title\)\}<\/s>/.test(read('server/render/tray-html.ts')),
  'a finished step that comes back after a restart, a judge that re-asks itself in a loop, or a next step that appears already ticked');

// The TODO is what waits on me. Terminals at work that I looked at lately are
// work going on; at work and unseen for an hour, the judge is asked again and
// told so, and it names a step only when that work looks stuck.
check('the TODO leaves out checkouts whose terminals are at work and seen lately, and the judge names a check only for a stuck one',
  /return this\.activity\.state\(addr\) !== 'active' \|\| now - this\.seenAt\(addr, now\) >= UNSEEN_MS;/.test(svc)
  && /if \(!mine\(deep\?\.clone \?\? \(row\.ai && this\.cloneFor\(row, row\.ai\)\?\.path\)\)\) continue;/.test(svc)
  && /this\.uncheckedTodos\(seen, hidden, new Map\(\[\.\.\.checkouts\]\.filter\(\(\[addr\]\) => mine\(addr\)\)\)\)/.test(svc)
  && /this\.checkEndedTurns\(Date\.now\(\)\);/.test(svc)
  && /if \(kind === 'terminals'\) this\.lookedAt\.set\(checkout, Date\.now\(\)\);/.test(svc)
  && /githubService\.terminalShown\(addr, sid\);/.test(srv) && /sids\.forEach\(\(sid\) => githubService\.terminalGone\(sid\)\)/.test(srv)
  && /document\.addEventListener\('visibilitychange', \(\) => hubs\.forEach\(\(hub\) => \(document\.hidden \? hub\.pause\(\) : hub\.reopen\(\)\)\)\);/.test(read('public/terminal.ts'))
  && /if \(document\.hidden\) return;/.test(read('public/terminal.ts'))
  && /const terminals = logs && `\$\{activity\}\\n\\n\$\{logs\}`;/.test(deepSrc)
  && /Suggest checking a terminal only when it looks stuck/.test(deepSrc),
  'a TODO about work an agent is doing in front of me, a long migration flagged as stuck, or a stuck script nobody is told about');
// A checkout with terminals: its line is worked out by code, the AI is a
// stall check on two clocks, and the in-depth judge is only for checkouts
// without terminals (docs/overhaul-spec.md, part 1).
check('a checkout with terminals gets one stall check when its last agent\'s turn ends, never the in-depth judge, and is red only when the user is needed',
  /if \(!clone \|\| this\.withTerminals\.has\(clone\.path\)\) return;/.test(svc)
  && /if \(addr && this\.withTerminals\.has\(addr\)\) \{ this\.restateWorking\(ai, addr\); return; \}/.test(svc)
  && /if \(!agents\.length \|\| agents\.some\(\(agent\) => agent\.state\.state === 'working'\)\) continue;/.test(svc)
  && /if \(this\.turnStalls\.get\(addr\)\?\.for === last\) continue;/.test(svc)
  && /if \(this\.askedDecisions\(addr\)\.length\) continue;/.test(svc)
  && /`Stalled\.\.\. Proposed next step: \$\{stall\.nextStep\}`/.test(svc)
  && !/stallsDue|PROMPTLESS_MS/.test(svc + read('server/data/terminal-activity.ts')),
  'a busy checkout judged every five minutes by opus, a frozen one never checked, or a red row nobody needs the user for');
// What I ticked goes to the end of its group, with its row when nothing is left
// to do there (a row is drawn once per page); what the judge found done, never.
check('ticked TODO steps come after every pending one, with their row, and a step the judge found done is not drawn',
  /steps, done: this\.progress\.done\(subject\)\.filter\(\(step\) => !step\.auto && /.test(svc)
  && /\+ todos\.map\(\(todo\) => todoItem\(todo, view\)\)\.join\(''\)\s*\/\/[^\n]*\n\s*\+ todos\.map\(\(todo\) => doneItem\(todo, view\)\)\.join\(''\)/.test(read('server/render/tray-html.ts'))
  && /\+ \(pending\(todo\) \? '' : todoRow\(todo, view\)\)/.test(read('server/render/tray-html.ts'))
  && /if \(!pending\(todo\)\) return '';/.test(read('server/render/tray-html.ts'))
  && !/found done/.test(read('server/render/tray-html.ts')),
  'a done step drawn between the ones still to do, a row drawn twice, or a step the judge ticked shown as if I had');

// "Mergeable: MERGEABLE" only means no conflict; a judge read it as "merge
// it". The framework says what GitHub's merge button would do, who the author
// is, and — in the part of the prompt no edit reaches — whose merge it is.
check('the judges are told the merge state and the author, and the TODO never offers merging someone else\'s pull request',
  /mergeStateStatus,author,/.test(read('server/data/github-api.ts')) && /`Merge state: \$\{mergeState\(d\.mergeStateStatus\)\}`/.test(aiStatus)
  && /BLOCKED: 'BLOCKED — GitHub will NOT merge it now/.test(aiStatus) && /`Author: @\$\{d\.author\?\.login \|\| pr\.author \|\| 'unknown'\}`/.test(aiStatus)
  && /A pull request whose author is not \$\{me\} is its author's to merge\. Never add\n  merging it/.test(deepSrc)
  && /when merging is the open item, say in the detail\n  whether its merge state lets GitHub merge it right now/.test(deepSrc),
  'a TODO that says "merge it" for a blocked pull request, or for one that is not mine');

check('stacked cells are as wide as the row, the artifacts cell included',
  /@media \(max-width: 900px\) \{\s*\.artifacts-col, #tab-checkouts \.status-col \{ width:100%; \}/.test(read('server/render/artifact-view.ts'))
  && /td \{ border-bottom: none; box-sizing: border-box; \}/.test(read('server/render/row-render.ts')),
  'artifact names broken into a 14%-wide column, or a status that runs off the right edge of a narrow window');

check('the judges know which teams I am in, so a review asked of my team is mine and never "ask the team"',
  /gh\(\['api', 'user\/teams', '--paginate'/.test(svc) && /judgeItem\(item, \{ login: this\.username, teams: this\.teams \}, \(url\) => this\.listedPr\(url\)\)/.test(svc)
  && /myTeams\(pr, d, me\),/.test(aiStatus) && /so a review asked of one of them is one I can give/.test(aiStatus)
  // ...except on my own PR, where GitHub never counts my approval: "self-review via my team" is wrong advice.
  && /must come from ANOTHER member: [^`]*Never suggest that I review or approve my own PR\.\$\{VERBATIM\}`/.test(aiStatus)
  // A team is named by its slug, word for word: "a performance team member" is a team the user has to guess.
  && /const VERBATIM = '[^']*exactly as its slug is given[^']*never paraphrase it/.test(aiStatus) && /"your review"\.\$\{VERBATIM\}`/.test(aiStatus)
  && /Never add asking one of my own teams to review\./.test(deepSrc),
  'a TODO that tells me to ask my own team for a review, or a status telling me to approve my own PR');

// Plugins live outside this repository and are handed plain data: a keystroke
// event, a checkout's context, a chip they return. They never reach a page, and
// an A/B run never loads one.
{
  const pluginsSrc = read('server/data/plugins.ts');
  const contract = read('shared/plugin.ts');
  check('plugins load from the user\'s config folder (never under TWIN_SERVERS), get plain data, and a plugin\'s throw reaches the console',
    /const DIR = join\(HOME, 'plugins'\);/.test(pluginsSrc) && /process\.env\.TWIN_SERVERS === 'true' \|\| !existsSync\(DIR\)/.test(pluginsSrc)
    && /console\.error\(`plugin \$\{plugin\.name\}: \$\{what\} failed —`, err\)/.test(pluginsSrc)
    && !/^import (?!type )/m.test(contract)
    && /this\.noteTyped\(host, repo, clone, looked\.typed\.get\(/.test(svc) && /_pluginChips: this\.plugins\.chips\(clone\.path\)/.test(svc)
    && /data-testid="plugin-chip"/.test(rowRender) && !/from '[^']*data\/plugins\.ts'/.test([rowRender, read('server/render/dashboard-html.ts'), read('server/render/tray-html.ts')].join('\n')),
    'a plugin that can break the dashboard, reach a page, or run during an A/B capture');
}
// A script as an argument has a cap (Linux: 128 KB for one); the skill install
// outgrew it and no ssh host got the skill. Scripts travel on stdin.
check('a shell script sent to a machine travels on stdin, never as one long argument',
  /const RUN_FROM_STDIN = 'f=\$\(mktemp\) && cat > "\$f" && \{ sh "\$f"; rc=\$\?; rm -f "\$f"; exit \$rc; \}';/.test(read('server/lib/helpers.ts'))
  && /ssh\(host, RUN_FROM_STDIN, \{[^\n]*stdin: script \}\)/.test(read('server/lib/helpers.ts')) && !/sh -c \$\{shq\(script\)\}/.test(read('server/lib/helpers.ts')),
  '"Argument list too long": the skill never reaches an ssh host');
// ONE resolver decides which tmux to call, on every machine, for the dashboard
// and for the skill's scripts alike: two copies drifted once, and the scripts'
// bare `tmux` reached a 3.6a server with a 3.4 client — silently, so no
// artifact ever learned the user had typed, and none went old.
{
  const skillScripts = 'skills/github-ai-dashboard-superpowers/scripts';
  const resolver = read(`${skillScripts}/tmux`);
  const tmuxNow = read('server/data/tmux.ts');
  // A script that defines `tmux() { sh …/tmux …; }` calls the resolver by that name; any other `tmux` call is the PATH's.
  const bareTmux = ['artifact', 'coop'].filter((name) => !/^tmux\(\) \{ sh "\$\(dirname "\$0"\)\/tmux" "\$@"; \}$/m.test(read(`${skillScripts}/${name}`)))
    .filter((name) => read(`${skillScripts}/${name}`).split('\n')
    .some((line) => !/^\s*#/.test(line) && /(^|[\s;&|(`$])tmux\s+(-u|list-|new-|set-|attach|display|kill|send|has-)/.test(line)));
  check('one tmux resolver for the dashboard and the skill: the tmux that can talk to the running server, said out loud when none can',
    /server exited unexpectedly\|protocol version mismatch/.test(resolver) && /exec "\$bin" -u "\$@"/.test(resolver)
    && /const RESOLVER = readFileSync\(new URL\('\.\.\/\.\.\/skills\/github-ai-dashboard-superpowers\/scripts\/tmux'/.test(tmuxNow) && !/WHERE_IS_TMUX|pgrep/.test(tmuxNow)
    && /tmux\(\) \{ sh "\$\(dirname "\$0"\)\/tmux" "\$@"; \}/.test(read(`${skillScripts}/artifact`)) && /tmux\(\) \{ sh "\$\(dirname "\$0"\)\/tmux" "\$@"; \}/.test(read(`${skillScripts}/coop`))
    && /'scripts\/tmux'/.test(read('server/data/skill-install.ts')) && !bareTmux.length
    && /failed, so this artifact does not know when the user last typed/.test(read(`${skillScripts}/artifact`)),
    bareTmux.length ? `these skill scripts call tmux by name, not through scripts/tmux: ${bareTmux.join(', ')}`
      : 'a second way of finding tmux, or a failure that reads as "the user never typed"');
}

// --- the tray window keeps itself current -------------------------------------
// The tray app is a window on /tray and is restarted by nobody. So the page has
// to pick up new data AND a restarted server's new markup on its own.
const trayHtml = read('server/render/tray-html.ts');
check('an open tray page is patched as its lists change, and reloads when the server was restarted',
  /data-init="@get\('\$\{href\('\/api\/tray-live', \{ build: view\.build \}, view\.query\)\}', \{retryMaxCount: Infinity\}\)"/.test(trayHtml)
  && /data-effect="\$_reload && location\.reload\(\)"/.test(trayHtml)
  && /if \(param\(req, 'build'\) !== BUILD\) \{ signals\(patch, \{ _reload: true \}\); return; \}/.test(srv)
  && /req\.on\('close', \(\) => \{ open = false; \}\);/.test(srv) && /build: BUILD, live: !TWIN_SERVERS,/.test(srv),
  'a tray window that shows yesterday\'s page until the app is restarted, or a stream that outlives its page');
// A patch resets every attribute it carries, and a tab's class and a pane's
// display are the page's own state.
check('the tray stream patches the lists and the counts, never a tab or a pane',
  /return `\$\{feedCount\(view\)\}\$\{oldCount\(view\)\}\$\{unimportantCount\(view\)\}\$\{todoCount\(view\)\}\$\{hiddenCount\(view\)\}\$\{trayFeed\(view\)\}\$\{trayOld\(view\)\}\$\{trayUnimportant\(view\)\}\$\{trayFocusButton\(view\)\}\$\{trayFocusPanel\(view\)\}\$\{trayTodos\(view\)\}\$\{hiddenCheckoutsSetting\(view\)\}\$\{peerSetting\(view\.peer\)\}\$\{agentSetupSetting\(view\.agentSetup, view\.query\)\}`;/.test(trayHtml)
    // The hidden list's fold sits OUTSIDE the patched list: the list is patched, the fold's open state is the page's.
    && /<div data-show="\$_hiddenOpen" style="display:none">\$\{hiddenCheckoutsSetting\(view\)\}<\/div>/.test(trayHtml)
    // "focus on projects" in the TODO: the button and the dialog's panel are patched, the dialog (open or closed) is the page's.
    && /focusPanel\(view\.focus, view\.query, 'tray'\)/.test(trayHtml) && /\$\{trayFocusButton\(view\)\}\$\{focusDialog\(view\.focus, view\.query, 'tray'\)\}/.test(trayHtml),
  'the open pane snaps back to the default every two seconds');

// A TODO is a checkout with a step on top. Its row is THE checkout row — one
// function, so the tray cannot show a branch, a chip or a status the Checkouts
// tab does not, and a verdict patched by id lands in both.
check('the tray\'s TODO, the Checkouts tab and the terminals dialog draw a checkout with the same function',
  (rowRender.match(/export function checkoutRow\(/g) || []).length === 1 && !/function checkoutRow/.test(dashboard)
  && /checkouts\.map\(\(item\) => checkoutWithArtifacts\(item, /.test(dashboard) && /const ctx = trayCtx\(todo\.row, view\);/.test(trayHtml) && /\{ \.\.\.ctxFor\(row, view\.query, view\.vscode, view\.columnLayouts, view\.rowView\), \.\.\.\(stack && \{ stack \}\) \}/.test(trayHtml) && /return checkoutWithArtifacts\(todo\.row, ctx, /.test(trayHtml)
  && /return checkoutRow\(item, ctx, repoColor, artifactsCell\(/.test(read('server/render/artifact-view.ts'))
  && /\$\{ROW_CSS\}/.test(dashboard) && /\$\{ROW_CSS\}/.test(trayHtml),
  'two renderers of one row, drifting apart');
// A row drawn without headings (the tray, the terminals dialog) resizes in its
// own view: its widths are saved under the view and the kind of row, and the
// page it is on holds the stylesheet a save patches.
check('rows outside the dashboard\'s tables resize per view and per kind of row',
  /\.\.\.\(ctx\.view && viewResize\(`\$\{ctx\.view\}\$\{kind\}`, ctx\.query\)\)/.test(rowRender)
  && ['Checkout', 'Pr', 'Issue', 'Correspondence'].every((kind) => rowRender.includes(`rowAttrs(ctx, '${kind}')`))
  && /tr\[data-cw=\$\{table\}\] > td\.\$\{column\}/.test(rowRender) && /\+ columnWidthStyle\(view\.columnWidths\)/.test(trayHtml)
  && /<table id="todos" class="cw-view"/.test(trayHtml) && /ctxFor\(checkout, query, vscode, columnLayouts, 'terminals'\)/.test(read('server/render/terminal-view.ts'))
  && /class="term-row cw-view"/.test(read('server/render/terminal-view.ts')),
  'a row in a dialog with no way to resize it, or one whose drag resizes the dashboard\'s own table');

// --- ssh hosts ---------------------------------------------------------------
// A clone is named by an ADDRESS — a path here, `ssh://host/path` on an ssh
// host — and runIn() is the one place that turns it into a spawn or an ssh
// call. An address handed to spawn's `cwd` is a directory that does not exist:
// ENOENT, which reads as "git is not installed".
const helpers = read('server/lib/helpers.ts');
const cwdOnAddr = ['server/data/github-service.ts', 'server/data/ai-status.ts', 'server/data/tmux.ts']
  .filter((file) => /cwd:\s*(clonePath|addr|item\._checkoutPath|workDir)/.test(read(file)));
check('a command in a clone goes through runIn(), never spawn\'s cwd',
  cwdOnAddr.length === 0 && /export function runIn\(addr: string/.test(helpers),
  `a clone address used as a cwd in: ${cwdOnAddr.join(', ')}`);
// A server has no terminal. Without BatchMode an ssh that wants a password
// waits for one until the timeout; without `--` a host is one typo from being
// an option.
check('ssh never prompts, and a host can never be read as an option',
  /'BatchMode=yes'/.test(helpers) && /\[\.\.\.SSH_OPTIONS, '--', host, script\]/.test(helpers)
  && /assertHostName\(host\)/.test(svc),
  'an ssh call that can prompt hangs a request; a host that can be an option is command injection');
// The walk is what a host gets just for being listed. It must not write there.
const repoScan = read('server/data/repo-scan.ts');
// Every git command a host is sent is in the part the walk and the per-repo refresh share.
const walkScript = repoScan.match(/const HOST_RECORDS = `[\s\S]*?done`;/)?.[0] ?? '';
check('the walk of an ssh host is read-only',
  /--no-optional-locks status/.test(walkScript) && !/git -C "\$d" (?!config --get|symbolic-ref|rev-parse|rev-list -n 1 |log -1 --format=%ct|--no-optional-locks status)/.test(walkScript)
  && /\| \$\{HOST_RECORDS\}\n`;/.test(repoScan) && !/\bgit\b/.test(repoScan.match(/export const hostFindGits = \(\): string => \{\n[\s\S]*?\n\};/)?.[0].replace(/-name \.git/, '') ?? 'git'),
  'a plain `git status` refreshes the index of a machine that was only asked to be looked at');
// Sorting moves rows the server drew; the choice lives in one declared signal
// per table and in localStorage. Days is the smaller of GitHub's and the checkout's.
{
  const { shownDays, daysCell, sortHeading, sortEffect, SORT_KEYS } = await import('../server/render/row-render.ts');
  check('every table sorts by a declared, remembered choice',
    SORT_KEYS.every((key) => new RegExp(`'${key}'`).test(dashboard + rowRender)) && /_sort: \$\{attr\(sortSignal\)\}/.test(dashboard)
    && /localStorage\.setItem\('sort', JSON\.stringify\(\$_sort\)\)/.test(dashboard) && /\$_sort\.repos = /.test(sortHeading('repos', 'days-col', 'Days'))
    && /data-effect=/.test(sortEffect('repos')) && !/"/.test(sortEffect('repos').slice(' data-effect="'.length, -1)),
    'a heading that sorts nothing, or a sort forgotten at the next reload');
  const ago = (days, hours = 0) => Date.now() - days * 86_400_000 - hours * 3_600_000;
  const iso = (ms) => new Date(ms).toISOString();
  check('Days is the newer of the last GitHub update and the last edit in the checkout',
    shownDays({ section: 'mine', updated_at: iso(ago(9)), _lastEditAt: ago(2) }) === 2 && shownDays({ section: 'mine', updated_at: iso(ago(1)), _lastEditAt: ago(5) }) === 1
    && shownDays({ section: 'mine', updated_at: iso(ago(4)) }) === 4 && shownDays({ section: 'checkout', updated_at: iso(ago(0)), _lastEditAt: ago(7) }) === 7
    && shownDays({ section: 'checkout', updated_at: iso(ago(0)) }) === undefined && shownDays({ section: 'checkout', _checkoutPRDiscovered: true, updated_at: iso(ago(3)), _lastEditAt: ago(8) }) === 3,
    'a checkout worked on today that reads 40d because its pull request is quiet, or a checkout without one that reads nothing');
  // Sorted by the time, not the day count: up is freshest first, inside a day too, and the Checkouts tab starts that way.
  const key = (at) => daysCell(0, { section: 'checkout', updated_at: iso(ago(0)), _lastEditAt: at }).match(/data-sort="(\d+)"/)?.[1] ?? '';
  const [hourOld, twoHoursOld, none] = [key(ago(0, 1)), key(ago(0, 2)), key(undefined)];
  check('Days sorts by time, freshest first, and is the Checkouts tab\'s default',
    hourOld.localeCompare(twoHoursOld, undefined, { numeric: true }) < 0 && twoHoursOld.localeCompare(none, undefined, { numeric: true }) < 0
    && /\$_sort\.repos \|\| 'days-col:1'/.test(sortEffect('repos')) && /dataset\.sort/.test(sortEffect('repos')),
    'two checkouts edited today in any order, or a Checkouts tab that opens unsorted');
}
// Connected hosts are per data directory, so an A/B run that connects the fake
// host does not grow every other test's Checkouts tab.
check('the ssh host list follows the request\'s data directory',
  /sshFor\(req\)\.connect\(host\)/.test(srv) && /sshFor\(req\)\.disconnect\(/.test(srv) && /checkoutRows\(hosts\)/.test(srv),
  'a host connected by one test run would show its clones on every page');
// The A/B containers get a stand-in `ssh` that knows one host and runs it in a
// directory of the container. A real client there could reach real machines.
const dockerfile = read('twin-servers/Dockerfile');
const fakeSsh = read('twin-servers/fake-ssh/ssh');
check('the A/B containers can only "ssh" to the fake host',
  /twin-servers\/fake-ssh\/ssh \/usr\/local\/bin\/ssh/.test(dockerfile) && !/openssh/.test(dockerfile.replace(/^#.*$/gm, ''))
  && /\[ "\$host" != fake-dev \]/.test(fakeSsh) && /exit 255/.test(fakeSsh),
  'a test that connects, checks out or clones must not be able to do it on a real machine');

// --- tmux terminals -----------------------------------------------------------
// The activity tracker, driven with screens and a clock of its own: the two
// things the in-depth judge is asked again on are a change of state and five
// minutes of staying active, and a first look or a still screen is neither.
{
  const { TerminalActivity } = await import('../server/data/terminal-activity.ts');
  const reports = [];
  const tracker = new TerminalActivity((addr, state) => reports.push(`${addr}:${state}`));
  const all = () => true;
  const look = (seconds, screens, size = '80x24') => tracker.sample(all, new Map(Object.entries(screens).map(([addr, screen]) => [addr, { screen, size }])), seconds * 1000);
  look(0, { a: '1', b: 'x' });
  const first = tracker.state('a') === 'frozen' && reports.length === 0;
  look(20, { a: '2', b: 'x' });
  const woke = tracker.state('a') === 'active' && tracker.state('b') === 'frozen' && reports.join() === 'a:active';
  // Changing every 20 seconds for five minutes: one more report, at the five-minute mark, and none before.
  for (let t = 40; t <= 300; t += 20) look(t, { a: String(t), b: 'x' });
  const quietBefore = reports.join() === 'a:active';
  look(320, { a: '320', b: 'x' });
  const again = reports.join() === 'a:active,a:active';
  // Then still: frozen exactly when a minute has passed since the last change.
  look(360, { a: '320', b: 'x' });
  const notYet = tracker.state('a') === 'active';
  look(380, { a: '320', b: 'x' });
  const froze = tracker.state('a') === 'frozen' && reports.join() === 'a:active,a:active,a:frozen';
  // Its last terminal closed: forgotten — but only by a look at ITS machine.
  tracker.sample((addr) => addr === 'b', new Map(), 400000);
  const kept = tracker.state('a') === 'frozen' && tracker.state('b') === null;
  check('a checkout\'s terminals are reported once per change of state and once per five minutes at work',
    first && woke && quietBefore && again && notYet && froze && kept,
    'an opus run on every look at a busy terminal, or none when one falls still');
  // A page opening a terminal resizes it and the agent's screen is drawn again: not work (2026-12-15, the row read
  // "Working..." for a minute after the tab opened). A change at the same size still is.
  const resized = new TerminalActivity(() => {});
  const view = (seconds, screen, size) => resized.sample(all, new Map([['d', { screen, size }]]), seconds * 1000);
  view(0, 'box 80', '80x24'); view(20, 'box 70', '70x30');
  const redrawQuiet = resized.state('d') === 'frozen';
  view(40, 'box 70 printed', '70x30');
  const workCounted = resized.state('d') === 'active';
  check('a screen drawn again at another size is not work, and a change at the same size is',
    redrawQuiet && workCounted && /'#\{pane_width\}x#\{pane_height\}'/.test(read('server/data/tmux.ts')),
    'a row reading Working... for a minute because a page opened the terminal');
  check('the start hook registers exact questions and the stop hook records replies before running other checks',
    /registerPrompt\(where, text\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/prompt-questions.ts'))
      && /responseFormat\(questions\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/prompt-questions.ts'))
      && /publishTranscriptAnswers[\s\S]*?if \(unanswered.length\)[\s\S]*?process.exit\(0\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/stop-hook.ts'))
      && /publishTranscriptAnswers\(where, input.cwd, input.transcript_path\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/notices.ts')),
    'an answered question is repeated, or skipped while other stop checks run');
  // The 'stalling' check reads no artifacts but the decisions waiting for the user, plus the background shells still
  // running (the user, 2026-12-15): ~100 old artifact titles were 11,000 of its 13,000 characters, and it could not see a shell.
  {
    const { readTranscript } = await import('../skills/github-ai-dashboard-superpowers/scripts/hooks/context.ts');
    const { writeFileSync, rmSync } = await import('node:fs');
    const file = `${(await import('node:os')).tmpdir()}/running-${process.pid}.jsonl`;
    const start = (id, call, what) => [
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: call, name: 'Bash', input: { command: 'x', description: what, run_in_background: true } }] } }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: call, content: `Command running in background with ID: ${id}. Output is being written to: f` }] } }),
    ];
    writeFileSync(file, [...start('a1', 't1', 'Build'), ...start('b2', 't2', 'Ask'), ...start('c3', 't3', 'Watch'),
      JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>' }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't4', content: 'Successfully stopped task: c3 (x)' }] } })].join('\n') + '\n');
    const running = readTranscript(file).running;
    const { NO_TURN, TURN_SCHEMA, turnPrompt } = await import('../skills/github-ai-dashboard-superpowers/scripts/hooks/checks.ts');
    const oneCall = turnPrompt((name) => name, NO_TURN);
    rmSync(file, { force: true });
    check('the stalling check reads what was asked for, the tasks still open, the decisions waiting for the user and the shells still running, no other artifact',
      running.join('|') === 'Ask' && /stalling: \{\s*id: 'stopStalling', title: 'Stalling', reads: \['goal', 'user', 'open-tasks', 'pending-decisions', 'running-shells', 'last-message'\]/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/checks.ts')),
      'every artifact title, 13,000 characters, and no word of a shell still running');
    // A /goal is no message of the user's: dropped, undone work it asked for passed as "limits" (2026-12-23).
    const goals = (...verdicts) => { writeFileSync(file, verdicts.map((verdict) => JSON.stringify({ type: 'attachment', attachment: { type: 'goal_status', condition: 'All layouts', ...verdict } })).join('\n')); const { goal } = readTranscript(file); rmSync(file); return goal; };
    check('the hooks know the /goal until it is met, cleared or given up',
      goals({ met: false, sentinel: true }) === 'All layouts' && goals({ met: false, sentinel: true }, { met: false, reason: 'not yet' }) === 'All layouts'
        && goals({ met: false }, { met: true }) === '' && goals({ met: false }, { met: false, failed: true }) === '',
      'an agent that stops short of its goal, and a stalling check that cannot tell');
    // Words and fix as two fields: one string, "<its words>": <fix>, came back from Sonnet as an object or as broken
    // JSON in 8 of 60 calls, and the agent was told [object Object] (2026-12-16).
    check('the checks of the one call answer words and fix as two fields, each under its key, and the hook joins them into one line',
      ['stalled', 'needs', 'attachment-required'].every((key) => oneCall.includes(`<${key}>`)) && TURN_SCHEMA.required.join('|') === 'stalled|needs|attachment-required'
        && /\{ schema: TURN_SCHEMA \}\)[\s\S]*?parsed\[CHECKS\[name\]\.key\]!\.map\(/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/stop-hook.ts')),
      'the agent told [object Object] instead of what it left undone');
  }
  // 'Needs the user' and 'reports attached' are told the titles a running background `report ask` is sending the user
  // (the user, 2026-12-15): while it checks a report, both took it for unasked and unattached, 37 of 80 refusals that day.
  {
    const { readTranscript } = await import('../skills/github-ai-dashboard-superpowers/scripts/hooks/context.ts');
    const { writeFileSync, rmSync } = await import('node:fs');
    const file = `${(await import('node:os')).tmpdir()}/asking-${process.pid}.jsonl`;
    const start = (id, call, command) => [
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: call, name: 'Bash', input: { command, run_in_background: true } }] } }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: call, content: `Command running in background with ID: ${id}. Output` }] } }),
    ];
    writeFileSync(file, [...start('k1', 't1', 'node scripts/report ask --report a --artifact-title "Decide: one"'), ...start('k2', 't2', 'node scripts/report ask --report b'),
      ...start('k3', 't3', 'bash build.sh'), ...start('k4', 't4', 'node scripts/report ask --report c --report d --new-decision'), JSON.stringify({ type: 'queue-operation', content: '<task-id>k2</task-id>' })].join('\n') + '\n');
    const asking = readTranscript(file).asking;
    rmSync(file, { force: true });
    const checks = read('skills/github-ai-dashboard-superpowers/scripts/hooks/checks.ts');
    check('the needs and attachment-required checks are told what a running report ask is asking the user',
      asking.join('|') === 'Decide: one|c, d' && /needs: \{ id: 'stopNeeds', title: 'Needs the user', reads: \['asking', 'last-message'\]/.test(checks)
        && /reads: \['artifacts', 'asking', 'last-message'\]/.test(checks),
      'both checks took a report still being checked for unasked and unattached: 37 of 80 refusals in one day');
  }
  // The 'coop log written' check judges the agent's actions since its last `coop log` call, read-only tools dropped, and
  // makes no call when there are none (the user, 2026-12-15): judging the last message missed a change it left out.
  {
    const { readTranscript } = await import('../skills/github-ai-dashboard-superpowers/scripts/hooks/context.ts');
    const { writeFileSync, rmSync } = await import('node:fs');
    const file = `${(await import('node:os')).tmpdir()}/unlogged-${process.pid}.jsonl`;
    const call = (name, input) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: name, name, input }] } });
    writeFileSync(file, [call('Edit', { file_path: 'a.ts' }), call('Bash', { command: 'sh ~/.claude/skills/x/scripts/coop log me "edited a.ts"' }),
      call('Read', { file_path: 'b.ts' }), call('Bash', { command: "python3 - <<'EOF'\nprint('scripts/coop log')\nEOF" }),
      call('Bash', { command: 'node scripts/report ask --report r --reply "the coop log written check"' }), call('Write', { file_path: 'c.ts' })].join('\n') + '\n');
    const unlogged = readTranscript(file).unlogged;
    rmSync(file, { force: true });
    check('the coop-log check judges the actions since the last coop log, read-only tools dropped, and makes no call when none',
      unlogged.length === 3 && unlogged[2] === 'Write: c.ts' && !unlogged.some((one) => one.startsWith('Read'))
        && /'coop-write': \{ id: 'stopCoopWrite', title: 'Cooperation log written', reads: \['unlogged-actions'\]/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/checks.ts'))
        && /context\.unlogged\.length > 0 \? \[judgeLog\(\)\] : \[\]/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/stop-hook.ts')),
      'the last message judged against 40 log lines: a change it left out went unlogged');
  }
  // No agent keeps a listener (the user, 2026-12-23): the dashboard types the answer into its terminal, as the user would.
  check('report ask returns once asked; the dashboard types the answer into the agent\'s terminal',
    !/setTimeout\(done, 1000\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/report'))
      && !/The user \$\{pick/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/questions.ts'))
      && (svc.match(/^    this\.tellAgent\(addr, /gm) ?? []).length === 3
      && !/untracked/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/stop-hook.ts')),
    'an answer on the dashboard reaches nobody until the user types in the terminal');
  // An agent's turn is told by its hooks, not by what its terminal prints (2026-12-15: two agents had ended, the
  // row read "Working..." because a third printed). One status for the checkout (the user, same day). The hooks write sessions/<terminal>, the service reads it on each look.
  const turnState = read('skills/github-ai-dashboard-superpowers/scripts/hooks/turn-state.ts');
  check('each agent\'s turn is told by its hooks: working on a prompt or a tool call, ended when the stop hook lets the turn end, on an interrupt or a minute idle; one status for the checkout: Working... while any works, its stall verdict once all are done',
    /writeTurnState\(input, reasons\.length \? 'working' : 'ended'\);/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/stop-hook.ts'))
      && /if \(event === 'UserPromptSubmit' \|\| event === 'PreToolUse'\) writeTurnState\(input, 'working', event === 'PreToolUse', true\);/.test(turnState)
      && /event === 'Interrupt' \|\| \(event === 'Notification' && input\.notification_type === 'idle_prompt'\)/.test(turnState)
      && /!process\.env\.GHD_STOP_HOOK/.test(turnState)
      && /\['UserPromptSubmit'\], \['PreToolUse'\], \['Interrupt'\], \['Notification', 'idle_prompt'\], \['SessionEnd'\]/.test(read('server/data/skill-install.ts'))
      && /const states = await sessionStates\(host, paths\)/.test(svc)
      && /if \(agents\.length\) return this\.agentsLine\(addr, agents\);/.test(svc) && /this\.checkEndedTurns\(Date\.now\(\)\);/.test(svc),
    'two agents done and waiting, the row reading Working... because a third one prints');
  // 2026-12-25, the user: a checkout goes red the moment a decision waits in any of its terminals.
  check('a decision waiting in any terminal of a checkout is its status, in red, before an agent at work is told of',
    /const decision = this\.askedDecisions\(addr\)\[0\];\s*if \(decision\) return \{ text: decision\.title, cls: 'bad', at: Date\.parse\(decision\.created\) \};\s*if \(agents\.length\) return this\.agentsLine\(addr, agents\);/.test(svc),
    'a decision nobody sees because another terminal of the checkout keeps it green');
}
// The TODO list is kept by the judge and the checkout's agents with the same
// four verbs (scripts/todo; the judge's "todo" answer). The judge's own changes
// must not make it ask again — that loops — while an agent's or mine must.
{
  const { TodoProgress } = await import('../server/data/todo-progress.ts');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'todo-'));
  const progress = new TodoProgress(join(dir, 'p.json'));
  const s0 = progress.stamp('x');
  progress.rename('x', 'Merge', 'Merge it', true); progress.remove('x', 'Run the QA skill', true);
  const judgeQuiet = progress.stamp('x') === s0;
  progress.rename('x', 'Merge it', 'Merge after review', false);
  const agentHeard = progress.stamp('x') !== s0;
  progress.add('x', 'Review the perf findings', true, 'Walk through the reports');
  const placed = progress.before('x', 'Review the perf findings') === 'Walk through the reports';
  const todo = read('skills/github-ai-dashboard-superpowers/scripts/todo');
  const judge = read('server/data/deep-judge.ts');
  check('the TODO list has one API: an agent\'s scripts/todo and the judge\'s answer, the judge\'s own changes never re-asking it',
    judgeQuiet && agentHeard && placed
      && /add\|done\|rename\|remove\)/.test(todo) && /export const TODO_VERBS = \['add', 'done', 'rename', 'remove'\] as const;/.test(read('shared/types.ts'))
      && /enum: \[\.\.\.TODO_VERBS\]/.test(judge) && /scripts\/todo/.test(judge) && /# Cooperation log/.test(judge)
      && /if \(verdict\.at >= asked \|\| !this\.progress\.knows\(url\)\) for \(const change of verdict\.todo\) this\.applyTodo\(url, change, 'judge', true\);/.test(svc)
      && /this\.takeAsked\(host, await takeTodoChanges\(host, paths\)\.catch\(/.test(svc),
    'agents and the judge editing the list two different ways, or a judge that re-runs on its own renames forever');
  // An item an agent adds on my order is mine, and the judge is told whose each item is (2026-12-10: the judge
  // removed "Make rule_applicable true by default" three minutes after an agent added it because I said so).
  check('a TODO change an agent makes on my order (todo --user) is mine, and the judge reads who added each item',
    /\[ "\$\{1:-\}" = --user \] && \{ user=user; shift; \}/.test(todo) && /"\$to" "\$user" >> "\$changes"/.test(todo)
      && /user: user === 'user'/.test(read('server/data/checkout-status.ts'))
      && /if \(known\) \{ if \(!auto\) known\.auto = false;/.test(read('server/data/todo-progress.ts'))
      && /'I added it' : item\.added === 'judge' \? 'an AI added it'/.test(read('server/data/deep-judge.ts'))
      && /added: this\.progress\.addedBy\(subject, title\)/.test(svc)
      && /todo --user add/.test(read('skills/github-ai-dashboard-superpowers/SKILL.md')),
    'an item the user told an agent to add is taken off by the judge minutes later, as if an AI had made it up');
}
// A checkout's status has ONE writer: the in-depth judge, with the prompt the
// user edits. Terminal news makes it run again (a second, fixed-prompt writer
// rewrote the status between runs and ignored every rule the user wrote).
// All news on a checkout goes through hasNews, which asks the judge once the
// news has been quiet a while: a burst is one run, and none when no terminal
// printed anything new.
{
  const cs = read('server/data/checkout-status.ts');
  check('checkout activity rechecks the in-depth judge after a quiet interval and reuses unchanged verdicts',
    /if \(!DEEP_JUDGE\) return;/.test(svc)
    && /void newLines\(addr, NEW_LINES_SHOWN\)\.then\(\(lines\) => \{\s*if \(!lines\) return;/.test(svc)
    && /if \(due\) clearTimeout\(due\.timer\);/.test(svc) && /Math\.min\(NEWS_QUIET_MS, since \+ NEWS_MAX_WAIT_MS - Date\.now\(\)\)/.test(svc)
    && !/this\.hasNews\(addr\);\s*(await )?this\.deepen\(/.test(svc) && !/followLive|liveRun/.test(svc)
    && /deepKey\(item, ai, clone, progress\.stamp, review\)/.test(svc)
    && /!row\.html_url && !clone\.dirty && !clone\.unpushed && \['main', 'master'\]/.test(svc) && /if \(cleanMain\(item, clone\)\) return;/.test(svc)
    // The user, 2026-12-24, of the TODOs button gone from a checkout just merged: "working on main branch should be valid too".
    && /cleanMain\(row, clone\) && !this\.withTerminals\.has\(clone\.path\)\) return undefined;/.test(svc)
    && /readDeepVerdict\(subject, clone\.path, key\)/.test(deepSrc)
    && !/askClaude|updateStatus|writeStatus/.test(cs + svc.match(/import .* from '\.\/checkout-status\.ts';/)[0]),
    'a checkout status written by a second prompt that ignores the user\'s rules, opus run on a terminal that printed nothing, or once per line of a burst of news');
  // Nothing an AI writes is cut to fit: an answer over its limit goes back to be written again.
  const { askWithin, overLimit } = await import('../server/data/claude.ts');
  const sent = [];
  const answers = ['x'.repeat(250), 'short enough'];
  const got = await askWithin('the prompt', async (prompt) => { sent.push(prompt); return answers.shift(); }, (a) => overLimit([['statusText', a]], 200), 'test');
  const fails = await askWithin('p', async () => 'y'.repeat(300), (a) => overLimit([['statusText', a]], 200), 'test').then(() => false, (err) => /still over the length limit/.test(err.message));
  check('an AI text over its limit is asked for again, never cut',
    got === 'short enough' && sent.length === 2 && sent[1].startsWith('the prompt') && /statusText: 250 characters, at most 200/.test(sent[1]) && fails
    && !/\bclip\(|TEXT_LIMIT|\.slice\(0, *TEXT|…`/.test([svc, cs, aiStatus, deep].join('\n'))
    && [aiStatus, deep].every((src) => /await askWithin\(prompt,/.test(src)),
    'a status that ends in "…" mid-thought, or one that fills half the row');
  // The user, 2026-12-26: "I don't want agents to bother, remove the tool", "Dashboard is managing status".
  const skillTexts = ['superpowers', 'explain-diff', 'suggest-improvements'].flatMap((name) => { const dir = `skills/github-ai-dashboard-${name}/`; return readdirSync(new URL(`../${dir}`, import.meta.url), { recursive: true }).filter((file) => file.endsWith('.md')).map((file) => read(dir + file)); });
  check('no agent writes a checkout\'s status: the dashboard alone does',
    !existsSync(new URL('../skills/github-ai-dashboard-superpowers/scripts/status', import.meta.url)) && !/scripts\/status'/.test(read('server/data/skill-install.ts'))
      && ![svc, cs, read('server/data/cooperation.ts')].some((src) => /status\.md/.test(src)) && !skillTexts.some((text) => /`status (set|ask)|scripts\/status/.test(text)),
    'an agent spends its turn on a line the dashboard works out by itself, and its old words stand on the row');
}
// Terminals are a page, left only by its back button: a dialog was one stray
// click or key away from cutting the user off from the agents running in it.
check('a row\'s tmux button is a link to the terminals page, which only its Open Dashboard link leaves',
  /<a class="inline-action" data-testid="tmux-action" href="\$\{href\('\/terminals', \{ clonePath \}, query\)\}">/.test(rowRender)
  // In the tray the page opens in the browser: the tray window hides on blur. The
  // tray app decides, so a row patched later or a dialog's button cannot miss it.
  && /if \(isDashboard\(url\) && new URL\(url\)\.pathname === '\/tray'\) return;/.test(read('tray/main.mjs'))
  && !/const browser = view === 'tray'/.test(rowRender)
  // A clone the checkout dialog cannot switch (dirty, diverged) gets the same buttons, to go and fix it.
  && (read('server/render/repo-picker-view.ts').match(/\$\{inlineActions\(\{ query, vscode \}, clone\.path\)\}/g) || []).length === 2
  && /: dashboardButton\(query\)\n/.test(read('server/render/terminal-view.ts'))
  && /pathname === '\/terminals' && req\.method === 'GET'\) \{\n[^\n]*\n    requireLocal\(req\);/.test(srv)
  && !/Escape/.test(read('server/render/terminals-page-html.ts')) && !/dlg-overlay/.test(read('server/render/terminals-page-html.ts')),
  'a terminals dialog an overlay click or Escape closes, with an agent at work inside');
check('the activity icon is inside every tmux button and follows two declared signals',
  />tmux terminals\$\{terminalActivityIcon\(clonePath\)\}<\/a>/.test(rowRender)
  && /title="no recent activity"/.test(rowRender)
  && /_termActive: '\$\{attr\(_termActive\)\}', _termFrozen: '\$\{attr\(_termFrozen\)\}', _statusAt: \$\{now\}/.test(dashboard)
  && /_termActive: '\$\{attr\(activity\._termActive\)\}', _termFrozen: '\$\{attr\(activity\._termFrozen\)\}'/.test(read('server/render/tray-html.ts'))
  && /_termActive: '\$\{attr\(_termActive\)\}', _termFrozen: '\$\{attr\(_termFrozen\)\}'/.test(read('server/render/terminals-page-html.ts'))
  && /_termActive: '\$\{attr\(activity\._termActive\)\}', _termFrozen: '\$\{attr\(activity\._termFrozen\)\}'/.test(read('server/render/tv-html.ts'))
  && /\+ liveStream\(query, live, build\)\n/.test(dashboard) && /live: !TWIN_SERVERS,\n    build: BUILD,\n    triage/.test(srv) && (srv.match(/if \(param\(req, 'build'\) !== BUILD\) \{ signals\(patch, \{ _reload: true \}\); return; \}/g) || []).length === 3 && !/data-on-interval/.test(rowRender),
  'an icon reading a signal the page never declared: an error on every row, and no icon');
// A machine's load line reads `$_hostLoad.<machine>` (host-view.ts) in the hosts
// dialog and the checkout dialogs. Every page that draws those dialogs declares
// the signal and carries the machines' colours, and every stream such a page
// holds sends the signal again as it changes: a line nothing patches says the
// load of the moment the page was drawn, for as long as it is open.
check('every page with a checkout dialog declares the machines\' load and colours, and its stream keeps the load current',
  ['server/render/dashboard-html.ts', 'server/render/tray-html.ts', 'server/render/terminals-page-html.ts'].every((file) => {
    const page = read(file);
    return /checkoutDialogHost\(\)/.test(page) && /_hostLoad: \$\{hostLoadValue\(/.test(page) && /\+ hostStyle\(/.test(page);
  })
  && (srv.match(/const load = JSON\.stringify\(hostLoadSignals\(/g) || []).length === 3
  && /\$_hostLoad\.\$\{loadKey\(host\)\}/.test(read('server/render/host-view.ts'))
  && /LOAD_SNIPPET/.test(read('server/data/host-watch.ts')) && /watchLocalLoad\(/.test(svc),
  'a load line reading a signal its page never declared, or one that never moves');
const tmuxSrc = read('server/data/tmux.ts');
const termView = read('server/render/terminal-view.ts');
// A checkout's status follows its terminals (onActivity). Two ways it went
// stale (2026-12-08): the new lines of all terminals were cut to their common
// tail, so the first terminals' news never reached the question; and a report
// that came while an update ran was dropped — often the one saying the work stopped.
{
  const { newest } = await import('../server/data/tmux.ts');
  const lines = Array.from({ length: 80 }, (_, n) => `line ${n} ${'x'.repeat(50)}`);
  const kept = newest(lines, 2000);
  check('a status update sees the newest terminal lines and rechecks review inputs after activity settles',
    kept.length <= 2000 && kept.endsWith(lines[79]) && !kept.includes('line 0 ')
      && /const share = Math\.floor\(budget \/ Math\.max\(1, news\.length\)\);/.test(tmuxSrc)
      && /void newLines\(addr, NEW_LINES_SHOWN\)/.test(svc)
      && /this\.newsDue\.delete\(addr\);\s*const row = /.test(svc)
      && /if \(!row \|\| !this\.deepen\(row, row\.ai!\)\)/.test(svc),
    'terminal context is cut before the newest lines, or a quiet checkout is never checked for changed review inputs');
}
const termEl = read('public/terminal.ts');
// A terminal route is a shell. The server listens on every interface, so each
// of them has to refuse the network by itself; one that forgets is a remote
// shell for anyone who can reach the port.
const termRoutes = srv.split("} else if (pathname").filter((branch) => /^[^\n]*'\/api\/terminals/.test(branch));
// A page may be looked at on another machine (a display): "this machine" there names the wrong one.
{
  const said = (path) => read(path).split('\n').filter((line) => !/^\s*(\/\/|\/?\*)/.test(line) && /this machine/i.test(line.replace(/\/\*.*?\*\/|\/\/ .*$/g, '')));
  const files = ['server/server.ts', ...readdirSync('server/render').map((f) => `server/render/${f}`), ...readdirSync('server/data').filter((f) => f.endsWith('.ts')).map((f) => `server/data/${f}`), 'server/lib/vscode.ts'];
  const found = files.flatMap((path) => said(path).map((line) => `${path}: ${line.trim().slice(0, 80)}`));
  check('no text the user reads says "this machine": it names the machine', found.length === 0, `"this machine" on a display's screen means the wrong one: ${found.join(' | ')}`);
}
check('every terminal route answers this machine only',
  termRoutes.length === 9 && termRoutes.every((branch) => /requireLocal\(req\)/.test(branch))
  && /req\.socket\.remoteAddress/.test(srv) && /req\.headers\.origin/.test(srv),
  termRoutes.length !== 9 ? `expected 9 terminal routes, found ${termRoutes.length}, so this proved nothing`
    : 'a terminal route without requireLocal() serves a shell to the network');
// The user, 2026-12-25: the page went on only from some of them, by the branch.
check('a checkout that was made opens its terminals page, whichever way it was made, and so does an ended terminal resumed',
  (srv.match(/return openCheckout\(req, res|=> openCheckout\(req, res/g) || []).length === 6
  && /data-effect="\$_goTo && open\(\$_goTo, '_top'\)"/.test(read('server/render/checkout-actions-view.ts')),
  'one way of checking a branch out leaves the user on the page they came from');
// The user, 2026-12-26: "can we restore claude sessions elegantly without confusing what claude session ran in what terminal?"
check('an ended terminal resumes the Claude session its own hook wrote down, under its old name, and takes its artifacts, questions and decisions along; a session is one terminal\'s; one without a session to resume comes back too, and the page says why',
  /if \(talked && input\.session_id && input\.transcript_path\) rememberSession\(where, input\.session_id, input\.transcript_path\);/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/turn-state.ts'))
  && /if \(other !== terminalId && readFileSync\(join\(folder, other\), 'utf8'\)\.startsWith/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/turn-state.ts'))
  && /if \(!session \|\| session\.id === claude!\.id\) await moveTerminal\(addr, id, key\);\s*await reopenAs\(addr, key, name, claude\);\s*if \(!claude\?\.transcript\) \{\s*this\.resumeFailures\.set\(addr, `Could not resume the Claude session of /.test(read('server/data/github-service.ts'))
  && /coalesce\(this\.loading, `resume \$\{addr\} \$\{terminalId\}`/.test(read('server/data/github-service.ts'))
  && /claude\?\.transcript \? \[';', 'send-keys', '-t', session\.pane, '-l', `claude --resume \$\{claude\.id\}`/.test(read('server/data/tmux.ts'))
  && /const failure = githubService\.takeResumeFailure\(addr\);\s*if \(failure\) signals\(patch, \{ _streamError: failure \}\);/.test(read('server/server.ts')),
  'a session guessed by time or name, two terminals on one session, or a resumed agent that has lost its own decisions');
// The tray never scans, so a PR row drew a checkout's buttons but not its path.
// And a checkout made from one row of a PR left its other rows (a notification's,
// a stack's) saying it was checked out nowhere.
{
  const rowSrc = read('server/render/row-render.ts');
  const svc = read('server/data/github-service.ts');
  check("a PR row draws its clones' path and chips at once, and every row of the PR learns a checkout",
    /const clone = cloneDecorations\(ctx, pr\.clones \?\? \[\]\)/.test(rowSrc) && /\$\{clone\.badges\}/.test(rowSrc)
    && !/item\.clones = /.test(svc) && (svc.match(/this\.setClones\(/g) ?? []).length === 4
    && /this\.setClones\(/.test(svc.match(/\n  private async runCreateWorktree\([\s\S]*?\n  \}\n/)?.[0] ?? ''),
    'a PR row waits for a scan to show where it is checked out, or a checkout reaches only the row it was made from');
}
// The terminals dialog's checkout row: a fixed height the user drags from its
// top edge (it sits at the screen's bottom), each cell scrolling on its own,
// and a height that outlives a redraw of the dialog.
check("the terminals dialog's checkout row has a fixed, draggable height and scrolls per cell",
  /data-signals__ifmissing="\{_termRowH: 100\}" data-style:height="\$_termRowH \+ 'px'"/.test(termView)
  && /data-testid="term-row-grip"[^`]*data-on:pointerdown/.test(termView) && /\.term-row td \{[^}]*overflow-y:auto/.test(termView) && /\.term-row td::-webkit-scrollbar-thumb/.test(termView)
  // The scrollbar sat on the column divider and took its drag: the divider lives on a transparent border there.
  && /\.term-row tr\[data-cw\] > td:not\(:last-child\) \{ border-right:7px solid transparent;/.test(termView) && /el\.style\.cursor = c\.parentElement === el/.test(read('server/render/row-render.ts')),
  'a long status or many artifacts push the terminals up, or the row cannot be resized');
// A stacked PR in the tray says where it sits: no stack group is drawn around it there.
{
  const rowSrc = read('server/render/row-render.ts');
  const trayHtml = read('server/render/tray-html.ts');
  check('a stacked PR in a notification or a TODO says "(2/5 in stack #N)"',
    (rowSrc.match(/\$\{stackLabel\((ctx\.)?stack\)\}/g) ?? []).length === 3
    && /stacks: githubService\.stackPlaces\(/.test(srv) && /\$\{stackLabel\(view\.stacks\[row\.html_url\]\)\}/.test(trayHtml) && !/ctxFor\([^)]*'tray'\)/.test(trayHtml.replace(/function trayCtx[\s\S]*?\n\}/, '')),
    'a tray row is drawn without its stack place, or a PR title renderer lost the label');
}
// A checkout from the question dialog kills the terminals it shows, and the
// server then ends their shared stream. The browser reopens an ended stream by
// itself; a terminal still in it was asked for again and failed: "No terminal $7".
check('the dashboard answers under its own names only, before any route',
  /if \(!ownHost\(req\)\) \{\s*res\.writeHead\(403/.test(read('server/server.ts')),
  'any website that points a name of its own at 127.0.0.1 opens a shell on this machine');
check('a terminal that exits leaves the shared stream at once',
  /\} else \{\s*\/\/ `exit`: it ended\. `fail`[^}]*hub\.leave\(session\)/.test(termEl) && /if \(!ended\) hub\.leave\(session\)/.test(termEl),
  'an exited terminal stays in the stream, and its reconnect fails with "No terminal"');
// The terminals dialog shows its checkout's row — the Checkouts tab's own
// drawing, without the Artifacts column: each terminal's artifacts sit under
// its card — and keeps both current over a stream of its own,
// which must end with the dialog: a stream left open per dialog ever shown is a
// leak, and an A/B page never goes quiet.
check('the terminals dialog draws its checkout as the Checkouts tab does minus the Artifacts column, each terminal\'s artifacts under its card, streams both, ends that stream with the dialog, and has none under TWIN_SERVERS',
  /<tbody>\$\{checkoutRow\(checkout, ctx, color\)\}<\/tbody>/.test(termView) && /\+ artifacts\n\s*\+ `<\/div>`/.test(termView)
  && /terminalArtifacts: githubService\.terminalArtifacts\(addr\)/.test(srv) && /if \(sentArts\.get\(id\) !== block\) patch\.patchElements\(block\);/.test(srv)
  && /const terminal = live\.find\(\(each\) => each\.key === row\.artifact\.terminalId\);/.test(svc)
  && /checkoutWithArtifacts\(item, rowCtx\(item, query, vscode, columnLayouts\)/.test(read('server/render/dashboard-html.ts')) && /checkoutWithArtifacts\(todo\.row, ctx/.test(read('server/render/tray-html.ts'))
  && !/checkoutRow\(/.test([read('server/render/dashboard-html.ts'), read('server/render/tray-html.ts')].join('\n'))
  && /\(live \? `<div hidden id="term-row-live" data-init="@get\('\$\{href\('\/api\/terminals\/row', \{ clonePath: addr \}, query\)\}', \{requestCancellation: 'cleanup', retryMaxCount: Infinity, openWhenHidden: true\}/.test(termView)
  && /\.\.\.checkoutFor\(req, dialog\.addr\), live: !TWIN_SERVERS/.test(srv) && !/patchElements\(terminalDialog\(/.test(srv),
  'a dialog whose row drifts from the Checkouts tab, a stream that outlives its dialog, or a dialog drawn without its row');
// A terminals tab keeps its row stream open in the background (its title turns red there). Chrome gives one host six
// connections, so on 2026-12-10 a few background tabs on localhost left none for the keys typed in another: each repo's
// terminals page lives at its own host name instead, one per checkout. A link on one terminals page to another checkout's
// is relative, so it is moved too (2026-12-11: they all piled up on one checkout's host).
check('a terminals tab open in the background never takes the connections another tab types through',
  /openWhenHidden: true/.test(read('server/render/terminal-view.ts'))
  && /if \(!\(pathname === '\/terminals' \|\| checkout\) \|\| !\(LOCAL_HOST\.test\(host\) \|\| TERMINALS_HOST\.test\(host\)\)\) return null;/.test(read('server/server.ts'))
  && /return name && `\$\{name\}\$\{port\}` !== host \? /.test(read('server/server.ts'))
  && /return label \? `\$\{label\}\.localhost` : null;/.test(read('server/data/github-service.ts')),
  'typing that hangs for good in one terminals tab because others sit open in the background');
// 2026-12-11: a report had no way back to its checkout's terminals, and the "require action" list did not show what
// the red checkouts' agents had put up to look at.
// 2026-12-14: a report opened from the framed terminals opened inside the report (terminals in terminals); every link there now takes the tab.
// 2026-12-14: the list's artifacts went (decisions-rows, pick B): a row is its question, then where and how long ago.
// 2026-12-15: the Terminals section went; the report's top is the checkout's row alone (row=1), and × goes back to its terminals.
check('a report\'s top is its checkout\'s row, from its terminals page in a frame that opens no shell; × opens that terminals page; a Pending Decisions row is its question, then where and how long ago, and nothing else',
  /document\.querySelector\('main'\)\.prepend\(row\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /row\.src = `\$\{terminals\}\?row=1`;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /close\.href = terminals;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /rowOnly: param\(req, 'row'\) === '1'/.test(read('server/server.ts'))
  && /export const TERMINALS_LINK = '__terminals';/.test(read('server/render/artifact-view.ts'))
  && /if \(id === TERMINALS_LINK && !path\.length\) \{\s*res\.writeHead\(302, \{ Location: href\('\/terminals', \{ clonePath: addr, start: 0, \.\.\.\(param\(req, 'row'\) === '1' && \{ row: 1 \}\) \}, ''\) \}\)/.test(read('server/server.ts'))
  && /start: param\(req, 'start'\) !== '0', rowOnly/.test(read('server/server.ts'))
  && /\+ `<base target="_top"\/>`/.test(read('server/render/terminals-page-html.ts'))
  && /<div class="term-attn-where">\$\{escapeHtml\(row\._checkoutDisplayPath \?\? row\._checkoutPath \?\? ''\)\} · \$\{escapeHtml\(row\._checkoutBranch \?\? ''\)\} · \$\{ago\(now - since\)\}<\/div>/.test(read('server/render/terminal-view.ts'))
  && !/artifactsCell|inlineActions/.test(read('server/render/terminal-view.ts')),
  'a report without its checkout\'s row or a way back to its terminals, one that opens a shell by being looked at, a link in it that opens a report (or the dashboard) inside the report, or a Pending Decisions dialog that repeats every artifact of a checkout under each of its questions');
// 2026-12-25, the user: "I want a checkbox skipping the static segments (checked by default)"; 2026-12-26: "instead of outright skipping the skipped parts, can we increase player's speed 5x for these segments?".
check('a screencast plays the moments where every side stands still 5 times as fast, while its box is ticked, as it is at first; they stand hatched on the time line; where they cannot be found, there is no box',
  /<input type="checkbox" checked><span>Still moments \$\{HURRY\}× faster<\/span>/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /HURRY = 5;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')) && /T \+ paceAt\(T\) \* \(now - last\)/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')) && /drift = pace < paced \? 0\.04 : 0\.25 \* Math\.max\(1, pace\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /if \(sides\.every\(\(p\) => p\.bytes\) && window\.VideoDecoder\) findStills\(\); else hurry\.hidden = true;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /\.cast-hurry\[hidden\] \{ display: none; \}/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')),
  'a screencast that stands still for most of its length, or a box that does nothing');
// 2026-12-26, the user: "decision report should remember screencast player settigns between the runs. Add x0.1 and x5 playback speeds".
check('a screencast opens at the speed and with the box last set, in any checkout\'s report, and plays from 0.1× to 5×, within what a browser can play',
  /SPEEDS = \[0\.1, 0\.5, 1, 2, 5\];/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')) && /speed >= SLOWEST/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /hurries\.onchange = \(\) => \{ hatched\(\); keep\(\); \};/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')) && /setRate\(SPEEDS\[i\]\); keep\(\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /fetch\('\/api\/player', \{ method: 'POST'/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')) && /playerFor\(req\)\.set\(/.test(read('server/server.ts')),
  'the speed is set again in every report or checkout (each has its own host name, so its own localStorage), or a picture that jumps back and forth at 0.1×');
// 2026-12-26, the user: "implement other decisions panel with buttons allowing to switch between the decisions running in the same
// checkout (and a toggle show all decisions show decisions in this checkout", "It should update with SSE when other decisions arrive".
check('a decision page lists the other decisions that wait, told over its own state stream, and one that arrives moves nothing on the page',
  /others: this\.otherAsks\(addr, id\),/.test(read('server/data/github-service.ts')) && /othersFrom\(st\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  // 2026-12-26, the user picked "Tabs across the top": "I don't want it to be above the chat. Maybe a scrollable nav?"
  && /#others \{ [^}]*height: 50px;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')) && /#others \.list \{ [^}]*overflow-x: auto;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  // 2026-12-26, the user: "No line breaks, the texts shorten with ... depending on available screen space, when enough screen space, all are shown".
  && /#others \.list button \{ flex: 0 1 auto; min-width: 120px;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /list\.scrollLeft \+= e\.deltaY;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')) && /others\.style\.transform = scrollX \?/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /if \(!other\.here\) \{ location\.href = other\.path; return; \}/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /decisionsShownFor\(req\)\.set\(/.test(read('server/server.ts')),
  'a list as old as the page, a chat box that jumps while the user types, or another checkout\'s decision drawn under this checkout\'s row');
// 2026-12-25, the user: "make the player respect space arrows <> and []", "with hints and tolltips about key pressed and what they did".
check('a screencast starts from its picture, a large ▶ until the first play, or a blue Play button; Space, arrows, [ ] and < > work it on the page and in the large view, are listed under it, and each says what it did',
  /row\.classList\.toggle\('fresh', !playing && T === 0\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /p\.video\.onclick = \(\) => play\.click\(\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /\['\[', '\[', \(\) => back\.click\(\), says\.step\], \['\]', '\]', \(\) => on\.click\(\), says\.step\]/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /act\(\); told\(`<kbd>\$\{cap\}<\/kbd> \$\{said\(\)\}`\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /if \(played\(player, e\) \|\| /.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')) && /played\(first, e\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /el\('div', 'cast-keys', /.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')),
  'a player whose only way in is a small grey button, or keys nobody knows of');
// The user, 2026-12-26: "I want decision page to stop navigating. One updatable SSE page, no navigations".
{
  const page = read('skills/github-ai-dashboard-superpowers/assets/report.html');
  check('a decision page stays open: the next decision and a new version are drawn in place, and what the one before listened to ends',
    /history\.replaceState\(null, '', path\);\s*document\.getElementById\('report'\)\.textContent = next;/.test(page) && !/location\.href = path|location\.replace\(/.test(page)
      && /signal\.addEventListener\('abort', \(\) => stream\.close\(\)\);/.test(page) && !/document\.addEventListener\((?:(?!\}, \{ signal \}\);)[\s\S])*?\n {2,6}\}\);/.test(page)
      && /headers: \{ 'Ghd-Opens': '1' \}/.test(page) && /req\.headers\['ghd-opens'\]/.test(read('server/server.ts')),
    'every pick loads another page, Back walks through all of them, or a click is heard by a decision that is gone');
  // The user, 2026-12-26: "decision pages often end up in this state until I reload" (the checkout's row alone, an empty page under it).
  check('the next decision is seen after the page waited for it: show() takes back what waitNext hid',
    /for \(const x of reportParts\(\)\) x\.hidden = true;/.test(page) && /for \(const id of \['head', 'choice', 'sections'\]\) \{[^\n]*x\.hidden = false; \}/.test(page),
    'the next decision is drawn into hidden parts, an empty page until the user reloads it');
}

// The user, 2026-12-26: "Add an elegant API that was missing in the dashboard". Every agent filmed with a script of its own, and mine lost the bottom of the window.
{
  const cli = read('skills/github-ai-dashboard-superpowers/scripts/report'), film = read('skills/github-ai-dashboard-superpowers/scripts/film.ts');
  check('report film films every side itself: the whole window, a still page too, and it is installed with the skill',
    /const filmed = command === 'film' \? await filmSides\(a, r\) : undefined;\n  hold\(slug\);/.test(cli) && /await import\('\.\/film\.ts'\)/.test(cli)
      && /'scripts\/film\.ts'/.test(read('server/data/skill-install.ts'))
      && /'Emulation\.setDeviceMetricsOverride', \{ width, height,/.test(film) && /--window-size=\$\{Math\.max\(width, 600\)\},\$\{height \+ 200\}/.test(film)
      && /'Page\.captureScreenshot', \{ format: 'jpeg'/.test(film) && /Promise\.race\(\[shot, sleep\(SHOT_MS\)\]\)/.test(film) && /process\.on\('exit', stop\);/.test(film) && /rmSync\(profile, /.test(film),
    'a video without the bottom of the window or without the last change, a report held for the minute of filming, or a report tool that is broken on every machine');
}

// 2026-12-26, the user: "I don't see the difference, screencast tool should require a mandatory diff annotation (same as for other tools), that appears when the last frame is played".
check('a screencast is refused until its last pictures are marked on every side, and the page shows the marks once the last picture is reached',
  /const bare = s\.sides\.map\(\(_, i\) => i\)\.filter\(\(i\) => !\(s\.annotations/.test(read('skills/github-ai-dashboard-superpowers/scripts/report'))
    && read('skills/github-ai-dashboard-superpowers/scripts/report').split('cast.annotations = [];').length === 3
    && read('skills/github-ai-dashboard-superpowers/assets/report.html').includes("for (const each of [box, bar]) each.classList.toggle('ended', !playing && T >= total)")
    && read('skills/github-ai-dashboard-superpowers/assets/report.html').includes('.cast svg.overlay { transition: opacity .35s; } .cast:not(.ended) svg.overlay { visibility: hidden; opacity: 0; }')
    && read('skills/github-ai-dashboard-superpowers/assets/report.html').includes('dialog.viewer:has(.cast-bar.ended) .viewmark { display: block; }'),
  'two recordings side by side whose difference the reader has to find alone');
// 2026-12-26: the steps stand as cards above a screencast's time line, the playing one blue, as in the large view.
check('the steps of a screencast are cards above its time line: the one that plays is blue, a click plays from it, and no side repeats its name',
  /box\.append\(.*, row, .*, cards, bar\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /card\.onclick = \(\) => player\.jump\(k\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /player\.lit\.push\(\(k\) => \[\.\.\.cards\.children\]/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && !/p\.cap\.innerHTML = `Step /.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')),
  'the same step name under every side, and a time line that only says "step 2"');
// 2026-12-26: scrolled sideways over wide pictures, the player's controls and the steps slid off the screen.
check("a report's steps and player controls are as wide as the pictures over them, never wider than the window, and stay on screen when it is scrolled sideways",
  /\.section \{ --fits: min\(100vw - 60px, var\(--cards, 100vw\)\); \}/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /\.repro > :not\(\.cols\), \.cast > \.viewsteps, \.cast > \.cast-bar \{ position: sticky; left: 24px;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /card\.style\.setProperty\('--cards', /.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')),
  'a Play button and steps that are out of sight as soon as the right-hand option is looked at');
// 2026-12-25: focusing one of a waiting decision's terminals gives them the whole window, without loading them again, and no terminal takes the keyboard by itself.
check('a terminal takes no focus by itself; focusing one in a decision report that waits gives that frame the whole window, the same terminals',
  !/term\.focus\(/.test(read('public/terminal.ts'))
  && /this\.addEventListener\('focusin', \(\) => \{\s*if \(this\.matches\(':active'\)\) addEventListener\('mouseup', focusInFrame, \{ once: true, capture: true \}\);\s*else focusInFrame\(\);/.test(read('public/terminal.ts'))
  && /window\.parent\.postMessage\(\{ ghd: 'typing' \}, '\*'\);/.test(read('public/terminal.ts'))
  && /if \(e\.source === terminals\.contentWindow && e\.data\?\.ghd === 'typing'\) \{ nextStream\?\.close\(\); terminals\.classList\.add\('whole'\); \}/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')),
  'an Esc meant for the page that interrupts the agent, a terminal typed into through a narrow frame, or one that loads again (and drops what was typed) to show it whole');
// 2026-12-14: with another decision already waiting, pick-next answered before its CORS headers: the page's EventSource
// was refused and retried forever ("Waiting for this checkout's next question…" spinning).
check('pick-next writes its headers before it can answer',
  /res\.writeHead\(200, REPORT_STREAM\);\s*const stop = githubService\.waitNextAsk\(/.test(read('server/server.ts')),
  'a decision page that spins forever after a pick while another decision of its checkout waits');
// Typing is addressed by a hold's id and by nothing else — never by a session
// name or a path, which another page could guess.
check('keys reach a terminal only through the id its stream was given',
  /export const typeInto = \(sid: string, data: Buffer, /.test(tmuxSrc) && /readonly sid = randomUUID\(\)/.test(tmuxSrc)
  && /tmux\.typeInto\(param\(req, 'sid'\)/.test(srv),
  'input addressed by anything guessable lets any page type into a shell');
// xterm.js builds its DOM inside the element; a morph that walks into it tears
// the terminal down on every rename or new neighbour.
check('a patch of the terminals dialog leaves a live terminal alone',
  /<tmux-term id="tmux-term-\$\{domId\(session\)\}" data-ignore-morph/.test(termView)
  && /customElements\.define\('tmux-term'/.test(termEl),
  'without data-ignore-morph the next patch empties every terminal on the page');
// An artifact's `meta` is written by an agent, possibly on an ssh host, and can
// carry its own `id=` line. The id goes into an element id on a page that can
// open terminals.
check('an artifact id that is not an id is never listed, and the view encodes it',
  /\.filter\(\(artifact\) => isId\(artifact\.id\)\)/.test(read('server/data/artifacts.ts'))
  && /\/\$\{encodeURIComponent\(id\)\}\//.test(read('server/render/artifact-view.ts')),
  'a meta file with id=x" data-init="@post(...)" puts a Datastar attribute on the dashboard page');

// A child that exits before reading its input closes the pipe under the write.
// The 'error' lands on the stdin STREAM; unheard, it exits the process.
check('runCmd survives a child that dies before reading its stdin',
  /child\.stdin\?\.on\('error', \(\) => \{\}\);\s*child\.stdin\?\.write\(stdin\);/.test(read('server/lib/helpers.ts')),
  'one ssh host that refuses at once (or a claude that crashes on start) takes the whole server down with EPIPE');

// tmux decides from the locale whether its reader takes UTF-8. Without one — a
// service, a container, a command over ssh — it prints "_" for every TAB, and
// TAB is what separates the fields sessions() asks for.
check('every tmux call forces UTF-8 output (-u)',
  /const TMUX_FLAGS = \['-u'\];/.test(tmuxSrc) && /\[tmuxAt\.get\(host\) \?\? 'tmux', \.\.\.TMUX_FLAGS\]/.test(tmuxSrc) && /\[\.\.\.tmuxCommand\(host\), '-C', 'attach-session'/.test(tmuxSrc) && !/'tmux',\s*'-C'|runCmd\('tmux'|\['tmux', \.\.\.args\]/.test(tmuxSrc),
  'without -u and without a UTF-8 locale the terminals dialog lists no terminal at all');
// A command over ssh gets the bare PATH; the user's shell has more on it.
check('tmux on an ssh host is found in a login shell and called by its full path, and the install hint is a command to run from here',
  /-lc \$\{shq\(`\$\{RESOLVE\} \|\| true`\)\}/.test(tmuxSrc) && /tmuxAt\.set\(host, where\)/.test(tmuxSrc)
  && tmuxSrc.indexOf("['apt-get'") < tmuxSrc.indexOf("['brew'")
  && /`ssh -t \$\{host\} \$\{command\}`/.test(termView),
  'a machine whose tmux came from brew is told to install tmux, or a Linux machine is told to use brew');
// Hidden is not gone: a hidden <tmux-term> keeps its tmux client attached.
check('closing the terminals dialog removes its terminals, not just hides them',
  /const CLOSE = `\$_termOpen = false; document\.getElementById\('term-list'\)\.replaceChildren\(\)`/.test(termView)
  && /data-on:click="\$\{attr\(CLOSE\)\}"/.test(termView) && (termView.match(/\$_termOpen = false/g) || []).length === 1 && /disconnectedCallback\(\)/.test(termEl),
  'a dialog that only hides leaves one tmux client per terminal attached for good');
// The judge reads the terminals, but they must never be WHY it runs: a busy
// terminal changes every second and each run is minutes of opus.
const deepKeyBody = deep.slice(deep.indexOf('export function deepKey'), deep.indexOf('/** What the opus prompt is put together from'));
check('the in-depth judge reads the terminals, and they are not part of its cache key',
  /await terminalLogs\(clone\.path\)/.test(deep) && /terminals: terminals \|\| '\(none\)',/.test(deep) && /\n\$\{terminals\}\n/.test(deep) && !/terminal/i.test(deepKeyBody.replace(/\/\*[\s\S]*?\*\//g, '')),
  'terminal text in the key re-runs opus on every pass for every checkout someone is working in');
// CLAUDE.md: public/ holds two files, each for something no attribute can do.
const publicFiles = readdirSync('public').filter((name) => name !== 'vendor').sort();
check('public/ holds exactly error-banner.ts and terminal.ts',
  publicFiles.join(',') === 'error-banner.ts,terminal.ts',
  `browser code is the exception here, and each file needs its own proof: ${publicFiles.join(', ')}`);

// --- artifacts -----------------------------------------------------------------
const artifactsSrc = read('server/data/artifacts.ts');
const artView = read('server/render/artifact-view.ts');
const skillInstall = read('server/data/skill-install.ts');
const artifactScript = read('skills/github-ai-dashboard-superpowers/scripts/artifact');
// An artifact is served from the dashboard's own port, at its checkout's host name as its terminals are (the user, 2026-12-24):
// in a frame of another origin Chrome blocked every copy, and a frame of the same one may. An artifact's scripts can therefore
// press any button here: the user chose that knowing it.
const artServer = srv.slice(srv.indexOf('async function sendArtifact('), srv.indexOf('The one catch for every synchronous throw'));
check('an artifact and its checkout\'s terminals are one origin, only read, and the port artifacts had only sends old links on',
  /else if \(artifactCheckout\(pathname\) && req\.method === 'GET'\) \{/.test(srv) && /const addrOfId = \(id: string\): string => githubService\.cloneAddr\(githubService\.addrOf\(id\)\);/.test(srv)
  && /terminalsHostOf\(checkout \? addrOfId\(checkout\) : githubService\.cloneAddr\(param\(req, 'clonePath'\)\)\)/.test(srv)
  && /'X-Content-Type-Options': 'nosniff'/.test(artServer) && !/artifactsOrigin/.test(srv + artView)
  // The two streams of a report, and nothing else, may be read from another origin: they have a host name of their own, or four reports in the background stop the typing.
  && (srv.match(/Access-Control-Allow-Origin/g) || []).length === 1 && (srv.match(/writeHead\(200, REPORT_STREAM\)/g) || []).length === 2
  && /\$\{askId\.toLowerCase\(\)\}\.localhost:\$\{location\.port\}/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && /res\.writeHead\(302, \{ Location: `http:[^\n]*:\$\{PORT\}\$\{req\.url\}` \}\)\.end\(\);\n\}\)\.listen\(OLD_ARTIFACTS_PORT\);/.test(srv),
  'copying in the terminals a report shows, blocked by Chrome; or links printed in terminals before 2026-12-24 that lead nowhere');
check('no page of another origin can press the dashboard\'s buttons',
  /const pathname = reqUrl\(req\)\.pathname;[\s\S]{0,900}?\n\s*if \(req\.method === 'POST'\) requireOwnPage\(req\);/.test(srv)
  // A report's pick is let in by the report's key, compared in constant time.
  && /if \(!row \|\| !ask \|\| ask\.key\.length < 16 \|\| ask\.key\.length !== key\.length \|\| !timingSafeEqual\(/.test(svc)
  && /if \(origin && \(origin === 'null' \|\| new URL\(origin\)\.host !== req\.headers\.host\)\) throw/.test(srv)
  && /function requireLocal\(req: http\.IncomingMessage\): void \{\s*requireThisMachine\(req, 'Terminals'\);\s*requireOwnPage\(req\);/.test(srv),
  'any site open in the browser can POST a checkout, or open a terminal');
// The server listens on every interface for the TV. Origin alone let any device on the wifi press every button:
// a page loaded from the Mac's own LAN address is "its own page" to requireOwnPage.
check('a device on the network is served the TV page and nothing else, and the TV page asks for nothing',
  /const pathname = reqUrl\(req\)\.pathname;\n[^\n]*\n[^\n]*\n\s*if \(!fromThisMachine\(req\) && !\(req\.method === 'GET' && NETWORK_PATHS\.has\(pathname\)\)\) \{\n\s*res\.writeHead\(403/.test(srv)
    && /const NETWORK_PATHS = new Set\(\['\/tv', '\/api\/tv-live', '\/public\/error-banner\.ts', '\/public\/vendor\/datastar-1\.0\.3\.js'\]\);/.test(srv)
    && /if \(ctx\.view === 'tv'\) return \{ 'data-idx': ctx\.i \};/.test(read('server/render/row-render.ts'))
    && /tray: \{ \.\.\.trayView\(req\), rowView: 'tv' \}/.test(srv) && /body\.tv \* \{ pointer-events: none; \}/.test(read('server/render/tv-html.ts')),
  'any device on the wifi pressing the dashboard\'s buttons, or a TV page that asks the server for verdicts');
check('a file of an artifact is never a path that climbs out of it',
  /parts\.some\(\(part\) => !part \|\| part === '\.' \|\| part === '\.\.'\)/.test(read('server/data/artifacts.ts'))
  && /\['file', 'dir', 'files'\]\.includes\(parts\[0\]!\)/.test(read('server/data/artifacts.ts'))
  && /async function bytesOf[^\n]*\n\s*assertId\(id\);/.test(read('server/data/artifacts.ts')),
  'an artifact\'s link would read any file of the machine');
// The store is files in the checkout, on whichever machine that is.
check('artifacts are read in the clone through runIn()',
  /return runIn\(addr, 'sh', \['-c', script, 'sh', \.\.\.args\]/.test(artifactsSrc) && !/readFileSync|ssh\(/.test(artifactsSrc),
  'a local file read shows nothing for a checkout on an ssh host');
check('the dashboard reads artifacts where the skill writes them',
  /s="\$d\/artifacts"/.test(artifactsSrc) && /store="\$checkout_dir\/artifacts"/.test(artifactScript)
  && /git status --short > "\$dir\/status"/.test(artifactScript) && /git rev-parse HEAD/.test(artifactScript)
  && /mv "\$dir\/meta\.part" "\$dir\/meta"/.test(artifactScript)
  // The link to the file's folder is what lets a page load what sits next to it; `open` names the file through it.
  && /ln -s "\$\(cd "\$\(dirname "\$src"\)" && pwd -P\)" "\$dir\/dir"/.test(artifactScript) && /open="dir\/\$\(basename "\$src"\)"/.test(artifactScript)
  && /printf 'open=%s\\n' "\$open"/.test(artifactScript) && /open: text\('open'\)/.test(artifactsSrc),
  'a store the two sides spell differently is an empty dialog; an artifact without its commit and diff describes no state of the code');
// The dialog opens on fresh work. A version is the same file name attached
// again — derived by the reader, so removing one renumbers nothing by hand —
// and "fresh" is measured from the newest artifact, never from the clock.
check('artifacts are a column of links in the Checkouts table, read with one command per machine, with older work behind one button',
  /'artifacts-col': \{ label: `Artifacts /.test(dashboard) && /checkoutWithArtifacts\(item, rowCtx\(item, query, vscode, columnLayouts\), color\(item\.repo\), artifacts, true\)/.test(dashboard)
  && /artifacts: githubService\.artifactRows\(hosts\)/.test(srv)
  && /export async function overview\(host: string \| null, paths: string\[\]\)/.test(artifactsSrc)
  && /<a class="art-link" data-testid="artifact-open" href="\$\{artifactUrl\(checkout, artifact\.id, viewPath\(artifact\)\)\}" title=/.test(artView)
  // Grouped by the terminal they came from, each group under its name, "(terminated)" and "clear all" once it ended; each artifact can be hidden.
  && /groups\.set\(row\.artifact\.terminalId,/.test(artView) && /\$\{terminated \? ` <span class="art-ended">\(terminated\)<\/span>\$\{resume\}\$\{clear\}` : ''\}/.test(artView)
  // An ended terminal's "clear all" hides exactly that terminal's artifacts in that checkout,
  // all in ONE command and one change of the list: a command per artifact was a round trip each, and the list read again
  // between two of them ended the loop half way with "No artifact … Reload the page" (2026-12-18).
  && /each\.addr === addr && each\.artifact\.terminalId === terminalId/.test(svc)
  && /await clearArtifactFiles\(addr, terminalId, \[\.\.\.ids\]\);/.test(svc) && !/for \(const id of ids\) await this\.hideArtifact/.test(svc)
  && /export async function clearAll\(addr: string, terminalId: string, ids: string\[\]\)/.test(artifactsSrc) && /for id; do d="\$s\/\$id"; \[ -d "\$d" \] \|\| continue/.test(artifactsSrc)
  && /@post\('\$\{href\('\/api\/artifact-hide'/.test(artView)
  // One "older …" button per list, artifacts and questions alike.
  && /<summary data-testid="\$\{listed\}-older-toggle">older \$\{listed\} \(\$\{older\.length\}\)<\/summary>/.test(artView)
  // Answered questions are artifacts, kept out of this column and shown in their own.
  && /artifactGroups\(rows\.filter\(\(row\) => !isQuestion\(row\)\), query, 'artifacts'\)/.test(artView)
  && /'questions-col': questionsCell,/.test(rowRender)
  && !/artifacts-action|navTab\('artifacts'|_artOlder/.test(dashboard + rowRender + artView),
  'the column lost its links or its "older artifacts" button, or the removed tab or row button is back');
// The checkout dialog fetches from origin as it opens, and a branch clicked before that ended started a second fetch in
// the same clone: git refused it ("cannot lock ref") and the checkout failed, most times in a big repository (2026-12-18).
check('one `git fetch origin` per clone at a time: the checkout waits for the one its dialog started',
  /private fetchOrigin\(addr: string\): Promise<void> \{\s+const running = this\.fetching\.get\(addr\);\s+if \(running\) return running;/.test(svc)
    // The user, 2026-12-24: a failed fetch "should be retrying"; the last failure still reaches them.
    && /if \(left === 1\) throw err;/.test(svc) && /const fetch = attempt\(FETCH_TRIES\)/.test(svc)
    && (svc.match(/await this\.fetchOrigin\(addr\)/g) || []).length === 3
    && !/runIn\(addr, 'git', \['fetch', 'origin'\]\)/.test(svc) && (svc.match(/'fetch', 'origin', '--prune', '--quiet'/g) || []).length === 1,
  'a checkout that fails with "cannot lock ref" whenever a branch is clicked while the dialog still fetches');
// An artifact opens as a page of its own, in place of the dashboard (Back
// returns): no frame, which took the keyboard away from the dashboard, and no
// script added to the artifact. Opening it is the one moment of work reported:
// a page load counts, not the images and styles in it.
{
  const pages = ['server/render/dashboard-html.ts', 'server/render/tray-html.ts', 'server/render/terminals-page-html.ts'];
  check('an artifact opens as its own page, nothing is added to it, and only its opening counts as time on the work; an answer opens in a dialog Esc closes',
    !/artifact-frame|artifact-activity|art-modal|iframe|ACTIVITY_SCRIPT|framedHtml|postMessage/.test(artView + srv)
      && !/artifactFrameHost|_artOpen/.test(pages.map(read).join('') + read('server/render/tv-html.ts'))
      // An answer: drawn by the dashboard (no frame), its cross a dialog's, so Esc closes it; every page with questions holds the dialog.
      && /evt\.target\.closest\('a'\) \|\| @get\('\$\{href\('\/api\/question'/.test(artView)
      && /closeCross\('question-close', CLOSE_ANSWER\)/.test(artView) && /\$\{markdown\(post\.text, fileUrl\(checkout\)\)\}/.test(artView)
      && pages.every((page) => /\+ answerDialogHost\(\)/.test(read(page)) && /_qOpen: false/.test(read(page)))
      && /if \(!thread\.row\.artifact\.unanswered\) githubService\.noteActive\(addr, 'artifact', thread\.row\.artifact\.id\);\n\s*patch\.patchElements\(answerDialog\(thread, requestQuery\(req\), !TWIN_SERVERS\)\);/.test(srv)
      && /if \(req\.headers\['sec-fetch-dest'\] === 'document' \|\| req\.headers\['ghd-opens'\]\) githubService\.noteActive\(addr, 'artifact', id\);/.test(srv)
      && /res\.end\(bytes\);/.test(srv)
      && /if \(param\(req, 'start'\) === '1'\) githubService\.noteActive\(addr, 'terminals'\);/.test(srv),
    'Esc dies after a click in an artifact (a frame is back), an answer opens with no dialog or one Esc cannot close, or time spent reading is reported again (2026-12-10: the user wants the opening only)');
}
// The user, 2026-12-26: agents should color their arrows, "the skill should mention that gray is an option too".
check('the skill says what the colors of arrows mean, grey too, and report.md names each arrow\'s color for the AI check',
  /red where the problem shows, green where it is right, grey where neither side is wrong/.test(read('skills/github-ai-dashboard-superpowers/SKILL.md'))
    && /\$\{end\.color \?\? m\.color \?\? colors\[i\]\} arrow/.test(read('skills/github-ai-dashboard-superpowers/scripts/report')),
  '101 of 183 decisions had only grey arrows');
check('an open checkout dialog follows its checkouts: the service sends each new scan, the route only draws it, the dialog\'s close ends the stream, none in an A/B container',
  /async followPicker\(/.test(svc) && /private noteCheckouts\(\): void \{\n\s*this\.fillClones\(\);\n\s*this\.wakePickers\(\);/.test(svc)
  && /githubService\.followPicker\(param\(req, 'key'\), hostsOf\(req\), closed\.signal,\n\s*\(item, scan\) => patchPicker\(/.test(srv) && /live: !TWIN_SERVERS,/.test(srv)
  && /data-effect="\$_dialogOpen \|\| el\.remove\(\)"/.test(picker) && /'\/api\/repo-picker-live', \{ key \}, query\)\}', \{requestCancellation: 'cleanup'/.test(picker)
  && (svc.match(/return this\.press\(item, \(\) => this\.run/g) ?? []).length === 3 && /\|\| this\.pressed\.includes\(item\)\) \{ await/.test(svc)
  && /data-bind="clonePath" data-preserve-attr="value"/.test(picker) && /const n = rowSlot\(clone\.path\);/.test(picker),
  '"Pull latest" on a checkout an agent has moved to another branch, a closed dialog that keeps a connection, or a redraw that eats what is typed');
check('a thread that waits for its agent holds a stream of its own, on every page its dialog opens on, until the answer is in',
  /data-testid="question-waiting"\$\{live \? ` data-init="\$\{attr\(live\)\}"` : ''\}/.test(artView) && /@get\('\$\{href\('\/api\/question-live'/.test(artView)
  && (srv.match(/answerDialog\(thread, requestQuery\(req\), !TWIN_SERVERS\)/g) || []).length === 2 && /patch\.patchElements\(threadPatch\(githubService\.withWriting\(thread!, writing\), requestQuery\(req\)\)\)/.test(srv),
  '"waiting for the agent…" forever after the answer: only the main dashboard was told of it, and no page after a restart (2026-12-24)');
check('a question no agent answered yet opens its thread, which waits, and gets the answer and the box to reply in by itself',
  /q-open q-asked" role="button" data-testid="question-open" data-on:click=/.test(artView) && /const waiting = soon \|\| asked \|\| posts\.some/.test(artView)
  && /if \(!artifact\.unanswered && artifact\.questionId === param\(req, 'id'\)\) patch\.patchElements\(answerDialog\(thread!, requestQuery\(req\), true\)\);/.test(srv),
  'the user, 2026-12-26: "Make pending questions clickable (opening thread with no response from AI yet"');
// The user, 2026-12-24: "I want dashboard to react ASAP, updating the answer in the Q/A chat as the new lines arrive".
check('an open chat shows an answer line by line as its agent writes it: the message hook appends it, a tail on the checkout\'s machine brings it',
  /register\('MessageDisplay', 'message'/.test(read('server/data/skill-install.ts')) && /showWriting\(where, text, at,/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/message.ts'))
  && /'writing', `\$\{where\.terminalId\}\.jsonl`/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/questions.ts')) && /exec tail -n 1 -F/.test(read('server/data/artifacts.ts'))
  && /stop = githubService\.followThread\(/.test(srv) && /open = false; stop\(\); wake\(\);/.test(srv),
  'the chat waits for the whole message again, or a closed chat leaves its tail running');
// "To let the user know about your progress, repeat byte for byte" was repeated for untouched tasks too, 4 runs of 4 (the user's pick, 2026-12-24).
check('a click on a task opens its status line and the user\'s whole message, each to copy, in the answer dialog',
  /data-on:click="\$\{attr\(`el\.lastElementChild\.hidePopover\(\); @get\('\$\{open\}'\)`\)\}"/.test(read('server/render/artifact-view.ts'))
    && /copiable\('Your message', 'task-words', artifact\.taskWords\)/.test(read('server/render/artifact-view.ts'))
    && /const said = words\.trim\(\);/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/questions.ts')),
  'a task that opens nothing, or a message cut short where the user copies it (the user, 2026-12-25)');

check('the open tasks go to the agent with every message of the user\'s, picks and replies too, in words that ask for the finished ones only',
  /`Finished one of these\? Let the user know, repeat its line byte for byte:/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/questions.ts'))
  && /const questions = fromDashboard \? \[\] : await registerPrompt\(where, text\);/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/prompt-questions.ts'))
  && /taskFormat\(openTasks\(where\)\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/prompt-questions.ts'))
  // Replies name tasks too, found after the agent was let go: it answers the user at once (the user, 2026-12-24).
  && /if \(where && process\.argv\[2\]\) await registerTasks\(/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/prompt-questions.ts')) && /detached: true/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/prompt-questions.ts')),
  'a task stays open because nobody reminded its agent, or is marked done by an agent that never touched it');
check('the questions and the tasks are one list by time (the user, 2026-12-24)',
  /\[\.\.\.waiting, \.\.\.rows\.filter\(\(row\) => row\.artifact\.question\)\]\.sort\(\(a, b\) => b\.artifact\.created\.localeCompare\(a\.artifact\.created\)\)/.test(svc) && /return rows\.filter\(\(row\) => row\.fresh\)\.map/.test(artView),
  'the tasks stand in a list of their own above the questions');
// An agent says "attached" and the user looks at a page that is already open.
// The watches say WHEN (this machine's, and the script on each host), the
// service notes WHICH checkout reads differently, and the page's held-open
// stream (no polling) is handed that one cell — by an id only the dashboard's table gives it.
check('an attached artifact reaches an open page: the watches report it, and the page\'s held-open stream patches that checkout\'s cell',
  /else if \(line === 'artifacts'\) onArtifacts\(\);/.test(hostWatch) && /echo artifacts; arts_were=\$arts;/.test(hostWatchScript)
  && /else if \(isArtifactChange\(file\.split\(sep\)\)\) artifacts\(\);/.test(homeWatch)
  && /if \(was\.get\(addr\) !== is\.get\(addr\)\) this\.artifactsAt\.set\(addr, Date\.now\(\)\);/.test(svc)
  && /for \(const addr of attached\) patch\.patchElements\(fitCell\(\{ layouts: columnLayoutFor\(req\)\.all\(\) \}, 'Checkout', 'artifacts-col', artifactsCell\(artifacts\.filter\(\(row\) => row\.addr === addr\), requestQuery\(req\), addr\)\)\);/.test(srv)
  && /data-init="@get\('\$\{href\('\/api\/live', \{ build \}, query\)\}&since=' \+ \$_statusAt, \{retryMaxCount: Infinity\}\)"/.test(rowRender) && /since = now;\n        await new Promise/.test(srv)
  && /\$\{attrs\(\(addr === undefined \? \{\} : \{ id: `artifacts-\$\{rowSlot\(addr\)\}` \}\)\)\}/.test(artView)
  && /checkoutWithArtifacts\(todo\.row, ctx, view\.repoColors\[repo\] \|\| '#8b949e', view\.artifacts\);\n/.test(read('server/render/tray-html.ts')),
  'a new artifact shows only after a reload, or the tray draws two cells with one id');
// Reading the log (`coop new`, `coop read`) never trips 'coop log written' (the user, 2026-12-15).
// By any path: `$S/coop log` through a variable counts too (roman-cc, 2026-12-16: an agent was told six times to log what it had logged).
check('a coop command, by any path, is never an unlogged action',
  /if \(\/\\\/coop log\\b\/\.test\(/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/context.ts')) &&
  /else if \(!\/\\\/coop\\b\/\.test\(ran\)\) calls\.push\(call\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/context.ts')),
  'an agent that read the log is told to log that it read it');
// A check whose BAD examples carry their own refusals has no Refusal: line: its findings are the message, never an
// empty one (the user, 2026-12-16; an empty Refusal blocked every agent with a blank "Blocked by hook" that morning).
{
  const { refusal } = await import('../skills/github-ai-dashboard-superpowers/scripts/hooks/rules.ts');
  check('a rule without its own Refusal: line tells the agent its findings',
    refusal({ says: 'x', refusal: '' }, { found: 'a.png: attach it' }) === 'a.png: attach it'
      && refusal({ says: 'x', refusal: 'Fix {found}.' }, { found: 'a' }) === 'Fix a.',
    'the agent is blocked with an empty message and nothing to act on');
}
// The page is drawn open on the tab this browser had open last (its `tab` cookie), not switched after the script loads
// (the user, 2026-12-15: a reload showed Pull Requests, then jumped to Checkouts).
check('a reload opens on the last tab: the server reads the tab cookie, the page writes it',
  /tab: \/\(\?:\^\|;\\s\*\)tab=/.test(read('server/server.ts'))
    && /document\.cookie = 'tab=' \+ \$_tab/.test(read('server/render/dashboard-html.ts'))
    && !/localStorage\.(get|set)Item\('tab'/.test(read('server/render/dashboard-html.ts')),
  'every reload shows Pull Requests first, then jumps to the tab the user was on');
// The other agents' log lines wake no idle agent (the user, 2026-12-15): only what the user said is typed.
// A typed line joined the user's half-written draft and went out with it (2026-12-15), and an Enter on a permission question is a yes.
{
  const { readBox, holds } = await import('../server/data/claude-box.ts');
  const ruler = '\x1b[38;5;245m' + '─'.repeat(60);
  const boxed = (first, ...rest) => readBox(['⏺ Done', ruler, first, ...rest, ruler, '\x1b[39m  manual mode on', ''].join('\n'));
  const stashed = readBox([ruler, '\x1b[39m❯\u00a0', ruler, '  \x1b[38;5;240m◐ medium · draft stashed'].join('\n'));
  const tm = read('server/data/tmux.ts');
  check('the dashboard types to an agent only into its input box, a draft put aside first, and sends only what it reads back there',
    boxed('\x1b[39m❯\u00a0\x1b[38;5;240mTry "fix typecheck errors"\x1b[39m')?.text === ''
      && boxed('\x1b[39m❯\u00a0my half draft', '  second line')?.text === 'my half draft\n  second line'
      && boxed('\x1b[38;5;240m❯\u00a0\x1b[39mhalf draft')?.text === 'half draft'
      && stashed?.text === '' && stashed.stashed
      // Alone at the right edge, after the mode (2026-12-24: no answer was sent while the user had a draft).
      && readBox([ruler, '❯\u00a0', ruler, '  ⏵⏵ auto mode on (shift+tab to cycle)          draft stashed'].join('\n'))?.stashed
      // Before another hint, in the line above the box.
      && readBox(['      draft stashed · ✔ Update installed · /restart to apply', ruler, '❯\u00a0more', ruler].join('\n'))?.stashed
      // A Ctrl+S on either of these two brought the user's draft back into the box, and 20 s later put it away again (2026-12-24).
      && readBox([ruler, '❯\u00a0', ruler, '  esc to interrupt     ✔ Update installed · /restart to apply draft stashed'].join('\n'))?.stashed
      && readBox([ruler, '\x1b[38;2;95;95;95m❯\u00a0Press up to edit queued messages', ruler].join('\n'))?.text === ''
      && readBox([ruler, '\x1b[38;2;95;95;95m❯\u00a0\x1b[39mmy draft', ruler].join('\n'))?.text === 'my draft'
      // The file VS Code has open, shown in the box: no draft (2026-12-23: it kept every answer from being typed).
      && boxed('\x1b[39m❯\u00a0\x1b[38;2;25;76;180m[⧉ In SKILL.md] \x1b[38;2;95;95;95mTry "fix typecheck errors"\x1b[39m')?.text === ''
      && boxed('\x1b[39m❯\u00a0\x1b[38;2;25;76;180m[⧉ In SKILL.md] \x1b[39mmy draft')?.text === 'my draft'
      && readBox(['  tmux focus-events off · draft stashed', ruler, '❯\u00a0', ruler].join('\n'))?.stashed && !readBox(['⏺ I saw draft stashed there', ruler, '❯\u00a0', ruler].join('\n'))?.stashed
      && readBox(` Do you want to proceed?\n ❯ 1. Yes\n   2. No`) === null && boxed(' ❯ 1. Yes') === null && readBox('bash-5.2$ ') === null
      && holds({ text: 'B:\n  Blue' }, 'B: Blue') && !holds({ text: 'ftB: Blue' }, 'B: Blue') && !holds({ text: '' }, 'B: Blue')
      && /if \(!now\.box\) return false;/.test(tm) && /if \(now\.box\.text && now\.box\.stashed\) return false;/.test(tm)
      && /const typed = await until\(\(box\) => holds\(box, text\)\);\n  if \(!typed\) return giveUp\(\);\n  await press\('Enter', typed\);/.test(tm)
      && (read('server/data/outbox.ts').match(/typeToAgent\(/g) ?? []).length === 1 && !/typeToAgent\(/.test(svc),
    'an answer goes out with the user\'s half-written draft, or says yes to a permission question');
  const outbox = read('server/data/outbox.ts');
  check('an answer reaches its agent typed as the user\'s message and in no other way, stays in the outbox until the prompt hook saw it sent, typed one at a time per terminal, again after a restart, and said on the pages meanwhile',
    /this\.typing\.get\(terminal\) \?\? Promise\.resolve\(\)\)\.then\(\(\) => this\.type\(entry\)\)/.test(outbox) && /if \(!entry\.typed\) void this\.send\(entry\);/.test(outbox)
      && /\(entry\.typed \? this\.check\(entry\) : this\.send\(entry\)\)/.test(outbox) && !/takeUpdates/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/stop-hook.ts') + read('skills/github-ai-dashboard-superpowers/scripts/hooks/answer-first.ts'))
      && /if \(!sent\(`My answer on "\$\{meta\.title\}": \$\{answer\}`\)\) return \[\];/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/questions.ts'))
      && /this\.outbox\.resume\(\);/.test(svc) && /writeFileSync\(join\(folder, 'answer\.told'\), ''\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/questions.ts'))
      && /!input\.agent_id && takeUpdates\(where, input\.prompt, input\.transcript_path\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/notices.ts')) && (read('server/server.ts').match(/patch\.patchElements\(unsent\);/g) ?? []).length === 2,
    'an answer in a hook\'s words, which the permission check asks the user again, or one lost to a restart or to another answer typed at once, and nobody told');
  // The user, 2026-12-25: "Also make it retry when host is disconnected".
  check('words typed in a decision\'s chat while its machine is away are kept over a restart, said once it was read again, and shown as waiting until then',
    /if \(parseCloneAddr\(addr\)\.host === null \|\| !notReached\(err\)\) throw err;\n\s*this\.late\.add\(late\);/.test(svc) && /for \(const host of covered\) if \(host !== null\) void coalesce\(this\.loading, `late \$\{host\}`, \(\) => this\.sayLate\(host\)\)/.test(svc)
      && /writeJson\(SAVED, kept\)/.test(read('server/data/late-words.ts')) && /late\.words\.length \? reportChatLate\(late\) :/.test(read('server/server.ts')) && /return \[\.\.\.this\.late\.lines\(\), \.\.\.this\.outbox\.unsent\(\)\];/.test(svc),
    'a message to an agent whose machine just fell asleep is lost under an error');
  check('a draft put aside shows above its terminal, is cleared only after a question, and goes back only into an empty box; two acts never mix in one input box',
    /showModal\(\)/.test(read('server/render/terminal-view.ts')) && /data-attr:disabled="!\$\{draft\}\.room"/.test(read('server/render/terminal-view.ts'))
      && /if \(now\.box\.text\) throw new Error\('There is text in the input box/.test(tm) && (tm.match(/\bdrawn\(host, /g) ?? []).length === 2
      && /if \(!box \|\| inBox\.has\(at\)\) return;/.test(tm),
    'Ctrl+S with text in the box takes the place of the draft: the user loses it');
  check('a tmux client on an ssh host ends with its ssh, and an answer is typed with a client that reads attached',
    /\{ cat <&3; sleep 2; pkill -g 0 tmux; \} 2>\/dev\/null \| \{ "\$@" && kill \$\$ \|\| kill -USR1 \$\$; \} & wait'/.test(tm)
      && (tm.match(/'-C', 'attach-session'/g) ?? []).length === 1 && (tm.match(/controlClient\(host, /g) ?? []).length === 2,
    'a client left behind stops the machine\'s terminals from drawing, and answers stay in the box, unsent (2026-12-24)');
}
check('fresh is per terminal: the newest version of that terminal\'s latest work, measured from its newest artifact, unseen since the user typed THERE; a superseded version opens its own kept copy',
  // per terminal AND per list: answers and files each measured from their own newest, so a report never folds an answer away
  /const newest = all\.find\(\(each\) => each\.terminalId === artifact\.terminalId && !each\.question === !artifact\.question\)!;/.test(artifactsSrc)
  && /artifact\.version === artifact\.versions && Date\.parse\(newest\.created\) - Date\.parse\(artifact\.created\) <= FRESH_MS/.test(artifactsSrc)
  && /const key = \(artifact: Artifact\): string => `\$\{artifact\.terminalId\}\\n\$\{artifact\.file\}`;/.test(artifactsSrc)
  && !/Date\.now\(\)/.test(artifactsSrc)
  && /if \(artifact\.version < artifact\.versions \|\| !\/\^dir\\\/\[\^\/\]\+\$\/\.test\(artifact\.open\)\) artifact\.open = `file\/\$\{artifact\.file\}`;/.test(artifactsSrc)
  && /all\.filter\(\(artifact\) => !artifact\.hidden && isFresh\(artifact, all\)\)\.slice\(0, JUDGE_ARTIFACTS\)/.test(artifactsSrc)
  // The skill's side: seen is the last keystroke in the attaching session only, and the session's unique key is recorded.
  && /\$1 == s && \$2 \+ 0 > max/.test(read('skills/github-ai-dashboard-superpowers/scripts/artifact'))
  && /printf 'terminal_id=%s\\n' "\$terminal_id"/.test(read('skills/github-ai-dashboard-superpowers/scripts/artifact')),
  'typing to one agent hides another terminal\'s fresh reports, a month-old checkout shows nothing, or every version of a report opens the same live file');
check('the artifacts skill is installed by the skills CLI, with telemetry off, and never from an A/B container',
  /DISABLE_TELEMETRY=1 DO_NOT_TRACK=1 npx --yes skills add /.test(skillInstall)
  && /const INSTALL_SKILL = process\.env\.TWIN_SERVERS !== 'true';/.test(svc) && /if \(INSTALL_SKILL\) for \(const host of hosts\) void this\.skills\.ensure\(host\);/.test(svc)
  && (svc.match(/this\.installSkill\(/g) || []).length === 5
  && /private skillsEdited\(\): void \{\s*if \(INSTALL_SKILL\) for /.test(svc),
  'an install from a container writes into the fake host and, through the proxy, nowhere real');
// A question's dialog and a decision report's "Chat about it" are one view (2026-12-15): drawn by the dashboard, keyed as Claude Code's prompt.
check('a question\'s dialog and a report\'s "Chat about it" draw the same conversation view',
  (read('server/render/artifact-view.ts').match(/export function threadView\(/g) || []).length === 1
  && /\+ threadView\(artifact\.question, posts, checkout, thread\.row\.terminated \|\| artifact\.unanswered \? null : \{/.test(read('server/render/artifact-view.ts'))
  && /threadView\(null, posts, Buffer\.from\(checkout, 'base64url'\)\.toString\(\), open \?/.test(read('server/render/report-chat-view.ts'))
  && /thread\.src = `\/report-chat\?\$\{new URLSearchParams\(who\)\}`;/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
  && !/const say = /.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')),
  'two conversation views that drift apart: other keys, other hints, other Markdown');
// The user, 2026-12-26: paste and drop images in both chats, "should work over SSH"; then "+ Attach", for any file.
check('a file attached, pasted or dropped into either chat is kept on the machine of its agent, and drawn from there',
  /class="q-modal" data-testid="q-modal"\$\{takesFiles\('_qFiles'\)\}/.test(read('server/render/artifact-view.ts')) && /data-testid="report-chat"\$\{takesFiles\('_chatFiles'\)\}/.test(read('server/render/report-chat-view.ts'))
  && /export async function keepFile[\s\S]{0,900}return runIn\(addr, 'sh'/.test(read('server/data/artifacts.ts'))
  && (read('server/data/github-service.ts').match(/await this\.withFiles\(/g) || []).length === 2,
  'an agent on an ssh host is told of a file on this computer, which it cannot read');
// The user, 2026-12-26: "I don't think we need versions of the decision reports."
check('a chat names no version of its report', !/qa-version|post\.version/.test(read('server/render/artifact-view.ts')) && !/version/.test(/export interface QuestionThread \{[\s\S]*?\n\}/.exec(read('shared/types.ts'))[0]),
  'a label on every message that sends the user looking for an older version of the decision');
check('the words around the chat box say each thing once: Enter on Send, a new line under the box, files in the empty box',
  /<span>Shift\+⏎ new line<\/span>/.test(read('server/render/artifact-view.ts')) && /\\nDrag&Drop or paste a file or image/.test(read('server/render/artifact-view.ts')) && !/⏎ send ·/.test(read('server/render/artifact-view.ts')),
  'a line of keys everybody knows under every chat box');
check('a message of a chat shows when it was written, an answer its own time', /clock\(post\.written \?\? post\.at\)/.test(read('server/render/artifact-view.ts')) && /at, written: Date\.parse\(each\.created\) \}/.test(read('server/data/github-service.ts')),
  'an answer that shows the time of its question');
check('a decision is listed once, with no version on it', /artifact\.version === last\.get\(decision\(row\)\)/.test(read('server/data/github-service.ts')) && /artifact\.versions === 1 \|\| artifact\.ask\) return ''/.test(read('server/render/artifact-view.ts')),
  'one decision on several lines of the Artifacts list, each of them opening the same page');
check('the address of an old version of a decision leads to its newest one', /const newer = path\.join\('\/'\) === 'dir\/report\.html'[\s\S]{0,120}githubService\.newerVersion\(addr, id\);/.test(read('server/server.ts')),
  'a link or Back shows a decision as it was asked before, with options that are gone');
// The user, 2026-12-26: "They should show in a full-size dialog when clicked. With esc and click-away listener".
check('a picture of a chat opens over the whole window, and Esc closes it alone',
  /window\.parent\.document\)/.test(read('server/render/artifact-view.ts')) && /dialog\.onkeydown = \(e\) => e\.stopPropagation\(\)/.test(read('server/render/artifact-view.ts')),
  'a picture shown in a frame 360 pixels wide, or an Esc that also closes the thread or leaves the report');
// "change branch" on a report opened in the row's strip, 73 pixels high (the user picked the whole window, 2026-12-25).
check('a dialog of a report\'s top row gets the whole window',
  /window\.frameElement\.style\[name\] = open \? value : ''; \}\)\)\(\$_coOpen \|\| \$_dialogOpen \|\| \$_promptOpen \|\| \$_qOpen \|\| \$_leaveAsk\)/.test(read('server/render/terminals-page-html.ts'))
  && /signals\(patch, \{ _coOpen: false, _termOpen: true, _leaveAsk: true \}\);/.test(srv),
  'a dialog cut to the height of the row, its buttons out of reach');
// A read of the artifacts that landed while a pick was saved left the answer on a row nobody lists: 6 of 8 pages got stuck with slow saves (2026-12-25).
check('a pick is marked on the row listed once it is saved',
  /const busy = await answerArtifact\([\s\S]{0,900}Object\.assign\(this\.askedReport\(checkout, id, key\)\.artifact, \{ answer: text,/.test(read('server/data/github-service.ts')),
  'a page that says "Its terminal ended" after a pick, while its agent works on it');
// The user, 2026-12-25: "Make esc close the decision report back to terminals". A key pressed in a frame is not heard by the page around it.
check('Esc closes a report to its terminals, from its row and its chat too',
  /if \(e\.key === 'Escape' && !e\.isComposing && !document\.querySelector\('dialog\[open\]'\)\) leave\(\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    && /e\.data\?\.ghd === 'esc' &&/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    && /ESC_LEAVES_REPORT\n/.test(read('server/render/report-chat-view.ts')) && /rowOnly \? ESC_LEAVES_REPORT : ''/.test(read('server/render/terminals-page-html.ts')),
  'Esc does nothing after a click in the chat or the row');
// The user, 2026-12-25: "allow sending multiple messages while waiting for agent response"; each goes to the agent at once, and one answer covers them all.
check('a decision\'s chat takes more messages until its agent answered, and one answer covers them',
  /await githubService\.say\(fromPath\(param\(req, 'checkout'\)\), param\(req, 'id'\), param\(req, 'key'\), words, files\);/.test(read('server/server.ts'))
    && /open: this\.askState\(artifact, terminated\) === 'pending' \|\| this\.awaitsReply\(addr, artifact, terminated\)/.test(read('server/data/github-service.ts'))
    && /\.covered/.test(read('skills/github-ai-dashboard-superpowers/scripts/report')) && /\.covered/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/questions.ts')),
  'the box goes away after one message, or the agent is asked again for words its answer covered');
// A console section is the output's text, drawn by the report page: a picture of it made in headless Chrome (which opens no window
// narrower than 500px) lost the end of every long line, and none of its words could be selected (2026-12-17).
{
  const tool = read('skills/github-ai-dashboard-superpowers/scripts/report'), page = read('skills/github-ai-dashboard-superpowers/assets/report.html');
  // report.html is the whole report: sent alone (Slack, a web server) it shows its videos and nothing of the dashboard.
  // Its videos were files next to it, and a copy on another web server drew an empty chat and "the dashboard is offline" (2026-12-18).
  check('a report is one file: its videos are in it, the pick key is not, and a copy away from the dashboard draws no pick, no chat and no row',
    /if \(s\.type === 'screencast'\) return \{ \.\.\.s, sides: s\.sides\.map\(\(x\) => \(x\?\.video \? \{ \.\.\.x, video: inline\(slug, x\.video\) \} : x\)\) \};/.test(tool)
      && /r\.ask = \{ asked: true \};/.test(tool) && !/r\.ask = \{ key/.test(tool) && !/R\.ask\??\.key/.test(page)
      && /fetch\('key'\)\.then\(/.test(page) && /const ask = \(askKey\) => \{/.test(page)
      && /if \(st\.state === 'stopped'\) \{\s*stream\.close\(\);\s*\/\/[^\n]*\n\s*closed = true; picked = null; bar\.remove\(\); document\.body\.classList\.remove\('asking'\);\s*leaveAlone\(\); if \(previousState === 'pending'\) awaitNext\(\); return;/.test(page)
      && /stream\.onerror = \(\) => !reached \? \(stream\.close\(\), leaveAlone\(\)\) : trouble\(/.test(page)
      && /row\.classList\.add\('unanswered'\);/.test(page) && /close\.hidden = true;/.test(page)
      // Saved from the browser: Ctrl+S downloads the built file, and a copy of the drawn page ("Save page as") starts from the empty page.
      && /for \(const x of \[\.\.\.document\.body\.children\]\) if \(x\.tagName !== 'MAIN' && x\.tagName !== 'SCRIPT' && !\(rowStays && x\.classList\.contains\('closereport'\)\)\) x\.remove\(\);/.test(page)
      && /download: `\$\{R\.slug \|\| 'report'\}\.html`/.test(page),
    'a report that shows an empty screencast, a dead Pick button or "the dashboard is offline" to whoever it was sent to');
  check('a report\'s console section is drawn as text by the page, never as a picture',
    !/consoleShot|console-screenshot/.test(tool) && !existsSync('skills/github-ai-dashboard-superpowers/assets/console-screenshot.html')
      && /const shots = files\.map\(\(file, i\) => \(\{ output: readFileSync\(/.test(tool)
      && /term = img \? null : terminal\(SIDES\[i\]\.name, s\.command, shot\.output\)/.test(page)
      && /\.shotstage \.frame \.term \{ position: absolute; left: 0; width: 390px;/.test(page),
    'a command\'s output shown with the end of every long line cut off, as a picture nobody can copy from');
}
// A report's chat cut each answer at the listing's 600 bytes, mid-sentence (2026-12-17): the head is only for the Questions column's line.
check('a report\'s "Chat about it" shows each answer whole',
  (svc.match(/answerHead/g) || []).length === 2 && /Buffer\.byteLength\(head\) < 500 \? head : /.test(svc) && /the listing carries only its first bytes \(answerHead\)/.test(svc)
  && /text: \(await artifactFile\(addr, each\.id, each\.open\)\)\.toString\('utf8'\), at, written: /.test(svc)
  && /\.\.\.await githubService\.reportChat\(fromPath\(checkout\), id, key\)/.test(read('server/server.ts')),
  'an answer to my question that stops mid-sentence in the report\'s chat');
// A fresh dashboard does nothing before the user pressed Start (2026-12-25): each thing it installs is a tick there and in Settings, and unticked it is taken out.
{
  const inst = read('server/data/skill-install.ts'), setup = read('server/data/agent-setup.ts'), srvSrc = read('server/server.ts');
  const { setupScript } = await import('../server/data/skill-install.ts');
  const { setupPage, agentSetupSetting } = await import('../server/render/agent-setup-view.ts');
  const none = setupScript({ skills: false, vscode: false }), skills = setupScript({ skills: true, vscode: false }), vscode = setupScript({ skills: false, vscode: true });
  const page = setupPage({ query: '', title: 't' }), settings = agentSetupSetting({ choice: { skills: true, vscode: false, hosts: true }, machines: [] }, '');
  check('nothing starts before Start is pressed, and each tick installs or takes out its own part and nothing else',
    /\} else if \(awaitingStart\) console\.log\([^\n]*\);\nelse await workAsMain\(\);\n$/.test(srvSrc) && /if \(awaitingStart && !SETUP_LOCAL\.has\(pathname\)/.test(srvSrc)
    && /paused: !!PAUSED \|\| awaitingStart,/.test(srvSrc)
    && (srvSrc.match(/void workAsMain\(\)/g) || []).length === 1
    // a dashboard from before the page had done its work here: that user is not stopped by it
    && /existsSync\(`\$\{dir\}github-lists\.json`\) && existsSync\(`\$\{homedir\(\)\}\/\.claude\/skills\/\$\{SKILL_NAME\}\/VERSION`\)/.test(setup)
    // the user's files lose exactly the lines the install added
    && /grep -vxF "\$1" "\$2"/.test(none) && !/\bsed\b/.test(none) && !/npx --yes skills add/.test(none)
    && /npx --yes skills add/.test(skills) && !/tmux-picker\.sh\.ghd-tmp/.test(skills)
    && /tmux-picker\.sh\.ghd-tmp/.test(vscode) && !/npx --yes skills add/.test(vscode)
    && ['skills', 'vscode', 'hosts'].every((part) => page.includes(`data-testid="setup-${part}" checked data-bind="_${part}"`) && settings.includes(`part=${part}&on=1`))
    && (srvSrc.match(/for \(const failure of githubService\.agentSetupFailedSince\(since\)\) signals\(patch, \{ _streamError: failure \}\);/g) || []).length === 2
    && /if \(!wanted\) return Promise\.resolve\(\);/.test(inst),
    'a fresh dashboard that calls Claude or edits ~/.claude unasked, a tick that takes out another one\'s files, or a failure nobody sees');
  check('enable.sh asks before it runs or changes anything, and anything but yes changes nothing',
    (() => { const sh = read('enable.sh'); const asked = sh.indexOf('read -r -p "Continue? [y/N] "'); return asked > 0 && ['gh --version', 'claude -p', 'npm install -g', 'pm2 delete', 'pm2 start'].every((command) => sh.indexOf(`${command}`, sh.indexOf('esac')) > asked) && /\*\) echo "Nothing was changed\."; exit 1 ;;/.test(sh); })(),
    'an installer that sets up a service and spends the Claude plan before the user said yes');
}
// The user's rules for artifacts are a prompt like the others, but nobody here
// sends it: it is a slot in the skill, filled at install, and a save installs again.
check('the artifacts prompt is the user\'s part of the installed skill, edited from the column\'s gear',
  (read('skills/github-ai-dashboard-superpowers/SKILL.md').match(/<!-- ARTIFACTS-PROMPT -->/g) || []).length === 1
  && /replace\(ARTIFACTS_SLOT, \(\) => prompts\.text\('artifacts'\)\.trim\(\)\)/.test(skillInstall)
  && /function installSkills\(\): string\[\] \{\s*const files = skillFiles\(\);/.test(skillInstall)
  && /if \(id === 'artifacts'\) return artifactsSection\(SLOT\);/.test(read('server/data/prompt-docs.ts'))
  && /if \(id === 'artifacts' \|\| id === 'askHook' \|\| isCheckPrompt\(id\)\) \{\s*this\.skillsEdited\(\);/.test(svc)
  && /'artifacts-col': \{ label: `Artifacts \$\{promptGear\(\{ id: 'artifacts' \}, query\)\}`, sorts: false \}/.test(dashboard),
  'a saved prompt that never reaches the installed skill changes nothing an agent reads');
check('the in-depth judge reads the artifacts, and they are not part of its cache key',
  /await artifactsForJudge\(clone\.path\)/.test(deep) && /artifacts: artifacts \|\| '\(none\)',/.test(deep) && /\n\$\{artifacts\}\n/.test(deep) && !/artifact/i.test(deepKeyBody.replace(/\/\*[\s\S]*?\*\//g, '')),
  'the judge deciding without what the agents reported');

// --- one stretch of work per checkout: terminals, artifacts, cooperation log ---
// (checks by [tmux-flow]; they read files by their own names so a renderer's
// extension changing does not silently pass them)
const flowTmux = read('server/data/tmux.ts');
const flowSvc = read('server/data/github-service.ts');
const flowSrv = read('server/server.ts');
const flowView = read('server/render/terminal-view.ts');
const flowInstall = read('server/data/skill-install.ts');
const flowCoop = read('skills/github-ai-dashboard-superpowers/scripts/coop');
check('a tagged terminal belongs to the checkout it is tagged with and to no other',
  /const belongs = \(pane: Pane, path: string\): boolean => pane\.checkout === path;/.test(flowTmux)
  && /'@ghs_checkout', path/.test(flowTmux),
  'a terminal that cd-ed into another checkout shows up in that one\'s dialog');
// The user, 2026-12-24: one question with a tick per part, instead of two dialogs in a row.
check('a checkout to another branch asks once about the terminals with their log and the artifacts, and ends only what was ticked',
  /if \(leaving && Object\.values\(leave\)\.includes\('ask'\)\) \{\s*const \[sessions, log, artifacts, status\] = await Promise\.all\(\[terminalsOf\(addr\), heldCooperation\(addr\), countArtifacts\(addr\),[\s\S]*?'--untracked-files=no'\]\)\]\);[^;]*;\s*if \(sessions\.length \|\| log \|\| artifacts \|\| changes\) return \{ sessions, artifacts, changes, log \};/.test(flowSvc)
  // Both ways in go through that one switch: a PR's checkout dialog, and a checkout row's "change branch".
  && /const open = await this\.switchBranch\(clonePath, branch, leave\);\s*if \(open\) return \{ diverged: false, confirm: open \};/.test(flowSvc)
  && /const open = await this\.switchBranch\(addr, branch, leave\);/.test(flowSvc)
  // Nothing is ended before git has actually switched: a failed fetch must leave the clone with everything it had.
  && !/'git', \[[^\]]*'checkout', /.test(flowSvc + read('server/data/repo-scan.ts'))
  && /await runIn\(addr, 'git', \['-c', 'checkout\.defaultRemote=origin', 'switch', \.\.\.\(leaving && leave\.changes === 'end' \? \['--discard-changes'\] : \[\]\), branch\]\);[^;]*?if \(leaving && leave\.terminals !== 'keep'\) await this\.endWork\(addr\);\s*if \(leaving && leave\.artifacts !== 'keep'\) await clearArtifacts\(addr\);/.test(flowSvc)
  && (flowSrv.match(/if \(answersLeave\(leave\)\) requireLocal\(req\);/g) || []).length === 2
  && /\(\$\$\{part\.signal\} \? 'end' : 'keep'\)/.test(flowView)
  // A reset cannot be undone: its tick is the user's to set.
  && /testid: 'leave-changes', verb: 'reset', ticked: false/.test(flowView)
  && /\(\$\{any\}\) \? \$\{ended\} \+ ', checkout branch'/.test(flowView),
  'terminals, artifacts or the log ended without a yes, or with their tick off, or a yes accepted from another machine');
check('deleting a checkout is asked for, this machine only, and rm -rf only ever gets the top of a working tree the walks found',
  /if \(item\.section !== 'checkout'\) throw/.test(flowSvc)
  && /if \(top !== here\) throw/.test(flowSvc) && /await runIn\(addr, 'rm', \['-rf', here\], \{ timeout: WORKTREE_MS \}\);/.test(flowSvc)
  // A linked worktree goes through git, and a main one's question names the worktrees that break with it.
  && /if \(isLinked\) await runIn\(main!\.addr, 'git', \['worktree', 'remove', '--force', here\]/.test(flowSvc)
  && /data-testid="co-delete-dependents"/.test(read('server/render/checkout-actions-view.ts'))
  // One inside its folder is deleted with it, and the question says so, with what is unsaved in it.
  && /data-testid="co-delete-inside"/.test(read('server/render/checkout-actions-view.ts'))
  && /requireLocal\(req\);\s*await githubService\.deleteCheckout\(requireRow\(req\)\);/.test(flowSrv)
  && /Are you sure you want to permanently delete/.test(read('server/render/checkout-actions-view.ts')),
  'a crafted key or a subdirectory reaches rm -rf, a delete is accepted from another machine, or the button deletes without asking');
check('the cooperation log ends only when a checkout SEEN with a terminal has none left',
  /else if \(this\.withTerminals\.delete\(addr\)\) \{[^}]*await forgetCooperation\(addr\);/.test(flowSvc)
  && /log="\$dir\/cooperation\.md"/.test(flowCoop) && /"\$d\/cooperation\.md"/.test(read('server/data/cooperation.ts')),
  'agents working without tmux lose their log on every pass, or the skill writes a file the dashboard does not delete');
check('only the row button starts a terminal, and a machine without tmux gets the command instead of an error',
  /const list = await githubService\.terminals\(addr, param\(req, 'start'\) === '1'\);/.test(flowSrv)
  && (flowSrv.match(/githubService\.terminals\(addr, false\)/g) || []).length === 2
  && /if \(install\) return \{ sessions: \[\], install: \{ command: install, dashboard: this\.machine \} \};/.test(flowSvc) && /if \(!await installed\(host\)\) return \[\];/.test(flowTmux),
  'typing exit in the last terminal starts a new one for ever, or a host without tmux breaks checkout and the dialog');

// --- settings in a gist -------------------------------------------------------
// The gist holds SETTINGS. The list of what goes up is spelled out in one
// place, and nothing that can be recomputed or that describes one machine may
// be on it: a cache in a gist is megabytes of other people's PR text, uploaded
// every time a row is judged.
const { SYNCED_FILES } = await import('../server/data/settings-sync.ts');
const settingsSync = read('server/data/settings-sync.ts');
const notSettings = SYNCED_FILES.filter((name) => /cache|unimportant|auto-unarchived|events\.json|test-runs|ssh-hosts|repo-colors|settings-sync|verdicts|github-lists|todo-progress|tray-window|dev\.json|vscode/.test(name));
check('only settings are synced to the gist: no cache, no AI verdicts, nothing machine-specific',
  SYNCED_FILES.length >= 4 && notSettings.length === 0 && !/readdirSync/.test(settingsSync),
  `not a setting, but on the upload list: ${notSettings.join(', ')}`);
// The main host is the ONLY machine with settings: it pushes, nothing is
// merged, no file time decides anything. A machine that becomes the main takes
// every setting from the gist as it is, and the gist names the main host.
check('settings have one writer, the main host: pushed up, never merged; a new main takes the gist whole',
  !/merge\(|mtimeMs|statSync/.test(settingsSync)
    // A main that meets another never settles it: the two wait for the user's pick, which the gist carries.
    && /if \(doc\.pick\?\.includes\(this\.me\)\) return \{ pickWith: other\(doc\.pick\) \};/.test(settingsSync)
    && /if \(!state\.wasMain\) return \{ displayOf: doc\.main \};/.test(settingsSync)
    && /if \(doc\.files\[name\]\) writeText\(path, JSON\.stringify\(doc\.files\[name\]\.content\)\);\n\s*else rmSync\(path, \{ force: true \}\);/.test(settingsSync)
    && /await this\.save\(state, \{ \.\.\.doc, version: 1, main: this\.me \}\);/.test(settingsSync)
    && ['hidden-checkouts.json', 'todo-order.json'].every((name) => SYNCED_FILES.includes(name)) && !SYNCED_FILES.includes('main-host.json'),
  'two machines each keeping settings and trading them by file time: a clock a few minutes off loses an edit');
check('the settings gist is secret, and an A/B container never syncs',
  /public: false/.test(settingsSync) && /const settingsSync = new SettingsSync\(DATA_DIR, githubService\.machine\);/.test(srv)
    && /if \(mainLink\) mainLink\.start\(\);\nelse if \(TWIN_SERVERS\) startWork\(\);\nelse if \(PAUSED\) \{/.test(srv),
  'a container syncing would write test fixtures into the real account\'s settings through the gh proxy');

// The Decisions rules, held by the harness: the installer registers both hooks on every machine, with the node it found.
{
  const inst = read('server/data/skill-install.ts');
  const hooks = 'skills/github-ai-dashboard-superpowers/scripts/hooks/';
  const stop = read(`${hooks}stop-hook.ts`);
  const ask = read(`${hooks}ask-hook.ts`);
  const context = read(`${hooks}context.ts`);
  check('every machine gets the ask-hook and the stop-hook, each held to its rules file, which is the text of its prompt in use',
    /const hooks = \[\.\.\.folder\('scripts\/hooks', '\.ts'\), \.\.\.folder\('rules\/start', '\.md'\), \.\.\.folder\('rules\/stop', '\.md'\), \.\.\.folder\('rules\/report', '\.md'\)\];/.test(inst) && /'rules\/ask\.md', /.test(inst)
      && /const RULES = Object\.fromEntries\(Object\.entries\(RULES_FILES\)\.map\(\(\[id, file\]\) => \[file, id as PromptId\]\)\);/.test(inst)
      && /\.\.\.Object\.fromEntries\(Object\.entries\(CHECKS\)\.map\(\(\[name, check\]\) => \[check\.id, checkFile\(name as CheckName\)\]\)\),/.test(read('server/data/prompt-defaults.ts'))
      && /'GHD_NPX_DIR=\$\(dirname "\$npx"\); export GHD_NPX_DIR',\n\];/.test(inst) && /\.\.\.FIND_NPX,\n\s*hooksScript\(\),/.test(inst)
      && /register\('PreToolUse', 'ask-hook'/.test(inst) && /register\('Stop', 'stop-hook'/.test(inst)
      && /permissionDecision: 'deny'/.test(ask)
      // in a dashboard checkout every built-in prompt is refused: the user answers on the dashboard, through report ask
      && /rule\(readRules\('ask'\), 'Prompt tools are prohibited'\)/.test(ask)
      && /if \(process\.env\.GHD_STOP_HOOK\) process\.exit\(0\);/.test(stop)
      // and the hook does not loop on a decision it judged: after a block, "needs the user" is judged again only once the user spoke.
      && /const judgeNeeds = \(!input\.stop_hook_active \|\| transcript\.heard\) && !context\.artifacts\.some\(\(a\) => a\.waiting\);/.test(stop)
      // a decision still waiting for its pick is the need, asked: the hook does not send the agent back to ask it again
      && /if \(!existsSync\(join\(folder, 'ask'\)\) \|\| existsSync\(join\(folder, 'answer'\)\) \|\| existsSync\(join\(folder, 'stopped'\)\)\) return false;/.test(context),
    'an agent asks a follow-up "quick clarification" with no report, or ends on a recommendation after the user answered, and nothing stops it');
  // An unanswered question is never let through, however often the agent was sent back, and whenever the user typed it.
  check('the stop-hook checks the user\'s questions at every stop, after a block too, and reads what they typed while the agent worked',
    !/stop_hook_active\) process\.exit/.test(stop)
      && /entry\.attachment\?\.type === 'queued_command'/.test(context),
    'the user answers a prompt-tool question with a question, or types one mid-turn, the agent answers it in prose, and the hook lets the turn end (2026-12-10)');
  check('questions have no agent-facing answer command and the stop hook publishes identified answers',
    !existsSync('skills/github-ai-dashboard-superpowers/scripts/question')
      && !/\bscripts\/question\b/.test(read('skills/github-ai-dashboard-superpowers/SKILL.md'))
      && /question_id: question.id/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/questions.ts'))
      && /questionId: text\('question_id'\)/.test(read('server/data/artifacts.ts')),
    'answers still depend on a manual agent command or resolve the wrong reply');
  // The hooks' rules are prompts like the others: edited from a gear, their built-in text the readable rules files, a save installs again.
  check('the hooks\' rules are prompts, edited from the gear under the terminals; the stop judge\'s frame is written once',
    /if \(id === 'artifacts' \|\| id === 'askHook' \|\| isCheckPrompt\(id\)\) \{\s*this\.skillsEdited\(\);/.test(read('server/data/github-service.ts'))
      && /const actions = confirm \? confirmButton\(addr, confirm, sessions\.length, query\) : promptsGear\(hookPrompts, query\);/.test(read('server/render/terminal-view.ts'))
      && /return \(\['askHook', \.\.\.CHECK_PROMPT_IDS\] as PromptId\[\]\)/.test(read('server/data/prompts.ts'))
      && /return judgePrompt\(check, SLOT, NO_TURN\);\n  return turnPrompt\(/.test(read('server/data/prompt-docs.ts'))
      && /askJson\(turnPrompt\(\(name\) => readCheck\(name\)\.says, turnText\(turn, reads\)\)/.test(stop)
      && /askJson\(judgePrompt\('coop-write', readCheck\('coop-write'\)\.says, /.test(stop),
    'a saved rule that never reaches the hooks, or an editor that shows a prompt the hook does not send');
  // One check per file. The stop checks on the last message are one call with one answer (the user, 2026-12-23: "merge the
  // three prompts to one"), the cooperation log another at the same time; the report checks are one call (user, 2026-12-16).
  const stopPrompt = read(`${hooks}checks.ts`);
  const checkIds = [...stopPrompt.matchAll(/^  '?([\w-]+)'?: \{\s*id: '(\w+)'/gm)];
  const stopIds = (read('shared/types.ts').match(/export const CHECK_PROMPT_IDS = \[([^\]]*)\]/) || [])[1] ?? '';
  check('the AI checks are one per rules/start, rules/stop or rules/report file; the turn checks one model call and the cooperation log another, run at once, one quality review per report and session, before the user is asked; their prompt ids are the shared ones',
    checkIds.length > 0
      && checkIds.every(([, name]) => ['start', 'stop', 'report'].some((level) => existsSync(new URL(`../skills/github-ai-dashboard-superpowers/rules/${level}/${name}.md`, import.meta.url))))
      && JSON.stringify(checkIds.map(([, , id]) => id)) === JSON.stringify([...stopIds.matchAll(/'(\w+)'/g)].map(([, id]) => id))
      && !existsSync(new URL('../skills/github-ai-dashboard-superpowers/rules/stop.md', import.meta.url))
      && /const found = \(await Promise\.all\(\[judgeTurn\(\), \.\.\.\(context\.unlogged\.length > 0 \? \[judgeLog\(\)\] : \[\]\)\]\s*\.map\(\(judging\) => judging\.catch\(/.test(stop)
      && /await askJson\(judgePrompt\('decision',/.test(read(`${hooks}report-check.ts`))
      // The report checks run in `report ask`, before the user is asked: judged at the stop, they came after the question.
      && (read(`${hooks}checks.ts`).match(/level: 'report' }/g) ?? []).length === 1
      && !/loadContext|refusals\.md|turnText/.test(read(`${hooks}report-check.ts`))
      && /hooks', 'report-check\.ts'/.test(read('skills/github-ai-dashboard-superpowers/scripts/report'))
      && /export async function askJson/.test(read(`${hooks}claude.ts`)),
    'a turn that costs a model call per rule, or a check whose rule never reaches the judge');
}

// A decision report's chat holds only what was said about THAT report: the terminal's answers to words typed on another
// report showed in the next one's chat (2026-12-16).
check('a report chat shows only the answers to words typed on that report',
  /typedHere\.some\(\(typed\) => typed\.text\.includes\(flat\(each\.question!\)\) && Date\.parse\(each\.created\) >= typed\.at\)/.test(read('server/data/github-service.ts')),
  'a note the user wrote on one decision shows in the chat of the next one');
check('a new decision skips prior discussion and isolates dashboard answers',
  /a.has\('new-decision'\) \? null : decisionThread/.test(read('skills/github-ai-dashboard-superpowers/scripts/report'))
    && /each.ask\?\.thread === artifact.ask.thread/.test(read('server/data/github-service.ts'))
    && /ARTIFACT_CHAT_SINCE: chatSince/.test(read('skills/github-ai-dashboard-superpowers/scripts/report'))
    && /printf 'chat_since=%s\\n' "\$ARTIFACT_CHAT_SINCE"/.test(read('skills/github-ai-dashboard-superpowers/scripts/artifact'))
    && /chatSince: text\('chat_since'\)/.test(read('server/data/artifacts.ts'))
    // in whole seconds on both sides, as a version's created is: with milliseconds its own version's words dropped out (2026-12-16)
    && /artifact\.chatSince \? Math\.floor\(Date\.parse\(artifact\.chatSince\) \/ 1000\) \* 1000 : 0/.test(read('server/data/github-service.ts'))
    && /history\?\.since \|\| new Date\(\)\.toISOString\(\)\.replace\(/.test(read('skills/github-ai-dashboard-superpowers/scripts/report')),
  'the chat of a rebuilt report about a new subject still shows the notes about the old one');

// The coop-write check answers files and commands, and the stop hook words the refusal (the user, 2026-12-16:
// "the API should auto-format the refusal message without AI involvement").
check('the coop-write check answers edited, ran and started, and code words the refusal: a command left running is logged with its PID',
  /answers: '\{"edited": \[/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/checks.ts'))
    && /async function judgeLog\(\)[\s\S]*?listed\('edited'\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/stop-hook.ts'))
    && /You edited \$\{file\}[\s\S]*?listed\('started'\)[\s\S]*?Log its PID/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/stop-hook.ts'))
    && /gone\(one\) \? ' \(in the background, ended\)' : ' \(in the background\)'/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/context.ts')),
  'the AI writes the coop-write refusal in its own words again');

// Earlier answers do not settle a newer question. Exercise the CLI in report-feedback.test.mjs.
check('only the newest live version is the decision others queue behind',
  /const shown = newest\.find\(\(\{ folder \}\) => waits\(folder\)\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/chain.ts'))
    && /newest.set\(m.file,/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/context.ts')),
  'an older answer hides a newer pending question or a second decision replaces it');
// The user, 2026-12-23: decisions chain. The skill and the dashboard share the marks and the words of a timeout.
check('a queued decision reaches no page, and one left unanswered for 10 seconds after a pick is discarded, which its agent hears',
  /const TIMED_OUT = 'no answer in 10 seconds';/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/chain.ts'))
    && /printf 'no answer in 10 seconds' > "\$s\/\$id\/stopped"/.test(read('server/data/artifacts.ts'))
    && /const HOLD_MS = 10_000;/.test(read('server/data/github-service.ts'))
    && /const read = found\.flat\(\)\.filter\(\(row\) => !row\.artifact\.queued\)/.test(read('server/data/github-service.ts'))
    && /Waiting for the agent\. It should take a few seconds\./.test(read('server/render/artifact-view.ts')),
  'the user sees a decision whose turn has not come, or waits forever for a busy agent');
// The user, 2026-12-23: "no 10-sec timeout, we should be waiting on the answer": with no other decision queued too, and for a note with a pick.
// The dashboard draws the list the start hook writes; an ended terminal answers nothing more. The user, 2026-12-24, of the message itself: "It shouldn't show until AI registers it as a question".
check('a question typed in a terminal shows in the Questions column once the model found it, waiting for the agent',
  /list\(where, \[\.\.\.before, \{ text, at, id: reading, reading: true, pid: process\.pid \}\]\);[\s\S]*?await judged\(text\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/questions.ts'))
    && /!answeredBy && !reading && !answered\.has\(id\)/.test(read('server/data/artifacts.ts'))
    && /questions\/\*\.json/.test(read('server/data/host-watch.ts')) && /inside === 'questions'/.test(read('server/data/home-watch.ts'))
    && /this\.unanswered\.map\(\(row\) => this\.grouped\(row\)\)\.filter\(\(row\) => row\.group && \(!row\.terminated \|\| row\.artifact\.task !== undefined\)\)/.test(read('server/data/github-service.ts'))
    && /const ARTIFACT_PARTS = \['artifacts', 'reports', 'questions'\];/.test(read('server/data/checkout-dir.ts')),
  'an instruction shows as a question while the model reads it, a question shows only with its answer, or an answered one waits again once its answer is deleted');
// The user, 2026-12-23: "I got your response. And yet I see this": the banner stayed, with no box to write in.
check('a decision page moves on to what its agent does: words sent are heard as taken, and a new version or the next decision opens there',
  /else if \(!sending && \(previousHeld !== st\.held \|\| questionPending !== st\.questionPending \|\| agentMessages !== st\.agentMessages \|\| late > st\.late\)\) thread\.contentWindow\.postMessage\(\{ ghd: 'chat-refresh' \}, '\*'\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    && /if \(previousState === 'pending' && st\.state === 'replaced'\) \{ stream\.close\(\); awaitNext\(\); return; \}/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')),
  'the page says "Waiting for agent response" for ever, over an answer that is there');
// The user, 2026-12-24: "the decision report is jumping repeatedly": each message loaded the report twice, and its parts came in one by one.
{
  const page = read('skills/github-ai-dashboard-superpowers/assets/report.html');
  check('a decision report stands still while its chat goes on: no reload of the page or the chat, and room for the checkout\'s row from the first paint',
    !/location\.reload\(|thread\.src = thread\.src/.test(page) && /sessionStorage\.getItem\(seen\)/.test(page) && /'askstate closed'/.test(page)
      && /ghd === 'chat-refresh' && @get\(/.test(read('server/render/report-chat-view.ts')),
    'every message sent in "Chat about it" makes the report jump ten times');
  // The user, 2026-12-25: "Remove this popup when the report is waiting, we already show the spinner.", then "no popup, no button" once answered.
  check('an answered decision report shows no "Answered: …" popup, and no other line while it waits for the agent',
    /if \(now\.state !== 'answered'\) \{\n\s*const why = /.test(page) && !page.includes('`Answered: ') &&
    /for \(const line of document\.querySelectorAll\('\.askstate\.closed'\)\) line\.hidden = waits\(st\);/.test(page) && /line\.hidden = waits\(now\);\n\s*document\.body\.append\(line\);/.test(page)
      && /const waits = \(st\) => st\.held \|\| st\.awaitsReply \|\|/.test(page) && /awaitsReply: this\.awaitsReply\(addr, artifact, terminated\)/.test(read('server/data/github-service.ts')),
    'a box repeats the words the chat already shows, over the report');
  // The user, 2026-12-24: "newest messages on top". And 2026-12-25: the wait for the agent "should be one message that should show above the last sent message".
  check('a decision report\'s chat shows the newest words on top, and above them the page\'s one wait for the agent',
    /: null, '', '', true, held\)/.test(read('server/render/report-chat-view.ts')) && /newestFirst \? posts\.toReversed\(\) : posts/.test(read('server/render/artifact-view.ts'))
      && /newestFirst \? waiting \+ said/.test(read('server/render/artifact-view.ts')) && !/agentwait|Waiting for agent/i.test(page) && /previousHeld !== st\.held \|\| questionPending/.test(page),
    'the last answer is at the far end of a long chat, or two messages say in two places that the agent is awaited');
  check('a decision report\'s tab reads <nickname>:<question>, never "Decision"',
    /tabTitle\(R\.kind === 'decision' \? '' : /.test(page) && /tabTitle\(`\$\{st\.project\}:`\);/.test(page) && /project: this\.projectOf\(addr\),/.test(read('server/data/github-service.ts')),
    'a tab bar full of "Decision: …", with no project on any of them');
}
// The user, 2026-12-23: "I was typing in the report and then it got reloadid and I lost what I typed there".
check('what the user types on a decision outlives its version: kept under the decision, and no page opens while they type',
  /const draft = chatDraftKey\(decision\);/.test(read('server/render/report-chat-view.ts'))
    && /ghd: 'chat-typing'/.test(read('server/render/report-chat-view.ts'))
    && /`ghd-draft:note:\$\{st\.decision\}`/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    && /const wait = threadOpen\(\) \? 1000 : typedAt/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html'))
    && /<div id="q-modal"/.test(read('server/render/artifact-view.ts'))
    && /stream\.close\(\); openNext\(next\.path\);/.test(read('skills/github-ai-dashboard-superpowers/assets/report.html')),
  'a decision asked again while the user types opens with an empty box');
check('an answered decision stays open until its agent says what is next; only a pick without words, given to a free agent, has a time limit',
  /\.filter\(\(\{ artifact \}\) => !artifact\.chatQuestion && !artifact\.busy\)/.test(read('server/data/github-service.ts'))
    && /return \(artifact\.chatQuestion \|\| !artifact\.busy\) && this\.isHeld\(\{ addr, artifact \}\)/.test(read('server/data/github-service.ts'))
    && /: > "\$d\/held"/.test(read('server/data/artifacts.ts'))
    && /existsSync\(join\(folder, 'held'\)\)/.test(read('skills/github-ai-dashboard-superpowers/scripts/hooks/chain.ts'))
    && /if \(promised\) sayDone\(promised, words\);/.test(read('skills/github-ai-dashboard-superpowers/scripts/report')),
  'a question about a decision sends it to the end of the queue, or discards the queue while the agent answers');

// A display holds no tunnel onto a port that comes from its own machine: it is already there, and the tunnel would
// find it busy and refuse the agent that asked (linux-fast, 2026-12-16: twin servers on 7200/7202).
check('a display opens a port from its own machine without a tunnel',
  /machine: nameOf\(host\)/.test(read('server/data/port-forwards.ts'))
    && /ports\.find\(\(port\) => port\.url === at\)\?\.machine === machineName\(\)/.test(read('server/data/display-ports.ts')),
  'an agent on a display machine cannot forward any port it serves: busy on its own machine');

// --- dragged column widths -------------------------------------------------
// A width is a setting: saved per data directory, synced through the gist, and
// laid on the page as ONE stylesheet so a table a patch draws again keeps it.
check('column widths are saved, synced, and outlive a table being drawn again',
  SYNCED_FILES.includes('column-widths.json')
    && /<style id="column-widths">table\.cw-myPrs th\.repo-col \{ width: 12\.5%/.test(rendered)
    && /<table class="cw-myPrs"/.test(rendered)
    && /class="col-grip"[^>]*data-on:pointerup="[^"]*@post\('\/api\/column-widths\?table=myPrs/.test(rendered),
  'a width that only lives in the drag\'s inline style is gone after the next patch or reload');

// --- a dialog's terminals share ONE stream ---------------------------------
// A browser holds at most six connections to a host. A stream per terminal used
// them all at four terminals, and every keystroke POST then waited forever.
{
  const termEl = read('public/terminal.ts');
  check('the terminals of a dialog share one stream, so keystrokes always find a free connection',
    (termEl.match(/new EventSource\(/g) || []).length === 1
      && /class Hub \{/.test(termEl)
      && /searchParams\.getAll\('id'\)/.test(srv)
      && /stream="\$\{href\('\/api\/terminals\/stream', \{ clonePath: addr \}, query\)\}" session=/.test(read('server/render/terminal-view.ts')),
    'four terminals in one dialog and nothing typed reaches any of them');
}

// --- an agent IS its terminal: its lines hold the terminal's id, shown under the terminal's name now (2026-12-15) ---
{
  const sk = 'skills/github-ai-dashboard-superpowers/scripts/';
  const coop = read(`${sk}coop`), coopSvc = read('server/data/cooperation.ts');
  check('an agent is called what its terminal is called: its log lines hold the terminal\'s id, everything that shows them puts in the name it has now, and a rename is logged; no agent is told',
    /who "\$name"\n[^\n]*\n\s*printf '%s \[%s\] %s\\n' "\$\(date \+"%Y-%m-%d %H:%M"\)" "\$who" "\$text" >> "\$log"/.test(coop)
    && /tail -n "\$\{1:-40\}" "\$log" \| named/.test(coop) && /tail -n "\$\{1:-20\}" -F "\$log" 2>&1 \| named/.test(coop)
    && /set-option status-left "\[#S\] \$shown  "/.test(coop)
    && /who="\{agent:\$_key\}"/.test(read(`${sk}agents/who.sh`)) && /\[dashboard\] %s is now %s\./.test(read(`${sk}agents/name.sh`))
    && /awk -v map="\$d\/agents\.tsv" -f \$\{AGENTS\}\/names\.awk "\$d\/cooperation\.md"/.test(coopSvc)
    && /cooperation: named\(dir, /.test(read(`${sk}hooks/context.ts`))
    && /\[token\(key\), 'left the room\.'\]/.test(coopSvc) && /typed in \$\{token\(terminal\.key\)\}/.test(coopSvc)
    && /await namedAgents\(addr, renamed\.map/.test(read('server/data/github-service.ts'))
    && !/agents\.tsv|\{agent:/.test(read('skills/github-ai-dashboard-superpowers/SKILL.md')),
    'an agent shown under a name its terminal no longer has, or told how the names are kept');
}
check('a terminal that ends is announced in its checkout\'s cooperation log',
  /left the room\./.test(read('server/data/cooperation.ts'))
    && /this\.notePresent\(cloneAddr\(host, path\), looked\.present\.get\(path\) \?\? \[\]\)/.test(read('server/data/github-service.ts')),
  'the agents still at work keep waiting on one that is gone');

check('a host walk asks again when ssh could not reach the host, and only then',
  /retryUnreachable\(host, 'the walk', \(\) => walkHost\(host\)\) : \(\) => walkHost\(host\)/.test(read('server/data/github-service.ts'))
    && /exitCode === 255/.test(read('server/lib/helpers.ts'))
    && /\{ exitCode: code, said \}/.test(read('server/lib/helpers.ts')),
  'a host whose name or route is missing for a few seconds after a wake is marked unreachable until the next pass, and Reconnect fails at once');

check('an unreachable host is walked again by itself, and an open page sees its state change: the ssh button and the dialog\'s list',
  /this\.walkAgainLater\(host\)/.test(read('server/data/github-service.ts'))
    && /this\.hostState\(host\)\),/.test(read('server/data/github-service.ts'))
    && /patch\.patchElements\(sshHostList\(view\.sshHosts, view\.query\)\)/.test(read('server/render/dashboard-html.ts'))
    && !/reconnectButton/.test(read('server/render/ssh-view.ts').slice(read('server/render/ssh-view.ts').indexOf('export function sshBar'), read('server/render/ssh-view.ts').indexOf('function stateCell'))),
  'the user has to press Reconnect, or reload the page, to see a host come back');

// --- GitHub calls: none per page load, none per restart (CLAUDE.md) -------
{
  const svc = read('server/data/github-service.ts');
  const apiSrc = read('server/data/github-api.ts') + read('server/data/ai-status.ts') + read('server/data/triage.ts');
  check('a restart and a page load ask GitHub nothing: lists and verdicts are saved, and the comment check reads the verdicts',
    /saved\.lists && saved\.at \? \{ lists: saved\.lists, at: saved\.at \} : this\.search\(\)/.test(svc)
      && /const saved = this\.savedVerdicts\[key\];/.test(svc)
      && /writeJson\(SAVED_VERDICTS, this\.savedVerdicts\)/.test(svc)
      && /\(this\.fetchedAt \?\? 0\) \+ REFRESH_MS - Date\.now\(\)/.test(svc)
      && !/setInterval\(tick, REFRESH_MS\)\.unref\(\);\n\s*setInterval\(\(\) => void this\.watchTerminals/.test(svc)
      && !/\/comments\?per_page/.test(apiSrc)
      && /triage\.revive\(\(url\) => githubService\.commentStamps\(url\)\)/.test(srv),
    'each restart and each page load spent hundreds of GitHub calls; on 2026-12-03 that used up the hourly allowance');
}

// The user, 2026-12-26: "correspondence tab should list all correspondence".
{
  const lists = svc.slice(svc.indexOf('function dedupe('), svc.indexOf('function toSections('));
  check('Correspondence lists every thread I am in, whatever another tab holds; archiving one takes no pull request off the TODO, and a thread in two tabs is read once',
    !/myPRs|reviewPRs|ownedPRs/.test(lists) && /lists\.myAnsweredPRs\.filter\(\(pr\) => pr\.answered\)/.test(lists)
      && /__typename === 'User' && !\/bot\$\/i/.test(read('server/data/github-api.ts')) && /review: lists\.prs\.filter\(\(row\) => row\.section === 'review'\),/.test(svc)
      && /had\.section !== item\.section\) return had\.said;/.test(read('server/data/ai-status.ts')),
    'a talk in a PR where I had requested changes was nowhere in Correspondence');
}

// The user, 2026-12-26: "the range should be view-only. Service should fetch all data (assuming we will not re-fetch the data unnecesserily)".
check('the period is a filter on the page: no search knows it, a pick asks GitHub nothing and reloads nothing, and old rows are read once',
  !/PeriodValue|updated:>/.test(read('server/data/github-api.ts')) && /async function fetchLists\(held: Lists \| null\)/.test(svc) && /toSections\(dedupe\(inPeriod\(this\.lists!, period\)\)\)/.test(svc)
    && /setPeriod\(param\(req, 'period'\)\)\) throw new Error\('Invalid period'\);\n\s*return sendPatches\(req, res, \(patch\) => patchPeriod\(patch, req, triage\)\);/.test(srv)
    && /this\.shownPeriods\(\)\.map\(\(period\) => \(period === 'all' \? '90d' : period\)\)/.test(svc),
  'a period nobody opened shows days-old rows, "All time" stops at a hundred, or picking it spends the hourly GitHub calls on verdicts');

// --- a branch change ends the stretch of work, from either button ----------
{
  const svc = read('server/data/github-service.ts');
  const body = (name) => (svc.match(new RegExp(`\\n  (?:private )?async ${name}\\([\\s\\S]*?\\n  \\}\\n`)) || [''])[0];
  check('the picker\'s checkout and the change-branch dialog end a stretch of work through the same switchBranch()',
    /const open = await this\.switchBranch\(addr, branch, leave\);/.test(body('checkoutBranch'))
      && /const open = await this\.switchBranch\(clonePath, branch, leave\);/.test(body('runSync'))
      && /await killAll\(addr\);[^;]*?await clearWork\(addr\);\s*\/\/[^\n]*\n\s*this\.progress\.forget\(`checkout:\$\{addr\}`\);/.test(body('endWork'))
      && /await this\.endWork\(addr\);/.test(body('switchBranch'))
      // Besides a branch change, only a deleted main checkout ends work: its linked worktrees', which its question names.
      && !/endWork\(|clearWork\(|clearArtifacts\(/.test(svc.replace(body('switchBranch'), '').replace(body('deleteCheckout'), '').replace(body('endWork'), '').replace(/import[^\n]*clearWork[^\n]*/, '')),
    'one of the two ways to change a branch leaves the old branch\'s artifacts, terminals or log behind');
}

// --- the VS Code terminal picker: a VS Code terminal in a checkout is one of its tmux sessions ----------
// Removed on 2026-12-09 by mistake (the user meant their old interactive-tmux-picker), restored on 2026-12-11.
{
  const picker = read('skills/github-ai-dashboard-superpowers/scripts/tmux-picker.sh');
  const install = read('server/data/skill-install.ts');
  const agentVars = (read('server/lib/vscode.ts').match(/const AGENT_VARS = \[([^\]]+)\]/)?.[1].match(/[A-Z_]+/g)) || [];
  check('the VS Code picker tracks terminals by PID under a lock in the checkout\'s folder, tags its sessions as the dashboard does, and stays out of agent shells',
    /until mkdir "\$_ghd_dir\/lock"/.test(picker) && /kill -0 "\$_ghd_pid"/.test(picker) && /> "\$_ghd_dir\/\$\$"/.test(picker)
    && /_ghd_dir="\$\(sh "\$HOME\/\.local\/state\/github-ai-dashboard\/vscode\/checkout-dir"\)\/vscode-terminals"/.test(picker)
    && /set-option -t "=new-terminal-\$\$:" @ghs_checkout "\$_ghd_top"/.test(picker) && /set-option -t "\$_ghd_session" mouse on/.test(picker)
    && agentVars.length > 0 && agentVars.every((name) => new RegExp(`\\b${name}\\b`).test(picker.match(/for _ghd_var in ([A-Z_ \\\n]+); do/)?.[1] ?? ''))
    && /\[ "\$\{TERM_PROGRAM:-\}" = vscode \]/.test(picker) && /\[ -z "\$\{TMUX:-\}" \]/.test(picker)
    && /_ghd_tmux\(\) \{ sh "\$HOME\/\.local\/state\/github-ai-dashboard\/vscode\/tmux" "\$@"; \}/.test(picker)
    && /grep -qF \$\{shq\(RC_MARK\)\} "\$rc" && continue/.test(install) && install.includes("const PICKER_FILES = ['tmux-picker.sh', 'tmux', 'checkout-dir'];")
    && /GHD_TMUX_PICKER_DISABLE=1 "\$\{SHELL:-sh\}" -ic/.test(install),
    'a VS Code terminal that is a plain shell again, two restored at once sharing a session, an agent shell hanging inside tmux, or every install adding another rc line');
}

// --- the checkout's folder: the dashboard's files never go into a project ----
{
  const dirSrc = read('server/data/checkout-dir.ts');
  const dirScript = read('skills/github-ai-dashboard-superpowers/scripts/checkout-dir');
  const scripts = ['coop', 'todo', 'artifact', 'report', 'hooks/context.ts'].map((f) => read(`skills/github-ai-dashboard-superpowers/scripts/${f}`));
  const server = ['artifacts.ts', 'cooperation.ts', 'checkout-status.ts', 'tmux.ts', 'home-watch.ts', 'host-watch.ts'].map((f) => read(`server/data/${f}`));
  check('the skill and the dashboard keep a checkout\'s files in ONE folder outside the project, and a branch change deletes it only when the path is known',
    /\.local\/state\/github-ai-dashboard\/checkouts\/%s\\n' "\$HOME" "\$\(printf %s "\$top" \| sed 's\|\/\|%\|g'\)"/.test(dirScript)
      && /d="\$HOME\/\.local\/state\/github-ai-dashboard\/checkouts\/\$\(printf %s "\$t" \| sed 's\|\/\|%\|g'\)"/.test(dirSrc)
      // An empty path would be every checkout's folder: rm -rf runs only after the path was set.
      && /\[ -n "\$t" \] && d=/.test(dirSrc) && /`\$\{DIR\} && if \[ -d "\$d" \]; then find "\$d" -mindepth 1 -maxdepth 1/.test(dirSrc)
      && /`\$\{DIR\} && rm -rf \$\{ARTIFACT_PARTS\.map\(\(part\) => `"\$d\/\$\{part\}"`\)/.test(dirSrc) && /\[ -n "\$top" \]/.test(dirScript)
      && ![...scripts, ...server].some((src) => /ai-dashboard\/|'ai-dashboard'|absolute-git-dir/.test(src)),
    'the agents write where the dashboard does not read, its files land in a project, or a rm -rf with an empty path deletes every checkout\'s folder');
}

// --- stacked PRs (gh stack) ------------------------------------------------
{
  const svc = read('server/data/github-service.ts');
  const stacksSrc = read('server/data/stacks.ts');
  // GitHub's stacks are asked with the list pass and saved with the lists: a page load or a restart asks nothing.
  check('GitHub\'s stacks are fetched only by the list pass, and saved with the lists',
    (svc.match(/fetchStacks\(/g) || []).length === 1 && /async function fetchLists[\s\S]*?const stacks = await fetchStacks\(/.test(svc)
      && /stacks\?: RemoteStacks;/.test(svc) && (stacksSrc.match(/gh\(\[/g) || []).length === 1,
    'a stacks call outside the refresh policy: per page load, per restart, or per PR');
  // A column sort moves the last <tbody> only; a stack is a <tbody> before it, so it keeps its own order.
  check('a stack keeps its order whatever column the table is sorted by',
    /const b = el\.tBodies\[el\.tBodies\.length - 1\];/.test(read('server/render/row-render.ts'))
      && /<tbody class="stack" data-testid="stack-group">[\s\S]*?<td colspan="7">[\s\S]*?<\/tbody>[\s\S]*?<tbody>/.test(rendered)
      && /Stack #7/.test(rendered) && /stack is missing locally/.test(rendered),
    'stacked PRs that a column sort scatters among the others');
}

// --- a draft is judged like any other pull request ----------------------------
{
  const { prState, stateCell } = await import('../server/render/row-render.ts');
  const pr = (ci, statusClass, more = {}) => ({ section: 'mine', draft: true, ai: { ci, statusClass }, ...more });
  const drafts = [pr('failing', 'bad'), pr('none', 'bad'), pr('none', 'good'), pr('passing', 'good')];
  check('a draft has the state of any other pull request, and says it is a draft in a chip of its own; green checks that wait for my review need me',
    drafts.map((item) => prState(item)).join() === 'ci,needs,waiting,ready' && drafts.every((item) => prState(item) === prState({ ...item, draft: false }))
      && drafts.every((item) => /class="chip draft-chip"/.test(stateCell(item, { i: 1 })) && !/draft-chip/.test(stateCell({ ...item, draft: false }, { i: 1 })))
      && prState(pr('passing', 'good', { section: 'review' })) === 'needs' && /chips: \['\.draft-chip'\]/.test(dashboard),
    'a draft that needs me hidden behind the word Draft, or a Draft filter that misses the drafts that need me');
}

// --- a checkout hidden from the list, and brought back from Settings ----------
check('a checkout can be hidden from the Checkouts tab (and the TV), and unhidden from the tray\'s Settings',
  /data-testid="checkout-hide"/.test(read('server/render/row-render.ts')) && /\(ctx\.view \? '' : hideAction\(/.test(read('server/render/row-render.ts'))
  // A click only asks; "yes, hide" is what posts.
  && /data-on:click="\$_hideAsk = \$\{me\}">hide<\/span>/.test(read('server/render/row-render.ts'))
  && /data-testid="checkout-hide-yes" data-on:click="\$_hideAsk = ''; @post\('\$\{href\('\/api\/checkout-hide'/.test(read('server/render/row-render.ts'))
    && /data-testid="checkout-unhide"/.test(read('server/render/tray-html.ts'))
    && /const pageCheckoutsFor = [^\n]*hiddenFor\(req\)\.split\(githubService\.focusedCheckoutRows\(hosts\)[^\n]*\.shown;/.test(srv)
    && (srv.match(/checkouts: pageCheckoutsFor\(req, hosts\),/g) || []).length === 3 && /checkouts: checkoutsFor\(req, hostsOf\(req\)\)\.shown/.test(srv)
    && !/checkouts: githubService\.checkoutRows\(/.test(srv),
  'a hidden checkout still listed somewhere, or one with no way back');

// --- focus on projects filters the dashboard's rows --------------------------------
// Not only Pending Decisions: an unchecked project's PRs, issues, comments and
// checkouts leave the page, live patches too, and the page reloads once the dialog closes.
{
  const svc = read('server/data/github-service.ts');
  check('"focus on projects" filters the dashboard\'s rows, and the page reloads when its dialog closes',
    /const sections = \{ prs: this\.focused\(all\.prs\), issues: this\.focused\(all\.issues\), correspondence: this\.focused\(all\.correspondence\) \};/.test(svc)
    && (svc.match(/return this\.focused\(\[\.\.\.(?:listed|this\.listedRows\(\[period\]\)), \.\.\.this\.checkoutRows\(hosts\)\]\)/g) || []).length === 2
    && /signals\(patch, \{ _focusMoved: true \}\)/.test(srv)
    && /data-effect="\$_focusMoved && !\$_focusOpen && location\.reload\(\)"/.test(read('server/render/terminal-view.ts')),
    'an unchecked project\'s rows still on the main page');
}

// --- one name for a checkout on every dashboard, and a version per commit ---------
// Two dashboards pair only on the same version, so every commit raises it; a
// checkout is `machine:path` wherever it is shown, stored or linked, so what
// one dashboard drew, hid or linked means the same on the other.
{
  const { checkoutId, parseCheckoutId, shownPath } = await import('../shared/types.ts');
  const nameOf = (host) => (host === null ? 'mac' : { lf: 'linux-fast' }[host]);
  const bump = read('bin/bump-version.mjs');
  check('every commit raises the version, and a checkout is machine:path on every dashboard',
    /exec node "\$\(git rev-parse --show-toplevel\)\/bin\/bump-version\.mjs"/.test(read('.githooks/pre-commit'))
    && /git config core\.hooksPath \.githooks/.test(read('restart.sh'))
    && /execFileSync\('git', \['add', 'package\.json'\]/.test(bump) && !/'add', '(-A|\.|-u)'/.test(bump)
    && checkoutId('/Users/r/x', nameOf) === 'mac:/Users/r/x' && checkoutId('ssh://lf/home/r/x', nameOf) === 'linux-fast:/home/r/x'
    && parseCheckoutId('linux-fast:/home/r/a:b').path === '/home/r/a:b'
    && shownPath('mac', '/Users/r', '/Users/r/x') === 'mac:~/x' && shownPath('mac', '/Users/r', '/Users/rx') === 'mac:/Users/rx'
    // Hidden checkouts, artifact links and their callbacks carry the id; the address stays for running commands.
    && /hidden\.hide\(githubService\.checkoutId\(param\(req, 'clonePath'\)\)\)/.test(srv)
    && (srv.match(/githubService\.addrOf\(/g) || []).length >= 2 && /_checkoutDisplayPath: clone\.shown,/.test(svc)
    && !/toHomePath\(clone\.path\)/.test(read('server/render/row-render.ts') + read('server/render/repo-picker-view.ts')),
    'two dashboards that pair on different code, or name, hide or link one checkout two ways');
}

// --- two dashboards, one main host -----------------------------------------------
// Two roles and nothing else: the settings gist names the main host, which
// reads that before it does any work; every other dashboard is its display.
// A display on another version than its main's shows nothing of the main's.
{
  const { Peering } = await import('../server/data/peer.ts');
  const { existsSync: exists } = await import('node:fs');
  const peering = new Peering(() => ({ name: 'mac', version: '1', port: 7777, main: 'mac', connects: ['lf'] }));
  peering.seen('lf-alias', JSON.stringify({ name: 'lf', version: '1', port: 7777, main: 'mac', connects: [] }));
  const seen = peering.list().map(({ info, alias }) => `${info.name}@${alias}`).join();
  peering.seen('lf-alias', null);
  const peer = read('server/data/peer.ts');
  const hostWatch = read('server/data/host-watch.ts');
  check('one main host, named by the settings gist and read before any work; a display on another version waits for its update',
    seen === 'lf@lf-alias' && peering.list().length === 0
    && !exists(new URL('../server/data/peer-role.ts', import.meta.url)) && !/settings|hello|merge/i.test(peer.replace(/^\/\/.*$/gm, ''))
    && !/\/api\/main-host|\/api\/peer\/hello/.test(srv)
    // A machine with ssh hosts looks at each before any work; another main in sight means both pause for the user's pick.
    && /const met = \(await lookAround\(new SshHosts\(DATA_DIR\)\.connected\(\)\)\)\.find/.test(srv)
    && /const role = met \? null : await settingsSync\.round\(\)/.test(srv)
    && /\} else if \('main' in role!\) \{ startWork\(\); settingsSync\.start\(pauseWith, \(main\) => void becomeDisplayOf\(main\)\); \}/.test(srv)
    && /const other = peering\.list\(\)\.find\(\(\{ info \}\) => mainOf\(info, githubService\.machine\)\);/.test(srv)
    && /pathname === '\/api\/peer\/meet' && req\.method === 'POST'/.test(srv)
    // A paused machine works on nothing and shows only the pick, on every page.
    && /const PAUSED: Paused \| null = TWIN_SERVERS \|\| DISPLAY \? null : pauses\.read\(\);/.test(srv)
    && /if \(PAUSED && !PAUSED_LOCAL\.has\(pathname\)/.test(srv)
    // A display whose main stepped down follows the new one.
    && /if \(info\.main !== this\.link\.main\) this\.onMoved\(info\.main\);/.test(read('server/data/peer-link.ts'))
    // A display becomes the main host only while its main does not answer: nothing on any page makes one otherwise.
    && /if \(mainLink!\.status\(\)\.up\) throw new Error/.test(srv) && !/\/api\/peer\/recheck/.test(srv)
    && !/become-main/.test(read('server/render/peer-view.ts').split('export function mainDown(')[0])
    // A link's own ssh options win over the shared master's: ssh keeps the first value of an option.
    && /spawn\('ssh', \[\.\.\.extra, \.\.\.SSH_OPTIONS,/.test(read('server/lib/helpers.ts'))
    // Another version is refused at once; a main that does not answer is waited for (a restart), then the waiting page.
    && /if \(otherMainVersion\(\)\) \{ mainIsDown\(req, res\); return; \}/.test(srv)
    && /if \(!mainLink!\.status\(\)\.up\) \{ if \(hold\) holdForMain\(req, res, port\); else mainIsDown\(req, res\); return; \}/.test(srv)
    && /if \(up\) toMain\(req, res, port, true\);\s*else mainIsDown\(req, res\);/.test(srv)
    && /await settingsSync\.takeOver\(\);\n\s*peerLinks\.clear\(\);/.test(srv)
    // Found through the watch already open to the host, by a GET only.
    && /peer=\$\(curl -sf -m 2 http:\/\/localhost:\$\{PEER_PORT\}\/api\/peer /.test(hostWatch) && !/curl[^\n]*-X POST/.test(hostWatch),
    'two mains judging the same rows twice, each with its own code\'s prompts, or a display showing a page whose scripts are another version\'s');
}

// A display runs nothing of its own: no sweep, no gist, no gh. Every request
// but what is about its own machine goes to the main, and a role change is a
// restart, so no timer of the old role outlives it.
check('a display starts no work, sends every route but its own few to the main, and changes role only by a restart',
  /if \(mainLink\) mainLink\.start\(\);\nelse if \(TWIN_SERVERS\) startWork\(\);/.test(srv)
  && /if \(mainLink && !DISPLAY_LOCAL\.has\(pathname\) && !pathname\.startsWith\('\/public\/'\)\) \{\n\s*toMain\(req, res, mainLink\.dashboardPort\);/.test(srv)
  && /const DISPLAY_LOCAL = new Set\(\['\/api\/peer', '\/api\/display-live', '\/api\/display\/become-main', '\/api\/display\/install-update', '\/api\/open-vscode', '\/api\/tray-window'\]\);/.test(srv)
  // The display's ports listen on loopback only: the network still reaches nothing but /tv.
  && (read('server/data/peer-link.ts').match(/'-[LR]', `127\.0\.0\.1:\$\{/g) || []).length === 2
  && /setTimeout\(\(\) => process\.exit\(0\), 300\)/.test(srv.slice(srv.indexOf('function restartAs'))),
  'a display that still sweeps (twice the gh calls), a route the display answers with its own stale data, or a link port open to the wifi');

// A main that holds the link onto its display (`-R`) leaves a port on the
// display that this machine's sshd answers, even while the main sleeps: only
// an HTTP answer says the main is there, and what waits on a main that went
// quiet is cut, or the display's pages hang instead of showing the waiting page.
{
  const link = read('server/data/peer-link.ts');
  check('a display without its own ssh asks the main for an answer every round, and cuts what waits on a main gone quiet',
    !/from 'node:net'/.test(link) && /get\(\{ host: '127\.0\.0\.1', port: this\.dashboardPort, path: '\/api\/peer', timeout: \d+ \}/.test(link)
      && /this\.onDown\(\);/.test(link)
      && /mainLink\.onDown = \(\) => \{ for \(const upstream of atMain\) upstream\.destroy\(/.test(srv) && /atMain\.add\(upstream\);/.test(srv),
    'a display that takes a sleeping main\'s sshd for the main, and hangs every page until TCP gives up');
}
// --- the TV page: four parts, looked at only, and its link in Settings ---------
{
  const tv = read('server/render/tv-html.ts');
  check('the TV page draws checkouts, notifications, TODO and plugin tabs, hides every button, and Settings shows its link',
    (tv.match(/\+ pane\('(checkouts|feed|todo|plugins)'/g) || []).length === 4
      && /\.tv \.prompt-tools, \.tv \.action-btn, \.tv \.inline-action/.test(tv)
      && /pathname === '\/tv' && req\.method === 'GET'/.test(srv) && /pathname === '\/api\/tv-live'/.test(srv)
      && /tvUrls: lanAddresses\(\)\.map/.test(srv) && /data-testid="tv-url-name"/.test(read('server/render/tray-html.ts')) && /tvByName: `http:\/\/\$\{LAN_NAME\}:/.test(srv),
    'a TV page missing a part, showing buttons nobody can press, or no way to find its address');
}

// --- a checkout with no GitHub remote is listed too ---------------------------
{
  const scan = read('server/data/repo-scan.ts');
  const { isLocalOnly } = await import('../server/data/repo-scan.ts');
  check('a checkout with no GitHub remote is listed under its folder name, here and on ssh hosts, and asks GitHub nothing',
    /const listedUnder = \(originUrl: string, dir: string\): string => extractRepoFromRemote\(originUrl\) \?\? basename\(dir\);/.test(scan)
      && (scan.match(/listedUnder\(originUrl, dir\)/g) || []).length === 2
      && /url=\$\(git -C "\$d" config --get remote\.origin\.url 2>\/dev\/null\)\n/.test(scan)
      && /_checkoutNoPrLookup: isLocalOnly\(repo\) \|\|/.test(read('server/data/github-service.ts'))
      && isLocalOnly('3dprinting') && !isLocalOnly('org/repo'),
    'a git folder with no remote (~/3dprinting) missing from the Checkouts tab, or a gh call for a repo that does not exist');
}

// --- a terminal on a poor connection says so, and tries again -----------------
{
  const tmuxSrc = read('server/data/tmux.ts');
  const termJs = read('public/terminal.ts');
  const srv = read('server/server.ts');
  const { terminalConnecting, terminalRetry } = await import('../server/render/terminal-view.ts');
  check('a terminal whose ssh fails is attached again, and its element shows why and the retry count',
    /export function keepAttached\(/.test(tmuxSrc) && !/export async function attach\(/.test(tmuxSrc)
      && /err instanceof SessionGone/.test(tmuxSrc) && /tmux\.keepAttached\(/.test(srv) && !/tmux\.attach\(/.test(srv)
      && /<div class="term-note" data-testid="term-note">Loading\.\.\.<\/div><\/tmux-term>/.test(read('server/render/terminal-view.ts'))
      && /event === 'note'\) \{\s*note\.innerHTML = data;/.test(termJs) && /note\.hidden = true;\s*term\.write/.test(termJs)
      && terminalConnecting(0, '') === 'Loading...' && /\(retry 3\)/.test(terminalRetry(3, '<x>', 8000)) && /&lt;x&gt;/.test(terminalRetry(3, '<x>', 8000)),
    'an empty terminal on a poor connection: no Loading..., no error, no retry');
}

// --- a slow host cannot hold the page's connections --------------------------
{
  const { scanTrigger } = await import('../server/render/row-render.ts');
  const trigger = scanTrigger({ i: 0, key: 'k', query: '' });
  check('row scans go one at a time from the page, so clicks never wait behind them',
    /window\.ghdScanQueue = \(window\.ghdScanQueue \?\? Promise\.resolve\(\)\)\.then\(\(\) => @post\('\/api\/repo-scan/.test(trigger) && /\.finally\(\(\) => \{ \$_scans = \$_scans - 1;/.test(trigger),
    'a page of rows firing every scan at once: six held connections, and a terminal that opens after the last scan');
  check('a host\'s clones are read in one ssh call per row scan, not one per clone',
    /async function readHostHeads\(host: string, paths: string\[\]/.test(repoScan) && !/runIn\(addr, 'git', \['for-each-ref'/.test(repoScan)
      && /readHostHeads\(walk\.host, walk\.index\.get\(key\)!/.test(repoScan),
    'thirteen ssh round trips a row for a repo cloned thirteen times on one host');
}

// --- the update button follows each checkout's own branch ---------------------
{
  const selfUpdate = readFileSync(new URL('../server/data/self-update.ts', import.meta.url), 'utf8');
  const updateSh = readFileSync(new URL('../update.sh', import.meta.url), 'utf8');
  check('a dashboard off main is told what main has, with a rebase to run and no button that installs it',
    /git pull --rebase origin main &amp;&amp; \.\/restart\.sh/.test(read('server/render/dashboard-html.ts')) && !/git (checkout|switch|reset)/.test(read('server/render/dashboard-html.ts'))
      && /'--right-only', '--cherry-pick'/.test(selfUpdate) && /--right-only --cherry-pick/.test(updateSh),
    'a user on a branch never hears of main, or loses the branch to an update, or is told of its own rebased commits forever');
  check('updates are installed from the branch each checkout is on, never a named one',
    !/origin\/(main|master)\b/.test(selfUpdate + updateSh) && /'rev-parse', '--abbrev-ref', 'HEAD'/.test(selfUpdate)
      && /'pull', '--ff-only', '--quiet', 'origin', branch/.test(selfUpdate) && /pull --ff-only origin "\$branch"/.test(updateSh),
    'a dashboard on a feature branch offered, and installed, main');
  check('the update covers every plugin that is a checkout of its own',
    /pluginFolders\(\)/.test(selfUpdate) && /plugins"\/\*\//.test(updateSh),
    'a plugin left on its old version by the button that says the update is installed');
  const withUpdate = buildDashboardHtml({
    model: { username: 'u', fetchedAt: 0, prs: [], issues: [], correspondence: [], stacks: [] },
    checkouts: [], triage: { archived: {}, unimportant: {}, markedImportant: [], autoUnarchived: [] },
    period: '30d', updateInfo: { behind: 1, local: 'a', remote: 'b', commits: ['plug: b1 later'] }, repoColors: {}, vscode: true, attention: { rows: [], idle: null, voice: false, focus: { projects: [{ repo: 'me/x', checkouts: 1, watched: true }], all: true } }, unsent: [], sshHosts: [], hostLoads: [], artifacts: [], skillHosts: [], prompts: [], activity: { active: [], frozen: [] }, now: 0, columnWidths: {}, columnLayouts: DEFAULT_COLUMN_LAYOUTS, peer: { me: 'mac', version: '1', state: null, query: '' }, query: 'test_run_id=r', pluginTabs: [],
  });
  const restartSh = readFileSync(new URL('../restart.sh', import.meta.url), 'utf8');
  // npm rewrites a yarn.lock it finds, so every install had an edit of its own and `git pull` refused the next change to it.
  check('an update from main survives an old Node, a port chosen at install and the package install',
    /if \(process\.features\.typescript\) \{/.test(read('server.js')) && /pm2 restart github-status --name github-ai-dashboard/.test(restartSh)
      && !existsSync(new URL('../yarn.lock', import.meta.url)),
    'a dead page after an update that says it worked');
  const devSync = readFileSync(new URL('./dev-sync.mjs', import.meta.url), 'utf8');
  check('dev auto-update is off unless GHD_DEV_SYNC names hosts, and never syncs back',
    /if \[ -n "\$\{GHD_DEV_SYNC:-\}" \]; then\n[^\n]*\n\s*node bin\/dev-sync\.mjs \$GHD_DEV_SYNC\nfi/.test(restartSh)
      && /GHD_DEV_SYNC= bash restart\.sh/.test(devSync),
    'a restart on any install pushing files to other machines, or two machines restarting each other forever');
  check('dev auto-update never overwrites the other machine\'s own work, nor touches an index',
    /peer\.record \? peer\.tree !== peer\.record : peer\.tree !== peer\.head/.test(devSync) && /GIT_INDEX_FILE=\$t git add -A/.test(devSync)
      && !/--exclude|rsync|\.git\//.test(devSync.replace(/^\/\/.*$/gm, '')),
    'uncommitted work on the receiving machine replaced by the sender\'s files');
  const terminalSrc = readFileSync(new URL('../public/terminal.ts', import.meta.url), 'utf8');
  const { terminalDialog } = await import('../server/render/terminal-view.ts');
  const termWith = (historyKeys) => terminalDialog({ addr: '/x', shown: 'm:~/x', list: { sessions: [{ id: '$1', name: 'n', vscode: false }], install: null }, query: '', vscode: false, checkout: null, repoColors: {}, terminalArtifacts: { byTerminal: {}, ended: [] }, live: false, historyKeys, attention: { rows: [], idle: null, voice: false, focus: { projects: [{ repo: 'me/x', checkouts: 1, watched: true }], all: true } }, ports: [], hookPrompts: [] });
  check('the back/forward keys setting reaches every terminal, and only xterm\'s handling of those keys changes',
    / history-keys/.test(termWith(true)) && !/history-keys/.test(termWith(false))
      // Without the setting, the handler lets every key through but Ctrl+Shift+V, which the clipboard read takes (a copied image).
      && /const historyKeys = this\.hasAttribute\('history-keys'\);/.test(terminalSrc) && /\n\s*if \(!historyKeys\) return true;/.test(terminalSrc)
      && /'terminal-keys\.json'/.test(readFileSync(new URL('../server/data/settings-sync.ts', import.meta.url), 'utf8')),
    'Alt+← in a terminal taken by the shell, so the keyboard cannot go back to the dashboard');
  check('the update popup installs with one press, through href()',
    /data-testid="install-update"[^>]*data-on:click="@post\('\/api\/install-update\?test_run_id=r'\)"/.test(withUpdate),
    'an update popup that only says which script to run by hand');
}

let failed = 0;

// --- a row's columns: shown, ordered and connected per kind, from its right-click menu ---------
{
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ColumnLayoutStore } = await import('../server/data/column-layout.ts');
  const { prRow, ctxFor, fitCell, branchCell, headingRow } = await import('../server/render/row-render.ts');
  const dir = mkdtempSync(join(tmpdir(), 'ghd-columns-'));
  const store = new ColumnLayoutStore(dir);
  store.join('Pr', 'branch-col');
  store.toggle('Pr', 'days-col');
  const joined = store.all().Pr;
  store.move('Pr', 'status-col', 'repo-col');
  const split = store.all().Pr;
  rmSync(dir, { recursive: true });
  const layouts = { ...DEFAULT_COLUMN_LAYOUTS, Pr: joined };
  const pr = { repo: 'me/x', number: 1, title: 't', html_url: 'https://x/1', author: 'a', days: 1, updated_at: 'u', state: 'open', section: 'mine' };
  const row = prRow(pr, ctxFor(pr, '', false, layouts), '#fff', false);
  check('a row lays out its kind\'s columns: a connected pair is one cell, one under the other, a hidden one stays for patches, and a patch sends what the page has',
    /<td class="branch-col cell-group"><div class="branch-col[^"]*" id="branch-\d+"[^>]*>[\s\S]*?<\/div><div class="status-col[^"]*" id="status-\d+"/.test(row)
      && /<td hidden class="days-col/.test(row)
      // The menu opens from the headings; a row keeps the browser's menu (open a link in a new tab, copy a text).
      && !/contextmenu/.test(row) && /^<tr data-on:contextmenu="[^"]*\/api\/columns-menu\?kind=Pr/.test(headingRow('mine', 'Pr', layouts, {}, ''))
      && fitCell({ layouts }, 'Pr', 'branch-col', branchCell(3, 'b')).startsWith('<div class="branch-col')
      && fitCell({ layouts: DEFAULT_COLUMN_LAYOUTS }, 'Pr', 'branch-col', branchCell(3, 'b')).startsWith('<td class="branch-col'),
    'a patch that sends a <td> into a connected column, a hidden column whose cell is gone, or a row whose right-click no longer opens the browser\'s menu');
  check('a column moved out of its pair lets go of the pair; only neighbours connect; the layout is a synced setting',
    joined.joined.some(([a, b]) => a === 'branch-col' && b === 'status-col') && split.joined.length === 0 && split.order[1] === 'status-col' && split.order[2] === 'repo-col'
      && /'column-layout\.json'/.test(read('server/data/settings-sync.ts')),
    'two columns drawn as one that are no longer side by side, or a layout that stays on one machine');
}

// --- one record of whether each ssh host is reached, fed by every ssh -------------------------
{
  const { readdirSync } = await import('node:fs');
  const files = ['server/data', 'server/lib', 'server'].flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => `${dir}/${f}`));
  const own = files.filter((file) => file !== 'server/lib/helpers.ts' && /spawn\(\s*'ssh'|runCmd\(\s*'ssh'/.test(read(file)));
  const { sshHostList } = await import('../server/render/ssh-view.ts');
  const list = sshHostList([
    { host: 'mac', machine: 'mac', kind: 'dashboard', viewer: false, connected: true, clones: 3, error: null, skillError: null, state: 'ok' },
    { host: 'box.local', machine: 'box', kind: 'ssh', viewer: true, connected: true, clones: 1, error: null, skillError: null, state: 'ok' },
  ], '');
  check('every ssh goes through ssh() or spawnSsh() (helpers.ts), so whether a host is reached is ONE record (ssh-reach.ts) that a terminal, a walk and a watch all feed',
    own.length === 0 && /from '\.\.\/lib\/ssh-reach\.ts'/.test(read('server/data/github-service.ts')),
    `an ssh of its own in ${own.join(', ')}: what it learns about the host never reaches the Checkouts tab`);
  check('the Connected hosts list names this machine and the screen the page is shown on',
    /data-kind="dashboard"[\s\S]*runs this dashboard/.test(list) && />box<\/span> \(box\.local\)[\s\S]*your screen/.test(list),
    'a page run on one machine and shown on another that does not say which is which');
}

// The prompt dialog's markdown preview is rendered by the server, as the draft
// is typed. Markup in a prompt is shown as text: a data-* attribute in it would
// run on the dashboard's page.
{
  const { markdown } = await import('../server/render/markdown.ts');
  const shown = markdown('# T\n\n<b data-on:click="@post(1)">x</b> [a](javascript:alert(1)) [b](https://x.y)');
  const srvText = read('server/server.ts');
  const route = srvText.slice(srvText.indexOf("pathname === '/api/prompt-preview'"), srvText.indexOf("pathname === '/api/prompt' && req.method === 'POST'"));
  check('the prompt preview is rendered on the server, posted as typed, and shows markup in a prompt as text',
    /<h1>T<\/h1>/.test(shown) && !/<b /.test(shown) && !/javascript:/.test(shown) && /<a href="https:\/\/x\.y"/.test(shown)
    && /handlePost\(req, res, \(data\) => \{/.test(route) && /patch\.patchElements\(promptPreview\(id, text\)\)/.test(route)
    && /data-on:input__debounce\.300ms="@post\('\$\{href\('\/api\/prompt-preview', \{ id: doc\.id \}, query\)\}', \$\{attr\(only\)\}\)"/.test(read('server/render/prompt-view.ts'))
    && /patch\.patchElements\(promptPreview\(id, version\.text\)\);/.test(srvText),
    'a preview that stays on the text the dialog opened with, or a prompt whose markup runs on the page');
}
// A display whose main holds the link has no alias for it, yet its own ssh
// hosts may reach it (linux-fast, mac's display, has `ssh mac`): VS Code on a
// checkout of the main, or of a third machine, finds the alias by name.
{
  const srvText = read('server/server.ts');
  const named = read('server/data/machine-name.ts');
  check('a display opens VS Code on any machine one of its own ssh hosts reaches, found by the name that host answers with',
    /const \{ alias, failures \} = await sshAliasNamed\(name, new SshHosts\(DATA_DIR\)\.connected\(\)\);\s*if \(alias\) return cloneAddr\(alias, path\);/.test(srvText)
    && /await shOn\(host, MACHINE_NAME_SH, /.test(named) && /if \(answer === name\) \{/.test(named),
    'a display that cannot open its main\'s checkouts in VS Code because the main, not it, opened the link');
}
// On 2026-12-11 the judge removed six items the user had added a minute before,
// though its prompt said they stand: the code refuses it, not the prompt alone.
check('an AI may tick an item the user added, never remove or rename it',
  /if \(auto && verb !== 'done' && this\.progress\.addedBy\(subject, item\) === 'me'\) \{/.test(read('server/data/github-service.ts')),
  'the user adds an item to not forget a request, and the judge takes it off the list');
// The red "There are errors in dev console" line covered parts of the page; the
// popup says what failed, in words, so it is the only thing a failure shows.
check('a failure shows the popup only: no page has the "errors in dev console" banner',
  ['dashboard-html.ts', 'tray-html.ts', 'tv-html.ts', 'terminals-page-html.ts'].every((file) => !/id="_err"|errors in dev console/.test(read(`server/render/${file}`)))
    && !/getElementById\('_err'\)|closest\('#_err'\)/.test(banner),
  'a red line over the page that hides the controls under it, next to a popup that already says it all');
// pm2 starts the server with no DISPLAY on Linux, and `code` then opens nothing,
// silently: it gets the desktop from the user's session, and its failure is the button's.
{
  const svcText = read('server/data/github-service.ts');
  check('the VS Code button opens on the desktop of a server started without one, and its failure reaches the popup',
    /const env = \{ \.\.\.vscodeEnv\(process\.env\), \.\.\.await desktopEnv\(process\.env\) \};/.test(svcText)
    && /if \(exit !== 'running' && exit !== 0\) throw new Error/.test(svcText)
    && /'systemctl', \['--user', 'show-environment'\]/.test(read('server/lib/vscode.ts'))
    && /if \(DISPLAY\) await githubService\.openVsCodeAt\(/.test(read('server/server.ts')),
    'a VS Code button that does nothing and says nothing on a machine whose dashboard pm2 started');
}
for (const r of results) {
  if (!r.pass) failed++;
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : `\n        WHY: ${r.why}`}`);
}
console.log(`\n${results.length - failed}/${results.length} invariants hold`);
process.exit(failed ? 1 : 0);
