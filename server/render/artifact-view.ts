// A checkout's artifacts: what the agents working there attached to it, as
// links in the Checkouts table. A click opens one in the dashboard's frame (a
// large modal); a modifier-click or "open in new tab" opens it on its own.
//
// Every artifact is a LINK, opened in a tab of its own. It is not served by the
// dashboard's port but by the artifacts server one port up (server.ts), for two
// reasons that are the same reason — an agent wrote the page:
// - it is a real page there, so a report finds the images and styles that sit
//   next to it;
// - another port is another origin, so nothing it runs is part of this page.
import { escapeHtml } from '../lib/helpers.ts';
import { markdown } from './markdown.ts';
import { parseCheckoutId, type Artifact, type ArtifactRow, type DashItem, type TerminalArtifacts } from '../../shared/types.ts';
import { attr, attrs, checkoutRow, closeCross, href, promptGear, rowSlot, toHomePath, type RowCtx } from './row-render.ts';

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon',
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm',
};

/** What the artifacts server says a file is. Anything it does not know goes out as plain text. */
export function artifactMime(file: string): string {
  return MIME[file.split('.').pop()!.toLowerCase()] ?? 'text/plain; charset=utf-8';
}

/**
 * Where the artifacts server has a file of an artifact: the checkout (its
 * checkout id, `machine:path`, base64url — it holds slashes; the same on every
 * dashboard, so a local and a remote artifact are linked alike), the artifact, then the path
 * inside the artifact's directory, as a path, so the page's relative links
 * resolve next to it.
 */
