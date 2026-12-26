// The prompt dialog: what ONE agent is told, opened by the gear next to that
// agent's output — a row's status, a terminal's name, the tray's TODO.
//
// A document editor in miniature, inside the prompt it is part of. The fixed
// text the agent is sent before and after is drawn as it is, read-only, once
// "show built-in prompt" is clicked (`$_promptFixed`, remembered by the browser);
// between them the textarea holds a draft. Save adds a version; the history lists every
// version, newest first, and a click on one loads its text into the editor —
// where saving it restores it, as a NEW version. Nothing is ever overwritten.
//
// The draft lives in the page: `$_prompt.<id>`, underscore-prefixed so it is
// NOT uploaded with every other request the page makes, and named explicitly
// in the one request that saves it.
import { escapeHtml } from '../lib/helpers.ts';
import type { PromptDoc, PromptPart, PromptVersion } from '../../shared/types.ts';
import { attr, closeCross, dayAndTime, href, modelPicker, type PromptAt } from './row-render.ts';
import { BAD_CSS } from './bad-output-view.ts';
import { markdown } from './markdown.ts';

/**
 * The draft as markdown renders it, next to the textarea. The server renders
 * it: typing posts the draft (debounced) to /api/prompt-preview, which patches
 * this element; loading a version from the history patches it too.
 */
export function promptPreview(id: string, text: string): string {
  return `<div id="prompt-preview-${attr(id)}" class="prompt-preview" data-testid="prompt-preview"`
    + ` data-on:scroll="${attr(scrollAlong('el.parentElement.previousElementSibling'))}">${markdown(text)}</div>`;
}

/**
 * A `data-on:scroll` expression that scrolls `other` to the same share of its
 * height as `el`: the textarea and its preview scroll together. Each sets the
 * other only when it is off by more than a pixel, so the two settle instead of
 * bouncing.
 */
function scrollAlong(other: string): string {
  return `(${other}).scrollTop = Math.abs((${other}).scrollTop - ((${other}).scrollHeight - (${other}).clientHeight) * el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight)) > 1`
    + ` ? ((${other}).scrollHeight - (${other}).clientHeight) * el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight) : (${other}).scrollTop`;
}

/** The dialog as a page ships it: closed and empty, filled by the first click on a gear. */
export function promptHost(): string {
  return (
    `<div id="prompt-host" data-testid="prompt-host" style="display:none" data-show="$_promptOpen">`
      + `<div class="prompt-overlay" data-testid="prompt-overlay" data-on:click="$_promptOpen = false"></div>`
      + `<div id="prompt-modal" class="prompt-modal" data-testid="prompt-modal"></div>`
    + `</div>`
  );
}

function versionLine(doc: PromptDoc, version: PromptVersion, newest: number, query: string): string {
  const name = version.n === 0 ? 'Built-in' : `Version ${version.n}`;
  const notes = [
    version.at === null ? '' : dayAndTime(version.at),
    version.restoredFrom === null ? '' : `restored from ${version.restoredFrom === 0 ? 'the built-in' : `version ${version.restoredFrom}`}`,
  ].filter(Boolean).join(' · ');
  return (
    `<li data-testid="prompt-version" data-class:viewing="$_promptViewing.${attr(doc.id)} === ${version.n}"`
      + ` data-on:click="@get('${href('/api/prompt-version', { id: doc.id, n: version.n }, query)}')">`
      + `<span class="prompt-version-name">${name}</span>${version.n === newest ? ` <span class="prompt-in-use">in use</span>` : ''}`
      + (notes ? `<div class="prompt-version-note">${escapeHtml(notes)}</div>` : '')
    + `</li>`
  );
}

/** One prompt's history, under one id: a save patches it in place. */
export function promptMeta(doc: PromptDoc, query: string): string {
  const newest = doc.versions.at(-1)!.n;
  return (
    `<div class="prompt-meta" id="prompt-meta-${attr(doc.id)}">`
      + `<h3>Version history</h3>`
      + `<p class="prompt-note" data-show="$_promptViewing.${attr(doc.id)} !== ${newest}" style="display:none">This is an older version. Save to restore it.</p>`
      + `<ol class="prompt-history" data-testid="prompt-history">`
        + [...doc.versions].reverse().map((version) => versionLine(doc, version, newest, query)).join('')
      + `</ol>`
    + `</div>`
  );
}

