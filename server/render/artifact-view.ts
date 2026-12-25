// A checkout's artifacts: what the agents working there attached to it, as
// links in the Checkouts table. A click opens one in place of the dashboard;
// the browser's Back comes back. No frame: the page is the artifact's own,
// with its own keys (Esc included). An answered question is the exception: the
// dashboard draws the answer itself, in a dialog Esc closes (answerDialog).
//
// Every artifact is a LINK to a page of the dashboard's own port (sendArtifact
// in server.ts), at its checkout's host name as its terminals are: a report
// finds the images and styles that sit next to it, and the terminals it shows
// in a frame are of its own origin, so they can copy text.
import { escapeHtml } from '../lib/helpers.ts';
import { markdown } from './markdown.ts';
import { parseCheckoutId, type Artifact, type ArtifactRow, type DashItem, type QuestionThread, type TerminalArtifacts } from '../../shared/types.ts';
import { attr, attrs, checkoutRow, closeCross, href, promptGear, rowSlot, toHomePath, type RowCtx } from './row-render.ts';

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon',
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm',
};

/** What an artifact's file is served as. Anything it does not know goes out as plain text. */
export function artifactMime(file: string): string {
  return MIME[file.split('.').pop()!.toLowerCase()] ?? 'text/plain; charset=utf-8';
}

/**
 * Where a file of an artifact is: the checkout (its
 * checkout id, `machine:path`, base64url — it holds slashes; the same on every
 * dashboard, so a local and a remote artifact are linked alike), the artifact, then the path
 * inside the artifact's directory, as a path, so the page's relative links
 * resolve next to it.
 */
export function artifactUrl(checkout: string, id: string, path: string): string {
  return `/${Buffer.from(checkout).toString('base64url')}/${encodeURIComponent(id)}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

/** `v3` on the newest of several versions, `v1 of 3` on a superseded one, nothing on an only one. */
function versionChip(artifact: Artifact): string {
  if (artifact.versions === 1) return '';
  const superseded = artifact.version < artifact.versions;
  return (
    `<span class="art-version${attr(superseded ? ' superseded' : '')}" data-testid="art-version"`
      + ` title="${attr(superseded ? 'A newer version of this artifact was attached since'
        // An answer's earlier versions are in its thread, not listed: a question has one line (isThread).
        : artifact.question ? `${artifact.versions} answers in this thread` : `${artifact.versions - 1} earlier version${artifact.versions === 2 ? '' : 's'} under older artifacts`)}">`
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
function line(query: string, { checkout, artifact, pending }: ArtifactRow, gear: string | false = false): string {
  const state = `${sourcePath(checkout, artifact)}\n${artifact.title}\n${artifact.created.replace('T', ' ').replace('Z', ' UTC')} · commit ${artifact.commit.slice(0, 8)} on ${artifact.branch}`
    + (artifact.changedFiles ? ` + ${artifact.changedFiles} uncommitted` : '');
  return (
    `<div class="art-row" data-testid="artifact">`
      // A plain link: a click opens it in place of the dashboard, with a modifier the browser does what it does with a link.
      + `<a class="art-link" data-testid="artifact-open" href="${artifactUrl(checkout, artifact.id, viewPath(artifact))}" title="${escapeHtml(state)}">`
        // Its name as attached: what it is versioned by, and what tells two reports apart (each built from a report.html).
        + `${escapeHtml(artifact.file)}</a>`
      + ` ${versionChip(artifact)}`
      + (pending ? ` <span class="art-pending" data-testid="art-pending" title="This agent is blocked by your decision">pending decision</span>` : '')
      + ` ${copyPath(artifact)}`
      // Seen it: off the list for good.
      // Gone from the page at the click; the server's redraw of the cell follows once the file is hidden on its machine.
      + ` <span class="art-hide" data-testid="art-hide" role="button" title="Hide this artifact: it is listed no more"`
        + ` data-on:click="${attr(`el.closest('.art-row').style.display = 'none'; @post('${href('/api/artifact-hide', { checkout, id: artifact.id }, query)}')`)}">×</span>`
      + (gear || '')
    + `</div>`
  );
}