export function artifactUrl(origin: string, checkout: string, id: string, path: string): string {
  return `${origin}/${Buffer.from(checkout).toString('base64url')}/${encodeURIComponent(id)}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

/** `v3` on the newest of several versions, `v1 of 3` on a superseded one, nothing on an only one. */
function versionChip(artifact: Artifact): string {
  if (artifact.versions === 1) return '';
  const superseded = artifact.version < artifact.versions;
  return (
    `<span class="art-version${attr(superseded ? ' superseded' : '')}" data-testid="art-version"`
      + ` title="${attr(superseded ? 'A newer version of this artifact was attached since' : `${artifact.versions - 1} earlier version${artifact.versions === 2 ? '' : 's'} under older artifacts`)}">`
      + `v${artifact.version}${superseded ? ` of ${artifact.versions}` : ''}`
    + `</span>`
  );
}

/**
 * Copies where the artifact's file is, from `~/`. The path sits in `title` —
 * a tooltip, and plain text the click reads back, so no path is ever spliced
 * into an expression.
 */
function copyPath(artifact: Artifact): string {
  return (
    `<span class="art-copy" data-testid="art-copy-path" title="${escapeHtml(toHomePath(artifact.path))}"`
      + ` data-on:click="navigator.clipboard.writeText(el.title).then(() => { el.textContent = 'copied!'; setTimeout(() => el.textContent = 'copy path', 1500) })">copy path</span>`
  );
}

/**
 * Where an artifact was attached from: its machine's name, then the path from
 * `~/` — the same on every dashboard. A piped one was never a file anywhere
 * else, so it is the kept copy.
 */
function sourcePath(checkout: string, artifact: Artifact): string {
  const { name, path } = parseCheckoutId(checkout);
  const piped = artifact.source === artifact.file && artifact.open.startsWith('file/');
  const full = artifact.source.startsWith('/') ? artifact.source : piped ? artifact.path : `${path}/${artifact.source}`;
  return `${name}:${toHomePath(full)}`;
}

/**
 * One artifact: a link that reads as the file's name, with its full path from
 * `~/`, its title and the state of the code it describes on hover. `gear`
 * closes the last fresh one: the rules the agents attached by.
 */
function line(origin: string, query: string, { checkout, artifact }: ArtifactRow, gear: string | false = false): string {
  const state = `${sourcePath(checkout, artifact)}\n${artifact.title}\n${artifact.created.replace('T', ' ').replace('Z', ' UTC')} · commit ${artifact.commit.slice(0, 8)} on ${artifact.branch}`
    + (artifact.changedFiles ? ` + ${artifact.changedFiles} uncommitted` : '');
  return (
    `<div class="art-row" data-testid="artifact">`
      // A plain click opens the frame; with a modifier the browser does what it does with a link.
      + `<a class="art-link" data-testid="artifact-open" href="${artifactUrl(origin, checkout, artifact.id, viewPath(artifact))}" target="_blank" rel="noopener" title="${escapeHtml(state)}"`
        + ` data-on:click="${attr(`evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey || (evt.preventDefault(), @get('${href('/api/artifact-frame', { checkout, id: artifact.id }, query)}'))`)}">`
        // Its name as attached: what it is versioned by, and what tells two reports apart (each built from a report.html).
        + `${escapeHtml(artifact.file)}</a>`
      + ` ${versionChip(artifact)}`
      + ` ${copyPath(artifact)}`
      // Seen it: off the list for good.
      // Gone from the page at the click; the server's redraw of the cell follows once the file is hidden on its machine.
      + ` <span class="art-hide" data-testid="art-hide" role="button" title="Hide this artifact: it is listed no more"`
        + ` data-on:click="${attr(`el.closest('.art-row').style.display = 'none'; @post('${href('/api/artifact-hide', { checkout, id: artifact.id }, query)}')`)}">×</span>`
      + (gear || '')
    + `</div>`
  );
}

/** An answer to the user's question (`scripts/question answer`), not a file to look at: it has its own column and its own lines. */
const isQuestion = (row: ArtifactRow): boolean => !!row.artifact.question;

/**
 * One answered question: the question, then the start of its answer as
 * Markdown, cut to a few lines. A click opens the whole answer in the frame,
 * rendered (framePage), as an artifact opens; the frame's "open in new tab" opens it in a tab.
 */
function questionLine(query: string, { checkout, artifact }: ArtifactRow): string {
  const when = `${artifact.created.replace('T', ' ').replace('Z', ' UTC')} · commit ${artifact.commit.slice(0, 8)} on ${artifact.branch}`;
  return (
    `<div class="q-row" data-testid="question">`
      // A div, not a link: the answer's Markdown may hold links of its own, and a link in a link breaks apart.
      + `<div class="q-open" role="button" data-testid="question-open" title="${escapeHtml(`Open the whole answer\n${when}`)}"`
        + ` data-on:click="${attr(`evt.target.closest('a') || @get('${href('/api/artifact-frame', { checkout, id: artifact.id }, query)}')`)}">`
        + `<span class="q-text" data-testid="question-text">${escapeHtml(artifact.question)}</span>`
        + `<span class="q-answer md-mini" data-testid="question-answer">${markdown(artifact.answerHead)}</span>`
      + `</div>`
      + `<span class="q-tools">${versionChip(artifact)}`
        // Hidden already: it is under "older questions", where the cross would do nothing.
        + (artifact.hidden ? '' : ` <span class="art-hide" data-testid="question-hide" role="button" title="Move this question under older questions"`
          + ` data-on:click="${attr(`el.closest('.q-row').style.display = 'none'; @post('${href('/api/artifact-hide', { checkout, id: artifact.id }, query)}')`)}">×</span>`)
      + `</span>`
    + `</div>`
  );
}

/**
 * A checkout's cell in the Questions column: the user's questions its agents
 * answered, grouped by terminal as the Artifacts cell is. `rows` are that
 * checkout's artifacts, questions or not, newest first.
 */
export function questionsCell(rows: ArtifactRow[], origin: string, query: string, addr?: string): string {
  return (
    `<td class="questions-col" data-testid="questions"${attrs((addr === undefined ? {} : { id: `questions-${rowSlot(addr)}` }))}>`
      + artifactGroups(rows.filter(isQuestion), origin, query, 'questions')
    + `</td>`
  );
}

/**
 * The panel under one terminal, there from the start, empty or not: its
 * artifacts and its questions side by side, a grip between them. The height
 * its top grip set and the share the middle grip set (terminal-view.ts) hold
 * on every terminal's panel alike; none set, the stylesheet's.
 */
export function terminalBar(session: string, rows: ArtifactRow[], origin: string, query: string): string {
  const files = rows.filter((row) => !isQuestion(row));
  const questions = rows.filter(isQuestion);
  const none = (what: string): string => `<div class="term-arts-none">No ${what} yet</div>`;
  return `<div class="term-arts" id="term-arts-${session.replace(/\W/g, '')}" data-testid="term-arts" data-style:height="$_artsH ? $_artsH + 'px' : ''" data-style:max-height="$_artsH ? '80%' : ''">`
      + `<div class="term-arts-files" data-testid="term-arts-files" data-style:flex-basis="$_artsW ? $_artsW + '%' : ''">${files.length ? artifactLines(files, origin, query, 'artifacts') : none('artifacts')}</div>`
      + TERM_ARTS_SPLIT
      + `<div class="term-questions" data-testid="term-questions">${questions.length ? artifactLines(questions, origin, query, 'questions') : none('questions')}</div>`
    + `</div>`;
}

/**
 * The grip between a terminal's artifacts and its questions: dragged sideways, it
 * sets the artifacts' share of the bar, one share for every terminal, kept in the
 * browser (localStorage) for the next visit.
 */
const TERM_ARTS_SPLIT = `<div class="term-arts-split" data-testid="term-arts-split" title="Drag to share the room between artifacts and questions"`
  + ` data-signals__ifmissing="${attr(`{_artsW: +localStorage.getItem('termArtsW') || 0}`)}"`
  + ` data-on:pointerdown="${attr(`evt.preventDefault(); const bar = el.parentElement.getBoundingClientRect();`
    + ` const move = (e) => { $_artsW = Math.min(85, Math.max(15, Math.round((e.clientX - bar.left) / bar.width * 100))) };`
    + ` window.addEventListener('pointermove', move); window.addEventListener('pointerup', () => { window.removeEventListener('pointermove', move); localStorage.setItem('termArtsW', $_artsW) }, {once: true})`)}"></div>`;

