// The Settings tab: one editor per prompt, each with its version history.
//
// A document editor in miniature. The textarea holds a draft; Save adds a
// version; the history lists every version, newest first, and a click on one
// loads its text into the editor — where saving it restores it, as a NEW
// version. Nothing is ever overwritten.
//
// The draft lives in the page: `$_prompt.<id>`, underscore-prefixed so it is
// NOT uploaded with every other request the page makes, and named explicitly
// in the one request that saves it.
import { escapeHtml } from '../lib/helpers.ts';
import type { PromptDoc, PromptVersion } from '../../shared/types.ts';
import { href } from './row-render.ts';

export const SETTINGS_CSS = `
        .prompt-editor { margin: 0 0 28px; max-width: 1100px; }
        .prompt-title { font-size: 15px; font-weight: 600; margin: 0 0 2px; color: #e6edf3; }
        .prompt-used-by { color: #8b949e; font-size: 12px; margin: 0 0 8px; }
        .prompt-used-by code { color: #c9d1d9; }
        .prompt-body { display: flex; gap: 16px; align-items: flex-start; }
        .prompt-draft { flex: 1; min-width: 0; }
        .prompt-draft textarea { width: 100%; box-sizing: border-box; min-height: 220px; resize: vertical; background: #0d1117; color: #e6edf3; border: 1px solid #30363d; border-radius: 6px; padding: 10px; font: 12px/1.5 'JetBrains Mono', ui-monospace, monospace; }
        .prompt-draft textarea:focus { outline: none; border-color: #58a6ff; }
        .prompt-save { margin-top: 8px; font: inherit; font-size: 12px; color: #fff; background: #238636; border: 1px solid #2ea043; border-radius: 6px; padding: 5px 14px; cursor: pointer; }
        .prompt-save:hover { background: #2ea043; }
        .prompt-save:disabled { opacity: 0.6; cursor: default; }
        .prompt-meta { width: 300px; flex: none; font-size: 12px; }
        .prompt-meta h3 { font-size: 12px; font-weight: 600; color: #8b949e; margin: 0 0 6px; }
        .prompt-note { color: #d29922; margin: 0 0 6px; }
        .prompt-history { list-style: none; margin: 0; padding: 0; max-height: 220px; overflow-y: auto; border: 1px solid #30363d; border-radius: 6px; }
        .prompt-history li { padding: 6px 10px; border-bottom: 1px solid #21262d; border-left: 3px solid transparent; cursor: pointer; color: #c9d1d9; }
        .prompt-history li:last-child { border-bottom: none; }
        .prompt-history li:hover { background: #161b22; }
        .prompt-history li.viewing { border-left-color: #58a6ff; background: #161b22; }
        .prompt-version-name { font-weight: 600; }
        .prompt-version-note { color: #8b949e; }
        .prompt-in-use { color: #3fb950; }`;

const savedAt = (at: number): string =>
  new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function versionLine(doc: PromptDoc, version: PromptVersion, newest: number, query: string): string {
  const name = version.n === 0 ? 'Built-in' : `Version ${version.n}`;
  const notes = [
    version.at === null ? '' : savedAt(version.at),
    version.restoredFrom === null ? '' : `restored from ${version.restoredFrom === 0 ? 'the built-in' : `version ${version.restoredFrom}`}`,
  ].filter(Boolean).join(' · ');
  return `<li data-testid="prompt-version" data-class:viewing="$_promptViewing.${doc.id} === ${version.n}"
                    data-on:click="@get('${href('/api/prompt-version', { id: doc.id, n: version.n }, query)}')">
                    <span class="prompt-version-name">${name}</span>${version.n === newest ? ' <span class="prompt-in-use">in use</span>' : ''}
                    ${notes ? `<div class="prompt-version-note">${escapeHtml(notes)}</div>` : ''}
                </li>`;
}

/** One prompt's history, under one id: a save patches it in place. */
export function promptMeta(doc: PromptDoc, query: string): string {
  const newest = doc.versions.at(-1)!.n;
  return `<div class="prompt-meta" id="prompt-meta-${doc.id}">
            <h3>Version history</h3>
            <p class="prompt-note" data-show="$_promptViewing.${doc.id} !== ${newest}" style="display:none">This is an older version. Save to restore it.</p>
            <ol class="prompt-history" data-testid="prompt-history-${doc.id}">
                ${[...doc.versions].reverse().map((version) => versionLine(doc, version, newest, query)).join('\n                ')}
            </ol>
        </div>`;
}

function promptEditor(doc: PromptDoc, query: string): string {
  const placeholders = doc.placeholders.length
    ? ` Placeholders: ${doc.placeholders.map((name) => `<code>{${name}}</code>`).join(', ')}.`
    : '';
  // Only this editor's draft goes up. Both patterns are spelled out because the
  // default exclude drops every _-prefixed signal, this one included.
  const only = `{filterSignals: {include: /^_prompt\\.${doc.id}$/, exclude: /^$/}}`;
  return `<section class="prompt-editor" data-testid="prompt-editor-${doc.id}">
        <div class="prompt-title">${escapeHtml(doc.title)}</div>
        <p class="prompt-used-by">${escapeHtml(doc.usedBy)}.${placeholders}</p>
        <div class="prompt-body">
        <div class="prompt-draft">
            <textarea spellcheck="false" data-testid="prompt-text-${doc.id}" data-bind="_prompt.${doc.id}">${escapeHtml(doc.versions.at(-1)!.text)}</textarea>
            <button class="prompt-save" data-testid="prompt-save-${doc.id}"
                    data-indicator="_promptSaving_${doc.id}" data-attr:disabled="$_promptSaving_${doc.id}"
                    data-on:click="@post('${href('/api/prompt', { id: doc.id }, query)}', ${only})"
                    ><span data-show="!$_promptSaving_${doc.id}">Save as new version</span><span data-show="$_promptSaving_${doc.id}" style="display:none">Saving…</span></button>
        </div>
        ${promptMeta(doc, query)}
        </div>
    </section>`;
}

/** The inside of the Settings tab. */
export function settingsPanel(docs: PromptDoc[], query: string): string {
  const viewing = docs.map((doc) => `${doc.id}: ${doc.versions.at(-1)!.n}`).join(', ');
  return `<div data-signals="{_promptViewing: {${viewing}}}">
    <h1 class="section-heading">Prompts</h1>
    <p class="prompt-used-by">What each agent is told. The data an agent is shown and the format of its answer are fixed and are not part of these texts. Saving re-judges the rows that prompt is behind.</p>
    ${docs.map((doc) => promptEditor(doc, query)).join('\n    ')}
    </div>`;
}