/** An answer to the user's question (from the stop hook), not a file to look at: it has its own column and its own lines. */
const isQuestion = (row: ArtifactRow): boolean => !!row.artifact.question;
/** A question's line: its newest answer only. A click opens the whole thread, every answer and reply in it, so an older answer's line would open the same thread again. */
const isThread = (row: ArtifactRow): boolean => isQuestion(row) && row.artifact.version === row.artifact.versions;

/** A task's box opens under its line, where the mouse came in; above it at the window's foot. */
const TIP_OPEN = "const tip = el.lastElementChild, line = el.getBoundingClientRect(); tip.showPopover(); "
  + "tip.style.left = Math.max(8, Math.min(evt.clientX, innerWidth - tip.offsetWidth - 8)) + 'px'; "
  + "tip.style.top = (line.bottom + tip.offsetHeight < innerHeight ? line.bottom : Math.max(0, line.top - tip.offsetHeight)) + 'px'";
/** On the box itself, not in the page's styles: a terminals page left open across a restart gets new lines and keeps its old styles, which put the box anywhere (the user, 2026-12-25). */
const TIP_STYLE = 'position:fixed;inset:auto;margin:0;pointer-events:none;box-sizing:border-box;width:max-content;max-width:min(560px, 90vw);max-height:100vh;overflow:hidden;padding:10px 12px;border:1px solid #58a6ff;border-radius:6px;background:#161b22;color:#c9d1d9;font-weight:400;white-space:pre-wrap;overflow-wrap:anywhere';

/** What the box under the mouse shows of the message; a click shows all of it. */
const TIP_WORDS = 1000;

/** A task as its agent writes it: `Done: Sort the imports`. */
function taskStatus({ question: text, task: status, taskState: state }: Artifact): { mark: string; text: string; own: string } {
  return { mark: { pending: 'Pending:', done: 'Done:', cancelled: 'Cancelled:' }[state!], text, own: state !== 'pending' || /^not started$/i.test(status!) ? '' : `: ${status}` };
}

/** Something the user asked to be done, on one line, its state in front: a long one is cut. A click opens it with the message (taskDialog). Under the mouse: its whole name, and the user's message it was asked in, in a box of the page's own: the browser's tooltip did not show for the user (2026-12-25). A popover: no pane cuts it off. A status of the agent's own words stands after it. */
function taskLine(query: string, { checkout, artifact }: ArtifactRow): string {
  const { mark, text, own } = taskStatus(artifact), { taskWords: words = '' } = artifact;
  const open = href('/api/task', { checkout, terminal: artifact.terminalId, task: text, asked: artifact.created }, query);
  return `<div class="t-row${artifact.taskState === 'pending' ? '' : ' t-closed'}" role="button" data-testid="task" data-on:click="${attr(`el.lastElementChild.hidePopover(); @get('${open}')`)}" data-on:mouseenter="${attr(TIP_OPEN)}" data-on:mouseleave="el.lastElementChild.hidePopover()"><span class="qa-mark">${mark}</span> ${escapeHtml(text)}<span class="t-status">${escapeHtml(own)}</span>`
    + `<div data-testid="task-tip" popover="manual" style="${TIP_STYLE}"><b>${mark} ${escapeHtml(text + own)}</b>${words ? `\n\n${escapeHtml(words.length > TIP_WORDS ? `${words.slice(0, TIP_WORDS)}…` : words)}` : ''}</div></div>`;
}

/** A text of the user's or an agent's under its name, with a button that copies exactly it. */
function copiable(name: string, testid: string, text: string): string {
  return `<section class="t-part" data-testid="${testid}">`
    + `<div class="t-part-head">${escapeHtml(name)}<button class="dlg-btn" data-testid="${testid}-copy"`
      + ` data-on:click="navigator.clipboard.writeText(el.closest('.t-part').lastElementChild.textContent).then(() => { el.textContent = 'copied!'; setTimeout(() => el.textContent = 'copy', 1500) })">copy</button></div>`
    + `<div class="t-part-text">${escapeHtml(text)}</div>`
    + `</section>`;
}