/**
 * A checkout's cell in the Checkouts table: its artifacts grouped by the tmux
 * terminal they were attached from, the group with the newest artifact first.
 * Each group is headed by the terminal's name, "(terminated)" once it ended;
 * under it its fresh artifacts as links, then one grey button that unfolds
 * everything superseded or from an earlier stretch of that terminal's work.
 * Empty for a checkout nothing is attached to. `rows` are that checkout's,
 * newest first; `origin` is the artifacts server.
 *
 * With `addr` — the checkout — the cell has an id, so a page that is already
 * open can be handed it again when something is attached. The tray gives none:
 * a checkout may be on it twice, and its whole list is drawn again anyway.
 */
export function artifactsCell(rows: ArtifactRow[], origin: string, query: string, addr?: string): string {
  return (
    `<td class="artifacts-col" data-testid="artifacts"${attrs((addr === undefined ? {} : { id: `artifacts-${rowSlot(addr)}` }))}>`
      + artifactGroups(rows.filter((row) => !isQuestion(row)), origin, query, 'artifacts')
    + `</td>`
  );
}

/** What a list holds: files attached, or answered questions. Each draws its own line and says "older …" of its own. */
type Listed = 'artifacts' | 'questions';

/** `rows` in one group per terminal, each headed by its name: the Artifacts and Questions cells, and the ended terminals' block of a terminals page. */
function artifactGroups(rows: ArtifactRow[], origin: string, query: string, listed: Listed): string {
  const groups = new Map<string, ArtifactRow[]>();
  for (const row of rows) groups.set(row.artifact.terminalId, [...(groups.get(row.artifact.terminalId) ?? []), row]);
  // The gear closes the last fresh artifact: the rules the agents attached by.
  const lastFresh = rows.filter((row) => row.fresh).pop();
  return [...groups.values()].map((group) => {
    const { group: name, terminated, checkout, artifact } = group[0]!;
    // An ended terminal's artifacts go all at once: its work is over.
    const clear = ` <span class="inline-action art-clear" data-testid="art-clear-all" title="Clear every artifact and question of this ended terminal: they are listed no more"`
      + ` data-on:click="${attr(`@post('${href('/api/artifact-hide', { checkout, terminal: artifact.terminalId }, query)}')`)}">clear all</span>`;
    return `<div class="art-group" data-testid="art-group">`
        + `<div class="art-term" data-testid="art-term">${escapeHtml(name)}${terminated ? ` <span class="art-ended">(terminated)</span>${clear}` : ''}</div>`
        + artifactLines(group, origin, query, listed, lastFresh)
      + `</div>`;
  }).join('');
}

