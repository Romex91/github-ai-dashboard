// A checkout's artifacts: what the agents working there attached to it, as
// links in the Checkouts table.
//
// Every artifact is a LINK, opened in a tab of its own. It is not served by the
// dashboard's port but by the artifacts server one port up (server.ts), for two
// reasons that are the same reason — an agent wrote the page:
// - it is a real page there, so a report finds the images and styles that sit
//   next to it;
// - another port is another origin, so nothing it runs is part of this page.
import { escapeHtml } from '../lib/helpers.ts';
import { parseCloneAddr, type Artifact, type ArtifactRow, type DashItem } from '../../shared/types.ts';
import { attr, attrs, checkoutRow, promptGear, rowSlot, toHomePath, type RowCtx } from './row-render.ts';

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
 * clone address, base64url — it holds slashes), the artifact, then the path
 * inside the artifact's directory, as a path, so the page's relative links
 * resolve next to it.
 */
export function artifactUrl(origin: string, addr: string, id: string, path: string): string {
  return `${origin}/${Buffer.from(addr).toString('base64url')}/${encodeURIComponent(id)}/${path.split('/').map(encodeURIComponent).join('/')}`;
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
 * Where an artifact was attached from, from `~/` (with its host, on an ssh
 * host). A piped one was never a file anywhere else, so it is the kept copy.
 */
function sourcePath(addr: string, artifact: Artifact): string {
  if (artifact.source.startsWith('/')) return toHomePath(addr.slice(0, addr.length - parseCloneAddr(addr).path.length) + artifact.source);
  const piped = artifact.source === artifact.file && artifact.open.startsWith('file/');
  return toHomePath(piped ? addr.slice(0, addr.length - parseCloneAddr(addr).path.length) + artifact.path : `${addr}/${artifact.source}`);
}

/**
 * One artifact: a link that reads as the file's name, with its full path from
 * `~/`, its title and the state of the code it describes on hover. `gear`
 * closes the last fresh one: the rules the agents attached by.
 */
function line(origin: string, { addr, artifact }: ArtifactRow, gear: string | false = false): string {
  const state = `${sourcePath(addr, artifact)}\n${artifact.title}\n${artifact.created.replace('T', ' ').replace('Z', ' UTC')} · commit ${artifact.commit.slice(0, 8)} on ${artifact.branch}`
    + (artifact.changedFiles ? ` + ${artifact.changedFiles} uncommitted` : '');
  return (
    `<div class="art-row" data-testid="artifact">`
      + `<a class="art-link" data-testid="artifact-open" href="${artifactUrl(origin, addr, artifact.id, artifact.open)}" target="_blank" rel="noopener" title="${escapeHtml(state)}">${escapeHtml(artifact.source.split('/').pop()!)}</a>`
      + ` ${versionChip(artifact)}`
      + ` ${copyPath(artifact)}`
      + (gear || '')
    + `</div>`
  );
}

/**
 * A checkout's cell in the Checkouts table: its fresh artifacts as links, then
 * one grey button that unfolds everything superseded or from an earlier stretch of
 * work. Empty for a checkout nothing is attached to. `rows` are that
 * checkout's, newest first; `origin` is the artifacts server.
 *
 * With `addr` — the checkout — the cell has an id, so a page that is already
 * open can be handed it again when something is attached. The tray gives none:
 * a checkout may be on it twice, and its whole list is drawn again anyway.
 */
export function artifactsCell(rows: ArtifactRow[], origin: string, query: string, addr?: string): string {
  const older = rows.filter((row) => !row.fresh);
  const fresh = rows.filter((row) => row.fresh);
  return (
    `<td class="artifacts-col" data-testid="artifacts"${attrs((addr === undefined ? {} : { id: `artifacts-${rowSlot(addr)}` }))}>`
      + fresh.map((row, at) => line(origin, row, at === fresh.length - 1 && promptGear({ id: 'artifacts' }, query))).join('')
      + (older.length > 0 ? (`<details class="art-older" data-testid="artifacts-older">`
          + `<summary data-testid="artifacts-older-toggle">older artifacts (${older.length})</summary>`
          + older.map((row) => line(origin, row)).join('')
        + `</details>`) : '')
    + `</td>`
  );
}

/**
 * A checkout's row with what is attached to it — THE drawing of a checkout,
 * wherever it is: the Checkouts tab, a TODO in the tray, the foot of its
 * terminals page. `cellId`: the artifacts cell gets the id /api/live patches;
 * only the Checkouts tab asks for it, as a page holds an id once.
 */
export function checkoutWithArtifacts(item: DashItem, ctx: RowCtx, repoColor: string, artifacts: ArtifactRow[], origin: string, cellId = false): string {
  const addr = item._checkoutPath ?? '';
  return checkoutRow(item, ctx, repoColor, artifactsCell(artifacts.filter((row) => row.addr === addr), origin, ctx.query, cellId ? addr : undefined));
}

export const ARTIFACT_CSS = `
        .artifacts-col { width:14%;font-size:11px;vertical-align:top; }
        /* The Checkouts table has one column more than the others; the status gives it the room. */
        #tab-checkouts .status-col { width:25%; }
        .art-row { margin-bottom:3px; }
        .art-link { color:#58a6ff;text-decoration:none; }
        .art-link:hover { text-decoration:underline; }
        .art-copy { color:#8b949e;cursor:pointer;visibility:hidden; }
        .art-row:hover .art-copy { visibility:visible; }
        .art-copy:hover { color:#e6edf3; }
        .art-link { overflow-wrap:anywhere; }
        .art-version { color:#58a6ff;border:1px solid #1f6feb;border-radius:10px;padding:0 6px;font-size:10px; }
        .art-version.superseded { color:#8b949e;border-color:#30363d; }
        .art-older summary { list-style:none;display:inline-block;cursor:pointer;color:#8b949e;border:1px solid #30363d;border-radius:4px;padding:0 6px; }
        .art-older summary:hover { color:#e6edf3;border-color:#8b949e; }
        .art-older summary::-webkit-details-marker { display:none; }
        .art-older[open] { opacity:.8; }
        /* Stacked cells (the narrow page, the tray): the widths above come after ROW_CSS and would win over its own narrow rule. */
        @media (max-width: 900px) {
            .artifacts-col, #tab-checkouts .status-col { width:100%; }
            .artifacts-col:empty { display:none; }
        }`;