/** A task in the page's dialog for answers: its status line as the agent wrote it, and the user's whole message it was asked in, each to copy. */
export function taskDialog({ artifact }: ArtifactRow): string {
  const { mark, text, own } = taskStatus(artifact);
  return `<div id="q-modal" class="q-modal" data-testid="q-modal">`
      + `<div class="q-modal-head">${closeCross('task-close', CLOSE_ANSWER)}</div>`
      + copiable('Status', 'task-status', `${mark} ${text}${own}`)
      + (artifact.taskWords ? copiable('Your message', 'task-words', artifact.taskWords) : `<p class="qa-empty" data-testid="task-no-words">No message of yours is kept for it: the agent listed it itself, or it is older than this feature.</p>`)
    + `</div>`;
}

/**
 * One answered question: the question, then the start of its answer as
 * Markdown, cut to a few lines. A click opens the whole answer in a dialog
 * of the page (answerDialog).
 */
function questionLine(query: string, row: ArtifactRow): string {
  const { checkout, artifact, terminated } = row;
  const waiting = `<span class="qa-wait" data-testid="question-waiting"><span class="qa-spinner"></span> waiting for the agent…</span>`;
  if (artifact.task !== undefined) return taskLine(query, row);
  // Just typed: there is no thread to open and nothing to hide yet.
  if (artifact.unanswered) {
    return `<div class="q-row" data-testid="question-asked"><div class="q-open q-asked">`
      + `<span class="q-text" data-testid="question-text" title="${escapeHtml(artifact.question)}"><span class="qa-mark">Q:</span> ${escapeHtml(artifact.question)}</span>${waiting}</div></div>`;
  }
  const when = `${artifact.created.replace('T', ' ').replace('Z', ' UTC')} · commit ${artifact.commit.slice(0, 8)} on ${artifact.branch}`;
  return (
    `<div class="q-row" data-testid="question">`
      // A div, not a link: the answer's Markdown may hold links of its own, and a link in a link breaks apart.
      + `<div class="q-open" role="button" data-testid="question-open" title="${escapeHtml(`Open the whole answer\n${when}`)}"`
        + ` data-on:click="${attr(`evt.target.closest('a') || @get('${href('/api/question', { checkout, id: artifact.id }, query)}')`)}">`
        + `<span class="q-text" data-testid="question-text"><span class="qa-mark">Q:</span> ${escapeHtml(artifact.question)}</span>`
        + `<span class="q-answer md-mini" data-testid="question-answer"><span class="qa-mark a-mark">A:</span> ${markdown(artifact.answerHead)}</span>`
        // The user replied to its newest answer: the agent's next answer is on its way. An older version's reply was answered.
        + (artifact.replied && !terminated && artifact.version === artifact.versions ? waiting : '')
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
export function questionsCell(rows: ArtifactRow[], query: string, addr?: string): string {
  return (
    `<td class="questions-col" data-testid="questions"${attrs((addr === undefined ? {} : { id: `questions-${rowSlot(addr)}` }))}>`
      + artifactGroups(rows.filter(isThread), query, 'questions')
    + `</td>`
  );
}

/**
 * The panel under one terminal, there from the start, empty or not: its
 * artifacts and its questions side by side, a grip between them. The height
 * its top grip set and the share the middle grip set (terminal-view.ts) hold
 * on every terminal's panel alike; none set, the stylesheet's.
 */
export function terminalBar(session: string, rows: ArtifactRow[], query: string): string {
  const files = rows.filter((row) => !isQuestion(row));
  const questions = rows.filter(isThread);
  const none = (what: string): string => `<div class="term-arts-none">No ${what} yet</div>`;
  return `<div class="term-arts" id="term-arts-${session.replace(/\W/g, '')}" data-testid="term-arts" data-style:height="$_artsH ? $_artsH + 'px' : ''" data-style:max-height="$_artsH ? '80%' : ''">`
      + `<div class="term-arts-files" data-testid="term-arts-files" data-style:flex-basis="$_artsW ? $_artsW + '%' : ''">${files.length ? artifactLines(files, query, 'artifacts') : none('artifacts')}</div>`
      + TERM_ARTS_SPLIT
      + `<div class="term-questions" data-testid="term-questions">${questions.length ? artifactLines(questions, query, 'questions') : none('questions')}</div>`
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
 * newest first.
 *
 * With `addr` — the checkout — the cell has an id, so a page that is already
 * open can be handed it again when something is attached. The tray gives none:
 * a checkout may be on it twice, and its whole list is drawn again anyway.
 */
export function artifactsCell(rows: ArtifactRow[], query: string, addr?: string): string {
  return (
    `<td class="artifacts-col" data-testid="artifacts"${attrs((addr === undefined ? {} : { id: `artifacts-${rowSlot(addr)}` }))}>`
      + artifactGroups(rows.filter((row) => !isQuestion(row)), query, 'artifacts')
    + `</td>`
  );
}

/** What a list holds: files attached, or answered questions. Each draws its own line and says "older …" of its own. */
type Listed = 'artifacts' | 'questions';

/** `rows` by the terminal they came from, in the order each terminal first shows up. */
function perTerminal(rows: ArtifactRow[]): ArtifactRow[][] {
  const groups = new Map<string, ArtifactRow[]>();
  for (const row of rows) groups.set(row.artifact.terminalId, [...(groups.get(row.artifact.terminalId) ?? []), row]);
  return [...groups.values()];
}

/** A group's heading: the terminal's name, and once it ended "(terminated)" with the one button that clears its artifacts and questions alike. */
function groupHead(group: ArtifactRow[], query: string): string {
  const { group: name, terminated, checkout, artifact } = group[0]!;
  // An ended terminal's artifacts go all at once: its work is over.
  const clear = ` <span class="inline-action art-clear" data-testid="art-clear-all" title="Clear every artifact and question of this ended terminal: they are listed no more"`
    + ` data-on:click="${attr(`@post('${href('/api/artifact-hide', { checkout, terminal: artifact.terminalId }, query)}')`)}">clear all</span>`;
  return `<div class="art-term" data-testid="art-term">${escapeHtml(name)}${terminated ? ` <span class="art-ended">(terminated)</span>${clear}` : ''}</div>`;
}

/** `rows` in one group per terminal, each headed by its name: the Artifacts and Questions cells. */
function artifactGroups(rows: ArtifactRow[], query: string, listed: Listed): string {
  // The gear closes the last fresh artifact: the rules the agents attached by.
  const lastFresh = rows.filter((row) => row.fresh).pop();
  return perTerminal(rows).map((group) => `<div class="art-group" data-testid="art-group">`
      + groupHead(group, query)
      + artifactLines(group, query, listed, lastFresh)
    + `</div>`).join('');
}

/** One terminal's artifacts or questions: the fresh ones, then the rest folded under "older …". The artifacts' rules gear closes the last fresh artifact. */
function artifactLines(rows: ArtifactRow[], query: string, listed: Listed, lastFresh = rows.filter((row) => row.fresh).pop()): string {
  const draw = (row: ArtifactRow, gear = false): string => (listed === 'questions' ? questionLine(query, row)
    : line(query, row, gear && promptGear({ id: 'artifacts' }, query)));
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
export function terminalArtifactBlocks({ byTerminal, ended }: TerminalArtifacts, query: string): Record<string, string> {
  const blocks: Record<string, string> = {};
  for (const [session, rows] of Object.entries(byTerminal)) blocks[`term-arts-${session.replace(/\W/g, '')}`] = terminalBar(session, rows, query);
  // One group per ended terminal, its name once: its artifacts, then its questions.
  blocks['term-arts-ended'] = `<div class="term-arts-ended" id="term-arts-ended" data-testid="term-arts-ended">`
      + perTerminal(ended).map((group) => `<div class="art-group" data-testid="art-group">`
          + groupHead(group, query)
          + artifactLines(group.filter((row) => !isQuestion(row)), query, 'artifacts')
          + artifactLines(group.filter(isThread), query, 'questions')
        + `</div>`).join('')
    + `</div>`;
  return blocks;
}

/**
 * A checkout's row with what is attached to it — THE drawing of a checkout,
 * wherever it is: the Checkouts tab, a TODO in the tray, the foot of its
 * terminals page. `cellId`: the artifacts cell gets the id /api/live patches;
 * only the Checkouts tab asks for it, as a page holds an id once.
 */
export function checkoutWithArtifacts(item: DashItem, ctx: RowCtx, repoColor: string, artifacts: ArtifactRow[], cellId = false): string {
  const addr = item._checkoutPath ?? '';
  const mine = artifacts.filter((row) => row.addr === addr);
  const id = cellId ? addr : undefined;
  return checkoutRow(item, ctx, repoColor, artifactsCell(mine, ctx.query, id), questionsCell(mine, ctx.query, id));
}

/**
 * What a person reads an artifact as: an HTML artifact
 * and anything a browser shows well as it is, by its own path; Markdown as the
 * page that renders it (framePage), so a note reads like a document, not as
 * its source.
 */
function viewPath(artifact: Artifact): string {
  return frameKind(artifact.open) === 'markdown' ? `${FRAME_DIR}/${artifact.open}` : artifact.open;
}

/** Where the page is that shows a non-HTML file: `<artifact>/__frame/<path of the file>`. */
export const FRAME_DIR = '__frame';

/**
 * `/<checkout>/__terminals`: where a report's "Terminals" button goes
 * (skills/github-ai-dashboard-superpowers/assets/report.html spells it too). Sent on to the checkout's terminals page.
 */
export const TERMINALS_LINK = '__terminals';

/** How a non-HTML file is shown (framePage), by its type: Markdown rendered, text as text, an image as an image, the rest (a PDF, a video) as the browser embeds it. */
export function frameKind(file: string): 'markdown' | 'text' | 'image' | 'embed' {
  if (/\.(md|markdown)$/i.test(file)) return 'markdown';
  const mime = artifactMime(file);
  return mime.startsWith('image/') ? 'image' : mime.startsWith('text/') || mime === 'application/json' ? 'text' : 'embed';
}

/**
 * The page that shows a non-HTML file: Markdown and text rendered. `src` is the file on the
 * same origin; `text` its content, for a text or Markdown.
 */
export function framePage(file: string, src: string, text: string | null): string {
  const kind = frameKind(file);
  const shown = kind === 'markdown' ? `<article class="md">${markdown(text ?? '')}</article>`
    : kind === 'text' ? `<pre>${escapeHtml(text ?? '')}</pre>`
    : kind === 'image' ? `<img src="${attr(src)}" alt="${attr(file)}">`
      : `<embed src="${attr(src)}" style="width:100%;height:calc(100vh - 40px)">`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(file.split('/').pop()!)}</title>`
    + `<style>body{margin:0;padding:16px;background:#0d1117;color:#e6edf3;font:13px/1.5 ui-monospace,Menlo,monospace}img{max-width:100%}pre{margin:0;white-space:pre-wrap;word-break:break-word}`
    + `${MARKDOWN_CSS}</style>`
    + `</head><body>${shown}</body></html>`;
}

/** Markdown read as a document: proportional text in a column, code in mono. The Markdown page and the answer dialog alike. */
const MARKDOWN_CSS = `.md{max-width:860px;margin:0 auto;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.md h1,.md h2,.md h3{line-height:1.25;margin:1.4em 0 .5em}.md h1,.md h2{border-bottom:1px solid #30363d;padding-bottom:.3em}`
  + `.md a{color:#58a6ff}.md code{font:13px ui-monospace,Menlo,monospace;background:#21262d;padding:.1em .3em;border-radius:4px}.md pre{background:#21262d;padding:12px;border-radius:6px;overflow:auto}.md pre code{padding:0}`
  + `.md table{border-collapse:collapse}.md th,.md td{border:1px solid #30363d;padding:4px 10px}.md blockquote{margin:0;padding:0 1em;color:#8b949e;border-left:3px solid #30363d}`;

/** Close the answer AND drop it from the page. */
const CLOSE_ANSWER = `$_qOpen = false; document.getElementById('q-modal').replaceChildren()`;

/** The answer dialog as a page ships it: closed and empty, filled by the first click on a question. */
export function answerDialogHost(): string {
  return (
    `<div id="q-host" data-testid="q-host" style="display:none" data-show="$_qOpen">`
      + `<div class="dlg-overlay q-overlay" data-testid="q-overlay" data-on:click="${attr(CLOSE_ANSWER)}"></div>`
      + `<div id="q-modal" class="q-modal" data-testid="q-modal"></div>`
    + `</div>`
  );
}

/**
 * A question the user asked, as a thread: each answer and each reply of the
 * user's, oldest first, then a box to reply in. Drawn by the dashboard itself:
 * Markdown, every piece of HTML in it escaped (markdown.ts). The reply goes to
 * the agent that answered (`replyTo`), and the thread comes back with it. Its
 * cross is a dialog's cross, so Esc closes it (ESC_CLOSES).
 */
export function answerDialog(thread: QuestionThread, query: string, live: boolean): string {
  const { row: { checkout, artifact }, posts } = thread;
  return (
    `<div id="q-modal" class="q-modal" data-testid="q-modal">`
      + `<div class="q-modal-head">${versionChip(artifact)}${closeCross('question-close', CLOSE_ANSWER)}</div>`
      + threadView(artifact.question, posts, thread.row.terminated ? null : {
        send: `@post('${href('/api/question-reply', { checkout, id: artifact.id }, query)}', {filterSignals: {include: /^_qReply$/, exclude: /^$/}})`,
        signal: '_qReply', hint: 'Reply: the agent that answered must answer it',
      }, '', threadId(thread.row), live ? threadLive(thread, query) : '')
    + `</div>`
  );
}

/** The stream a waiting thread holds open: it brings the thread with the agent's answer, on every page the dialog opens on. */
const threadLive = ({ row: { checkout, artifact } }: QuestionThread, query: string): string =>
  `@get('${href('/api/question-live', { checkout, id: artifact.id }, query)}', {requestCancellation: 'cleanup', retryMaxCount: Infinity})`;

/** A question's thread, the same id for all its answers: what its stream draws again when the next answer comes. */
const threadId = ({ addr, artifact }: ArtifactRow): string => `qa-thread-${rowSlot(`${addr}\n${artifact.terminalId}\n${artifact.question}`)}`;

/** A question's thread without its reply box, for an open dialog of it: a new answer is in, and the spinner goes. */
export function threadPatch(thread: QuestionThread, query: string): string {
  return threadView(thread.row.artifact.question, thread.posts, null, '', threadId(thread.row), threadLive(thread, query));
}

/** Where a thread's box sends what is typed: `send` is the request (it reads `signal`), run only when something was typed. */
export interface ThreadReply { send: string; signal: string; hint: string }

/**
 * A conversation with an agent: the question (when there is one), each post
 * oldest first, Markdown drawn by the dashboard (markdown.ts), then a box to
 * write in. The ONE view of it: a question's dialog, and a decision report's
 * "Chat about it" (reportChatPage). Keyed as Claude Code's prompt: Enter
 * sends; Shift+Enter, Alt+Enter, or Enter after a \ at the end (which it
 * replaces) is a new line. No box when nothing can be sent. `live` runs
 * for as long as the thread shows that it waits for the agent. `newestFirst`:
 * the box on top, the last thing said right under it. `soon`: the agent is
 * about to answer, a pick without words too: the thread waits, and says for how long.
 */
export function threadView(question: string | null, posts: QuestionThread['posts'], reply: ThreadReply | null, empty = '', id = '', live = '', newestFirst = false, soon = false): string {
  const send = reply && `$${reply.signal}.trim() && ${reply.send}`;
  const shown = newestFirst ? posts.toReversed() : posts;
  const said = posts.length ? shown.map((post) =>
      `<div class="qa-a qa-${post.who}" data-testid="question-post">`
        + `<span class="qa-tag" title="${attr(new Date(post.at).toLocaleString())}">${post.who === 'agent' ? 'A:' : '↳ You:'}</span>`
        + `<div>${post.version ? `<div class="qa-version">version ${post.version}</div>` : ''}${markdown(post.text)}</div>`
      + `</div>`).join('') : empty && `<p class="qa-empty">${escapeHtml(empty)}</p>`;
  // The user spoke last: the agent has not answered yet, and the thread says it is waiting.
  const waiting = soon || posts.some(post => post.pending === true) ? `<div class="qa-wait" data-testid="question-waiting"${live ? ` data-init="${attr(live)}"` : ''}><span class="qa-spinner"></span> ${soon ? 'Waiting for the agent. It should take a few seconds.' : 'Waiting for the agent…'}</div>` : '';
  const thread = `<article class="md qa" data-testid="question-whole"${id ? ` id="${id}"` : ''}>`
    + (question ? `<div class="qa-q"><span class="qa-tag">Q:</span>${escapeHtml(question)}</div>` : '')
    + (newestFirst ? waiting + said : said + waiting)
    + `</article>`;
  const box = reply && send ? `<div class="qa-reply">`
    + `<textarea data-testid="question-reply" rows="3" placeholder="${attr(reply.hint)}" data-bind:${reply.signal.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`
      + ` data-on:keydown="${attr(`evt.key === 'Enter' && !evt.shiftKey && !evt.altKey && !evt.isComposing && (evt.preventDefault(), el.value[el.selectionStart - 1] === '\\\\'`
        + ` ? (el.setRangeText('\\n', el.selectionStart - 1, el.selectionStart, 'end'), el.dispatchEvent(new Event('input'))) : (${send}))`)}"></textarea>`
    + `<button data-testid="question-send" title="Enter" data-on:click="${attr(send)}">Send ⏎</button>`
    + `</div>`
    // The keys stay in sight while something is typed: a hint inside the box would go with the first letter.
    + `<div class="qa-keys" data-testid="question-keys">⏎ send · Shift+⏎ new line</div>` : '';
  return newestFirst ? box + thread : thread + box;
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
        .art-pending { color:#f85149;background:#3d0b0b;border:1px solid #da3633;border-radius:10px;padding:0 6px;font-size:10px; }
        .art-older summary { list-style:none;display:inline-block;cursor:pointer;color:#8b949e;border:1px solid #30363d;border-radius:4px;padding:0 6px; }
        .art-older summary:hover { color:#e6edf3;border-color:#8b949e; }
        .art-older summary::-webkit-details-marker { display:none; }
        .art-older[open] { opacity:.8; }
        /* Chrome's find-in-page searches a closed <details> and opens it on a match; display:none keeps the older ones out of the search. */
        .art-older:not([open]) > :not(summary) { display:none; }
        .questions-col { width:16%;font-size:11px;vertical-align:top; }
        /* Among the questions, by time: its state stands under their letters. One line, never broken (the user, 2026-12-24). */
        .t-row { margin-bottom:6px;padding-left:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#e3b341;font-weight:600;cursor:pointer; }
        .t-row:hover { text-decoration:underline; } .t-row > * { text-decoration:none; }
        .t-part + .t-part { margin-top:18px; } .t-part-head { display:flex;align-items:center;gap:10px;margin-bottom:6px;color:#8b949e;font-size:12px; }
        .t-part-text { padding:10px 12px;border:1px solid #30363d;border-radius:6px;background:#0d1117;font-size:14px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere; }
        .t-closed { color:#8b949e; } .t-status { color:#8b949e;font-weight:400; }
        .a-mark + p { display:inline; }
        /* A question in bold, the start of its answer under it in grey, cut to three lines: a click opens the whole answer in a dialog. */
        .q-row { margin-bottom:6px;display:flex;align-items:flex-start;gap:6px; }
        .q-open { flex:1;min-width:0;cursor:pointer;border-left:2px solid #a371f7;padding-left:6px; }
        .q-open:not(.q-asked):hover .q-text { text-decoration:underline; }
        /* The whole message until the model found the questions in it: a long paste is cut. */
        .q-asked { cursor:default; }
        .q-asked .q-text { display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden; }
        .q-text { display:block;color:#d2a8ff;font-weight:600;overflow-wrap:anywhere; }
        .q-answer { display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;color:#8b949e;overflow-wrap:anywhere; }
        .md-mini p, .md-mini ul, .md-mini ol, .md-mini pre, .md-mini blockquote, .md-mini h1, .md-mini h2, .md-mini h3 { margin:0;font-size:inherit;font-weight:inherit;padding:0;border:0; }
        .md-mini code { background:#21262d;border-radius:3px;padding:0 3px; }
        .md-mini ul, .md-mini ol { padding-left:14px; }
        .q-tools { flex:none;color:#8b949e; }
        .md-mini a { color:#58a6ff; }
        /* The whole answer: a dialog over the page, the question in purple, each part led by its letter. */
        /* Above the terminal window (z-index 300), which an answer opens from: a click beside the answer lands on this overlay and closes it. */
        .q-overlay { z-index:310; }
        .q-modal { position:fixed;top:5vh;left:50%;transform:translateX(-50%);width:min(940px,94vw);max-height:90vh;overflow:auto;box-sizing:border-box;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:10px 20px 20px;z-index:311;color:#e6edf3; }
        .q-modal:empty { display:none; }
        .q-modal-head { display:flex;justify-content:flex-end;align-items:center;gap:8px; }
        ${MARKDOWN_CSS}
        /* The page's own headings fold sections and its table heads shout: not inside an answer. */
        .q-modal .md h1, .q-modal .md h2, .q-modal .md h3 { color:#e6edf3;cursor:auto;user-select:text; }
        .q-modal .md h2::before { content:none; }
        .q-modal .md h1 { font-size:22px; } .q-modal .md h2 { font-size:18px; } .q-modal .md h3 { font-size:15px; }
        .q-modal .md th { font-size:inherit;color:#e6edf3;text-transform:none; }
        .qa-q, .qa-a { display:flex;gap:12px; }
        .qa-q { font-size:20px;font-weight:600;color:#d2a8ff;padding-bottom:12px;margin-bottom:12px;border-bottom:1px solid #30363d; }
        .qa-tag { flex:none;width:28px;font-weight:700;color:#d2a8ff; }
        .qa-a > div { min-width:0; }
        .qa-a > div > :first-child { margin-top:0; }
        .qa-a + .qa-a { margin-top:14px;padding-top:14px;border-top:1px solid #21262d; }
        .qa-user .qa-tag { width:auto;min-width:28px;color:#7ee787; }
        /* The user's reply, drawn as one: under the answer it replies to, set in, with a bar. */
        .qa-a.qa-user { margin-left:40px;padding:8px 12px;border:0;border-left:3px solid #3fb950;border-radius:0 6px 6px 0;background:#0d1117; }
        .qa-a.qa-user + .qa-a, .qa-a + .qa-a.qa-user { border-top:0; }
        .qa-a + .qa-a.qa-user { margin-top:10px; }
        .qa-reply { display:flex;gap:8px;align-items:flex-end;margin-top:16px; }
        .qa-version { color:#8b949e;font-size:12px; }
        .qa-keys { margin-top:4px;color:#8b949e;font-size:12px; }
        .qa-empty { color:#8b949e; }
        .qa-wait { display:flex;align-items:center;gap:8px;margin-top:14px;padding-left:40px;color:#8b949e;font-size:13px; }
        .qa-spinner { width:12px;height:12px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:qa-spin 0.7s linear infinite; }
        @keyframes qa-spin { to { transform: rotate(360deg); } }
        .q-open .qa-wait { display:flex;padding-left:0;margin-top:3px;font-size:11px;gap:6px; }
        .q-open .qa-spinner { width:9px;height:9px;border-width:1.5px; }
        /* Grows with what is typed, from three lines: no scroll bar inside, no resize handle (the user, 2026-12-16). */
        .qa-reply textarea { flex:1;box-sizing:border-box;background:#0d1117;color:#e6edf3;border:1px solid #30363d;border-radius:6px;padding:8px;font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;field-sizing:content;min-height:calc(3lh + 18px);resize:none;overflow:hidden; }
        .qa-reply button { background:#238636;color:#fff;border:0;border-radius:6px;padding:7px 14px;cursor:pointer; }
        /* Stacked cells (the narrow page, the tray): the widths above come after ROW_CSS and would win over its own narrow rule. */
        @media (max-width: 900px) {
            .artifacts-col, #tab-checkouts .status-col { width:100%; }
            .artifacts-col:empty { display:none; }
            .questions-col { width:100%; }
            .questions-col:empty { display:none; }
        }`;