/** One terminal's artifacts or questions: the fresh ones, then the rest folded under "older …". The artifacts' rules gear closes the last fresh artifact. */
function artifactLines(rows: ArtifactRow[], origin: string, query: string, listed: Listed, lastFresh = rows.filter((row) => row.fresh).pop()): string {
  const draw = (row: ArtifactRow, gear = false): string => (listed === 'questions' ? questionLine(query, row)
    : line(origin, query, row, gear && promptGear({ id: 'artifacts' }, query)));
  const older = rows.filter((row) => !row.fresh);
  return rows.filter((row) => row.fresh).map((row) => draw(row, row === lastFresh)).join('')
    + (older.length > 0 ? (`<details class="art-older" data-testid="${listed}-older">`
        + `<summary data-testid="${listed}-older-toggle">older ${listed} (${older.length})</summary>`
        + older.map((row) => draw(row)).join('')
      + `</details>`) : '');
}

/**
 * A terminals page's artifacts, by the element each is drawn in: under each
 * terminal's card (`term-arts-<session>`) the artifacts it attached, and after
 * the cards, in a column of their own (`term-arts-ended`), those of terminals that ended, by terminal.
 * Drawn with the page and handed again by its row's stream as they change.
 */
export function terminalArtifactBlocks({ byTerminal, ended }: TerminalArtifacts, origin: string, query: string): Record<string, string> {
  const blocks: Record<string, string> = {};
  for (const [session, rows] of Object.entries(byTerminal)) blocks[`term-arts-${session.replace(/\W/g, '')}`] = terminalBar(session, rows, origin, query);
  blocks['term-arts-ended'] = `<div class="term-arts-ended" id="term-arts-ended" data-testid="term-arts-ended">`
      + artifactGroups(ended.filter((row) => !isQuestion(row)), origin, query, 'artifacts')
      + artifactGroups(ended.filter(isQuestion), origin, query, 'questions')
    + `</div>`;
  return blocks;
}

/**
 * A checkout's row with what is attached to it — THE drawing of a checkout,
 * wherever it is: the Checkouts tab, a TODO in the tray, the foot of its
 * terminals page. `cellId`: the artifacts cell gets the id /api/live patches;
 * only the Checkouts tab asks for it, as a page holds an id once.
 */
export function checkoutWithArtifacts(item: DashItem, ctx: RowCtx, repoColor: string, artifacts: ArtifactRow[], origin: string, cellId = false): string {
  const addr = item._checkoutPath ?? '';
  const mine = artifacts.filter((row) => row.addr === addr);
  const id = cellId ? addr : undefined;
  return checkoutRow(item, ctx, repoColor, artifactsCell(mine, origin, ctx.query, id), questionsCell(mine, origin, ctx.query, id));
}

/** Close the frame AND drop the page in it: hidden, it would keep running. */
const CLOSE_FRAME = `$_artOpen = false; document.getElementById('art-modal').replaceChildren()`;