/** A stretch of the prompt nobody can edit, as the agent reads it. Nothing when the prompt has none on that side. */
function fixed(parts: PromptPart[], side: 'before' | 'after', paint: () => number): string {
  if (!parts.some((part) => part.text.trim())) return '';
  const last = parts.length - 1;
  const body = parts.map((part, at) => {
    // The blank lines at either end are the gap to the editor, which the layout already draws.
    const text = escapeHtml(part.text.replace(at === 0 ? /^\n+/ : /^$/, '').replace(at === last ? /\n+$/ : /^$/, ''));
    return part.data
      ? `<span class="prompt-data prompt-data-${paint()}${attr(text.includes('\n') ? ' prompt-data-block' : '')}" data-testid="prompt-data">${text}</span>`
      : text;
  });
  return `<pre class="prompt-fixed" data-testid="prompt-${attr(side)}" title="Fixed: this part is not editable" style="display:none" data-show="$_promptFixed">${body.join('')}</pre>`;
}

/**
 * The dialog for one prompt, top to bottom the prompt as it is sent: fixed
 * text, the editor, fixed text. Patched in by id.
 */
/** How long each text this status's AI writes may be. A change saves at once and judges again; the AI is asked to retry, never cut. */
function limitField(doc: PromptDoc, query: string): string {
  return (
    ` <label class="prompt-model" title="A hard limit: an answer over it is sent back to the AI to write again, never cut.">Max characters: <input type="number" min="40" max="2000" step="10" data-testid="prompt-limit" value="${doc.limit}"`
      + ` data-on:change="@post('${attr(href('/api/prompt-limit', { id: doc.id }, query))}&limit=' + el.value)"></label>`
  );
}

export function promptDialog(doc: PromptDoc, at: PromptAt, query: string): string {
  // One colour per piece of data, in the order the prompt carries them.
  let piece = 0;
  const paint = (): number => piece++ % DATA_COLOURS.length;
  const hasData = [...doc.before, ...doc.after].some((part) => part.data);
  // The built-in part stays folded until asked for: the dialog opens on the text that can be edited.
  const hasFixed = Boolean(doc.format) || [...doc.before, ...doc.after].some((part) => part.text.trim());
  const placeholders = doc.placeholders.length > 0
    && ` Placeholders: ${doc.placeholders.map((name) => `<code>${`{${name}}`}</code>`).join(', ')}.`;
  const sameRun = doc.sameRun.map((other) =>
    `<span class="prompt-link" data-testid="prompt-same-run" title="Sent in the same prompt; shown here as fixed text" data-on:click="@get('${href('/api/prompt-editor', { id: other.id, ...at }, query)}')">edit: ${escapeHtml(other.title)}</span>`).join(' ');
  // Only this editor's draft goes up. Both patterns are spelled out because the
  // default exclude drops every _-prefixed signal, this one included.
  const only = `{filterSignals: {include: /^_prompt\\.${doc.id}$/, exclude: /^$/}}`;
  return (
    `<div id="prompt-modal" class="prompt-modal" data-testid="prompt-modal">`
      + `<div class="prompt-head">`
        + `<span class="prompt-title" data-testid="prompt-title">${escapeHtml(doc.title)}</span>`
        + sameRun
        + (hasFixed ? (`<span class="prompt-link" data-testid="prompt-fixed-toggle" title="The part of the prompt that is not editable: what the agent is sent before and after your text"`
            + ` data-on:click="$_promptFixed = !$_promptFixed; localStorage.setItem('promptFixed', $_promptFixed)"`
            + ` data-text="$_promptFixed ? 'hide built-in prompt' : 'show built-in prompt'">show built-in prompt</span>`) : '')
        + closeCross('prompt-close', '$_promptOpen = false')
      + `</div>`
      + `<p class="prompt-used-by">`
        + `${doc.model ? `${doc.model} — ` : ''}${escapeHtml(doc.usedBy)}.${placeholders || ''}`
        + doc.models.map((pick) => modelPicker(pick, query)).join('')
        + (doc.limit ? limitField(doc, query) : '')
        + (hasFixed ? (`<span data-show="$_promptFixed" style="display:none"> Grey text is sent with it and is fixed${!hasData ? '.' : doc.filled ? '; the coloured parts are the data of the line this gear is on.' : `; the coloured <code>‹…›</code> lines stand for the data of the row being judged.`}`
            + `</span>`) : '')
      + `</p>`
      + `<div class="prompt-body">`
        + `<div class="prompt-draft" data-testid="prompt-draft">`
          + fixed(doc.before, 'before', paint)
          + `<div class="prompt-edit">`
            + `<textarea spellcheck="false" data-testid="prompt-text" data-bind="_prompt.${attr(doc.id)}"`
              + ` data-on:scroll="${attr(scrollAlong('el.nextElementSibling.firstElementChild'))}"`
              + ` data-on:input__debounce.300ms="@post('${href('/api/prompt-preview', { id: doc.id }, query)}', ${attr(only)})">\n${escapeHtml(doc.versions.at(-1)!.text)}</textarea>`
            + `<div class="prompt-preview-box" title="The draft, as markdown renders it">${promptPreview(doc.id, doc.versions.at(-1)!.text)}</div>`
          + `</div>`
          + fixed(doc.after, 'after', paint)
          + (doc.format ? `<pre class="prompt-fixed prompt-format" data-testid="prompt-format" title="Fixed: enforced outside the prompt" style="display:none" data-show="$_promptFixed">${escapeHtml(doc.format)}</pre>` : '')
        + `</div>`
        + promptMeta(doc, query)
      + `</div>`
      + `<div class="prompt-foot">`
        + `<button class="prompt-save" data-testid="prompt-save"`
          + ` data-indicator="_promptSaving" data-attr:disabled="$_promptSaving"`
          + ` data-on:click="@post('${href('/api/prompt', { id: doc.id }, query)}', ${attr(only)})">`
          + `<span data-show="!$_promptSaving">Save as new version</span>`
          + `<span data-show="$_promptSaving" style="display:none">Saving…</span>`
        + `</button>`
        + `<span class="prompt-used-by" data-testid="prompt-on-save">${escapeHtml(doc.onSave)}</span>`
        + (doc.asDefault ? `<span class="prompt-dev" data-testid="prompt-as-default" title="Development mode: data/dev.json has promptsAsDefaults on">DEV: saving also makes it the built-in text in server/data/prompts.ts</span>` : '')
        // Saves the built-in text as a new version: the history stays whole.
        + `<button class="prompt-reset" data-testid="prompt-reset" title="Save the built-in text as a new version. Earlier versions stay in the history."`
          + ` data-indicator="_promptSaving" data-attr:disabled="$_promptSaving"`
          + ` data-on:click="@post('${href('/api/prompt-reset', { id: doc.id }, query)}', {filterSignals: {include: /^$/}})">Reset to default</button>`
      + `</div>`
    + `</div>`
  );
}