/** The frame as a page ships it: closed and empty, filled by the first click on an artifact. */
export function artifactFrameHost(): string {
  return (
    `<div id="art-host" data-testid="art-host" style="display:none" data-show="$_artOpen">`
      + `<div class="dlg-overlay" data-on:click="${attr(CLOSE_FRAME)}"></div>`
      + `<div id="art-modal" class="art-modal" data-testid="art-modal"></div>`
    + `</div>`
  );
}

/**
 * What a person reads an artifact as, in a tab of its own: an HTML artifact
 * and anything a browser shows well as it is, by its own path; Markdown as the
 * page that renders it (framePage), so a note reads like a document, not as
 * its source.
 */
function viewPath(artifact: Artifact): string {
  return frameKind(artifact.open) === 'markdown' ? `${FRAME_DIR}/${artifact.open}` : artifact.open;
}

/**
 * The page in the frame: an HTML artifact as it is, anything else (an image, a
 * text) on a small page of the artifacts server that shows it — either way a
 * page with the frame's scripts in it (framedHtml), on the artifacts origin.
 */
function frameSrc(origin: string, checkout: string, artifact: Artifact): string {
  return artifactUrl(origin, checkout, artifact.id, /\.html?$/i.test(artifact.open) ? artifact.open : `${FRAME_DIR}/${artifact.open}`);
}

/**
 * One artifact in the frame. While it is open, the activity its page reports
 * (a message from the activity script, at most every 30 s) goes to the server:
 * that is time spent on the checkout's work. Only messages from the artifacts
 * origin count, and opening the frame was itself counted by the request that
 * drew it.
 */
export function artifactFrame(row: ArtifactRow, origin: string, query: string): string {
  const { checkout, artifact } = row;
  const report = `evt.origin === ${JSON.stringify(origin)} && evt.data && evt.data.ghdActivity === true && @post('${href('/api/artifact-activity', { checkout, id: artifact.id }, query)}')`;
  return (
    `<div id="art-modal" class="art-modal" data-testid="art-modal" data-on:message__window="${attr(report)}">`
      + `<div class="art-frame-head">`
        // An answer is titled by its question, big and in colour: what the user asked, before what the agent said.
        + `<span class="art-frame-title${artifact.question ? ' art-frame-question' : ''}" data-testid="art-frame-title">${escapeHtml(artifact.question || artifact.title)}</span> ${versionChip(artifact)}`
        + `<a class="inline-action" data-testid="art-frame-tab" href="${artifactUrl(origin, checkout, artifact.id, viewPath(artifact))}" target="_blank" rel="noopener">open in new tab</a>`
        + closeCross('art-frame-close', CLOSE_FRAME)
      + `</div>`
      + `<iframe class="art-frame" data-testid="art-frame" src="${attr(frameSrc(origin, checkout, artifact))}"></iframe>`
    + `</div>`
  );
}

/** Where the artifacts server keeps the page that shows a non-HTML file: `<artifact>/__frame/<path of the file>`. */
export const FRAME_DIR = '__frame';

/**
 * Where the page in the frame was scrolled to, kept on the artifacts origin
 * (localStorage, by the page's path: one artifact, one version) and scrolled
 * back to once the page has loaded, images included: reopened, it shows the
 * place the user left. Opened on its own (not in a frame), it does nothing.
 * Written before ACTIVITY_SCRIPT, whose check reads that a scroll is no input.
 */
const SCROLL_SCRIPT = '<script>(function(){if(window.parent===window)return;var key="ghd-scroll:"+location.pathname,queued=false;'
  + 'addEventListener("load",function(){var y=Number(localStorage.getItem(key))||0;if(y)scrollTo(0,y);});'
  + 'addEventListener("scroll",function(){if(queued)return;queued=true;requestAnimationFrame(function(){queued=false;localStorage.setItem(key,String(Math.round(scrollY)));});},{passive:true});})();</script>';

/**
 * Sent to the dashboard page that holds the frame, at most every 30 s, on input
 * only a person makes: a pointer that moves or presses, the wheel, a key, a
 * touch. Not `scroll`, which a page can do by itself, and no timer: a screen
 * nobody touches reports nothing. Opened on its own (not in a frame), it does
 * nothing.
 *
 * It runs in the artifact's page, on the artifacts origin — not on the
 * dashboard, which only listens (artifactFrame). The dashboard origin's own
 * scripts stay the two in public/.
 */
const ACTIVITY_SCRIPT = '<script>(function(){if(window.parent===window)return;var last=0;function ping(){var now=Date.now();if(now-last<30000)return;last=now;window.parent.postMessage({ghdActivity:true},"*");}'
  + '["pointermove","pointerdown","wheel","keydown","touchstart"].forEach(function(type){addEventListener(type,ping,{capture:true,passive:true});});})();</script>';

/** What the artifacts server adds to every page it shows in the frame. */
const FRAME_SCRIPTS = SCROLL_SCRIPT + ACTIVITY_SCRIPT;

/** An HTML artifact as the artifacts server sends it: with the frame's scripts before its end. */
export function framedHtml(page: Buffer): Buffer {
  const text = page.toString('utf8');
  const end = text.toLowerCase().lastIndexOf('</body>');
  return Buffer.from(end < 0 ? text + FRAME_SCRIPTS : text.slice(0, end) + FRAME_SCRIPTS + text.slice(end));
}

/** How the frame's page shows a non-HTML file, by its type: Markdown rendered, text as text, an image as an image, the rest (a PDF, a video) as the browser embeds it. */
export function frameKind(file: string): 'markdown' | 'text' | 'image' | 'embed' {
  if (/\.(md|markdown)$/i.test(file)) return 'markdown';
  const mime = artifactMime(file);
  return mime.startsWith('image/') ? 'image' : mime.startsWith('text/') || mime === 'application/json' ? 'text' : 'embed';
}

/** The page that shows a non-HTML file in the frame. `src` is the file on the same origin; `text` its content, for a text or Markdown. */
export function framePage(file: string, src: string, text: string | null): string {
  const kind = frameKind(file);
  const shown = kind === 'markdown' ? `<article class="md">${markdown(text ?? '')}</article>`
    : kind === 'text' ? `<pre>${escapeHtml(text ?? '')}</pre>`
    : kind === 'image' ? `<img src="${attr(src)}" alt="${attr(file)}">`
      : `<embed src="${attr(src)}" style="width:100%;height:calc(100vh - 40px)">`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(file.split('/').pop()!)}</title>`
    + `<style>body{margin:0;padding:16px;background:#0d1117;color:#e6edf3;font:13px/1.5 ui-monospace,Menlo,monospace}img{max-width:100%}pre{margin:0;white-space:pre-wrap;word-break:break-word}`
    // Markdown reads as a document: proportional text in a column, code in mono.
    + `.md{max-width:860px;margin:0 auto;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.md h1,.md h2,.md h3{line-height:1.25;margin:1.4em 0 .5em}.md h1,.md h2{border-bottom:1px solid #30363d;padding-bottom:.3em}`
    + `.md a{color:#58a6ff}.md code{font:13px ui-monospace,Menlo,monospace;background:#161b22;padding:.1em .3em;border-radius:4px}.md pre{background:#161b22;padding:12px;border-radius:6px;overflow:auto}.md pre code{padding:0}`
    + `.md table{border-collapse:collapse}.md th,.md td{border:1px solid #30363d;padding:4px 10px}.md blockquote{margin:0;padding:0 1em;color:#8b949e;border-left:3px solid #30363d}</style>`
    + `</head><body>${shown}${FRAME_SCRIPTS}</body></html>`;
}