/** Each piece of data in a prompt gets the next one. */
const DATA_COLOURS = ['#79c0ff', '#d2a8ff', '#7ee787', '#ffa657', '#ff7b72', '#e3b341'];

export const PROMPT_CSS = `
        .prompt-overlay { position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:390; }
        .prompt-link { cursor:pointer;color:#58a6ff;font-size:11px;border:1px solid #30363d;border-radius:4px;padding:1px 8px;white-space:nowrap; }
        .prompt-link:hover { border-color:#58a6ff; }
        /* 90% of the screen's width, nearly all its height. */
        .prompt-modal { position:fixed;inset:2vh 5vw;width:auto;height:auto;overflow-y:auto;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:12px;z-index:400;display:flex;flex-direction:column;gap:8px;font-size:12px;color:#c9d1d9; }
        .prompt-modal:empty { display:none; }
        .prompt-head { display:flex;align-items:center;gap:8px; }
        .prompt-title { flex:1;font-size:15px;font-weight:600;color:#e6edf3; }
        .prompt-used-by { color:#8b949e;font-size:12px;margin:0; }
        .prompt-dev { color:#d29922;font-size:12px;font-weight:600; }
        .prompt-used-by code { color:#c9d1d9; }
        .prompt-model { margin-left:8px;white-space:nowrap; }
        .prompt-model input { width:64px;font:inherit;color:#e6edf3;background:#0d1117;border:1px solid #30363d;border-radius:4px;padding:1px 4px; }
        .prompt-model select { font:inherit;color:#e6edf3;background:#0d1117;border:1px solid #30363d;border-radius:4px;padding:1px 4px; }
        /* The whole screen: the draft and its preview take every pixel the history beside them does not. */
        .prompt-body { flex:1;min-height:0;display:flex;gap:12px; }
        .prompt-draft { flex:1 1 auto;min-width:0;min-height:0;display:flex;flex-direction:column;gap:6px;overflow-y:auto; }
        .prompt-fixed { margin:0;padding:8px 10px;max-height:38vh;overflow-y:auto;flex:none;white-space:pre-wrap;word-break:break-word;color:#8b949e;background:#0d1117;border:1px dashed #30363d;border-radius:6px;font:12px/1.5 'JetBrains Mono', ui-monospace, monospace;cursor:not-allowed; }
        .prompt-data-block { border-left:2px solid currentColor;padding-left:6px;margin-left:-8px;display:inline-block;max-width:100%;vertical-align:top; }
${DATA_COLOURS.map((colour, n) => `        .prompt-data-${n} { color:${colour}; }`).join('\n')}
        .prompt-draft textarea { width:100%;box-sizing:border-box;height:100%;min-height:0;resize:none;background:#0d1117;color:#e6edf3;border:1px solid #58a6ff;border-radius:6px;padding:10px;font:12px/1.5 'JetBrains Mono', ui-monospace, monospace; }
        .prompt-draft textarea:focus { outline:none;box-shadow:0 0 0 2px #1f6feb55; }
        /* Side by side; the preview is as tall as the textarea (which the user resizes) and scrolls inside it. */
        .prompt-edit { flex:1 0 max(320px, 45vh);display:grid;grid-template-columns:1fr 1fr;gap:8px; }
        .prompt-preview-box { position:relative;min-height:0; }
        .prompt-preview { position:absolute;inset:0;overflow-y:auto;padding:4px 12px;background:#0d1117;border:1px solid #30363d;border-radius:6px;color:#c9d1d9;font-size:13px;line-height:1.5; }
        .prompt-preview h1, .prompt-preview h2, .prompt-preview h3 { color:#e6edf3;margin:10px 0 6px;border-bottom:1px solid #21262d;padding-bottom:2px; }
        /* The dashboard's section headings fold, and say so with an arrow: a heading in a prompt does not. */
        .prompt-preview h2 { cursor:auto;user-select:text; } .prompt-preview h2::before { content:none; }
        .prompt-preview h1 { font-size:17px; } .prompt-preview h2 { font-size:15px; } .prompt-preview h3 { font-size:13px; }
        .prompt-preview p, .prompt-preview ul, .prompt-preview ol, .prompt-preview pre, .prompt-preview blockquote { margin:6px 0; }
        .prompt-preview ul, .prompt-preview ol { padding-left:22px; }
        .prompt-preview code { font:12px 'JetBrains Mono', ui-monospace, monospace;background:#161b22;border-radius:4px;padding:1px 4px; }
        .prompt-preview pre { background:#161b22;border-radius:6px;padding:8px;overflow-x:auto; }
        .prompt-preview pre code { padding:0; }
        .prompt-preview blockquote { border-left:3px solid #30363d;padding-left:10px;color:#8b949e; }
        .prompt-preview a { color:#58a6ff; }
        .prompt-foot { display:flex;align-items:center;gap:10px; }
        .prompt-save { font:inherit;font-size:12px;color:#fff;background:#238636;border:1px solid #2ea043;border-radius:6px;padding:5px 14px;cursor:pointer; }
        .prompt-save:hover { background:#2ea043; }
        .prompt-save:disabled { opacity:0.6;cursor:default; }
        .prompt-reset { margin-left:auto;font:inherit;font-size:12px;color:#fff;background:#da3633;border:1px solid #f85149;border-radius:6px;padding:5px 14px;cursor:pointer; }
        .prompt-reset:hover { background:#f85149; }
        .prompt-reset:disabled { opacity:0.6;cursor:default; }
        .prompt-meta { flex:0 0 240px;font-size:12px;display:flex;flex-direction:column;min-height:0; }
        .prompt-meta h3 { font-size:12px;font-weight:600;color:#8b949e;margin:0 0 6px; }
        .prompt-note { color:#d29922;margin:0 0 6px; }
        .prompt-history { list-style:none;margin:0;padding:0;flex:0 1 auto;min-height:0;overflow-y:auto;border:1px solid #30363d;border-radius:6px; }
        .prompt-history li { padding:6px 10px;border-bottom:1px solid #21262d;border-left:3px solid transparent;cursor:pointer;color:#c9d1d9; }
        .prompt-history li:last-child { border-bottom:none; }
        .prompt-history li:hover { background:#161b22; }
        /* A narrow window: the history goes under the draft. */
        @media (max-width: 900px) { .prompt-body { flex-direction:column;overflow-y:auto; } .prompt-meta { flex:none; } .prompt-edit { grid-template-columns:1fr; } }
        .prompt-history li.viewing { border-left-color:#58a6ff;background:#0d1117; }
        .prompt-version-name { font-weight:600; }
        .prompt-version-note { color:#8b949e; }
        .prompt-in-use { color:#3fb950; }
        /* The same 6px before the gear and between it and "bad": margins, so the piece stays inline and unbreakable. */
        .prompt-tools { white-space:nowrap;margin-left:6px; }
        .prompt-gear { cursor:pointer;color:#8b949e;font-size:13px;user-select:none; }
        .prompt-tools .prompt-bad { margin-left:6px; }
        .prompt-gear:hover { color:#58a6ff; }${BAD_CSS}`;