export const ARTIFACT_CSS = `
        .artifacts-col { width:14%;font-size:11px;vertical-align:top; }
        /* The Checkouts table has one column more than the others; the status gives it the room. */
        #tab-checkouts .status-col { width:25%; }
        .art-row { margin-bottom:3px; }
        .art-link { color:#58a6ff;text-decoration:none; }
        .art-link:hover { text-decoration:underline; }
        .art-copy, .art-hide { color:#8b949e;cursor:pointer; }
        .art-copy:hover, .art-hide:hover { color:#e6edf3; }
        /* Hide is a small cross, out of the text's way. */
        .art-hide { font-size:14px;line-height:1; }
        /* Hides a whole terminal's artifacts at once: red, as "terminate" is. */
        .art-clear, .art-clear:hover { color:#f85149;border-color:#f85149;background:#2d1517; }
        /* One group per terminal: a divider between groups, its artifacts set in under its name. */
        .art-group + .art-group { margin-top:6px;padding-top:6px;border-top:1px solid #30363d; }
        .art-term { color:#8b949e;font-weight:600;margin-bottom:3px;overflow-wrap:anywhere; }
        .art-group > .art-row, .art-group > .art-older { margin-left:12px; }
        .art-ended { font-weight:400;font-style:italic; }
        .art-link { overflow-wrap:anywhere; }
        .art-version { color:#58a6ff;border:1px solid #1f6feb;border-radius:10px;padding:0 6px;font-size:10px; }
        .art-version.superseded { color:#8b949e;border-color:#30363d; }
        .art-older summary { list-style:none;display:inline-block;cursor:pointer;color:#8b949e;border:1px solid #30363d;border-radius:4px;padding:0 6px; }
        .art-older summary:hover { color:#e6edf3;border-color:#8b949e; }
        .art-older summary::-webkit-details-marker { display:none; }
        .art-older[open] { opacity:.8; }
        .questions-col { width:16%;font-size:11px;vertical-align:top; }
        /* A question in bold, the start of its answer under it in grey, cut to three lines: the whole answer opens in the frame. */
        .q-row { margin-bottom:6px;display:flex;align-items:flex-start;gap:6px; }
        .q-open { flex:1;min-width:0;cursor:pointer;border-left:2px solid #a371f7;padding-left:6px; }
        .q-open:hover .q-text { text-decoration:underline; }
        .q-text { display:block;color:#d2a8ff;font-weight:600;overflow-wrap:anywhere; }
        .q-answer { display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;color:#8b949e;overflow-wrap:anywhere; }
        .md-mini p, .md-mini ul, .md-mini ol, .md-mini pre, .md-mini blockquote, .md-mini h1, .md-mini h2, .md-mini h3 { margin:0;font-size:inherit;font-weight:inherit;padding:0;border:0; }
        .md-mini code { background:#21262d;border-radius:3px;padding:0 3px; }
        .md-mini ul, .md-mini ol { padding-left:14px; }
        .q-tools { flex:none;color:#8b949e; }
        .md-mini a { color:#58a6ff; }

        .art-modal { position:fixed;top:3vh;left:2vw;right:2vw;bottom:3vh;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:10px;z-index:300;display:flex;flex-direction:column;gap:8px; }
        .art-modal:empty { display:none; }
        .art-frame-head { display:flex;align-items:center;gap:8px;font-size:12px;color:#c9d1d9; }
        .art-frame-title { flex:1;font-weight:600;color:#e6edf3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
        .art-frame-question { flex:0 1 auto;margin-right:auto;font-size:24px;line-height:1.3;white-space:normal;padding:4px 0;background:linear-gradient(90deg,#d2a8ff,#79c0ff,#7ee787);-webkit-background-clip:text;background-clip:text;color:transparent; }
        .art-frame { flex:1;min-height:0;width:100%;border:1px solid #30363d;border-radius:6px;background:#fff; }
        /* Stacked cells (the narrow page, the tray): the widths above come after ROW_CSS and would win over its own narrow rule. */
        @media (max-width: 900px) {
            .artifacts-col, #tab-checkouts .status-col { width:100%; }
            .artifacts-col:empty { display:none; }
            .questions-col { width:100%; }
            .questions-col:empty { display:none; }
        }`;
