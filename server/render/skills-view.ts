// Skills that differ between this machine and an ssh host: the buttons in the
// nav — one per host — and the dialog that resolves them.
//
// The dialog is a list of skills. Each is a row with the decisions it can take
// — copy one way or the other, delete on one side, ignore — and unfolds into
// the diff of every file that differs, the host's text on the left and this
// machine's on the right. Every row starts on the recommended decision — copy
// from the side with the newer text, or to the side that lacks the skill — with
// a coloured hint saying why; one Apply carries out the rows as they stand.
//
// The decisions live in the page as `$_skillDo.s<n>` — underscore-prefixed, so
// they ride only the one request that applies them.
import { escapeHtml } from '../lib/helpers.ts';
import type { DiffLine, HostSkills, SkillAction, SkillDifference, SkillFileDifference } from '../../shared/types.ts';
import { attr, closeCross, dayAndTime, href } from './row-render.ts';

const HERE = 'this machine';
/** A machine's name the way a command would spell it. */
const name = (host: string): string => `<code>${escapeHtml(host)}</code>`;

const openDialog = (host: string, query: string): string => `@get('${href('/api/skill-host', { host }, query)}')`;

/** The row of buttons under the tabs: one per host with differing skills. Empty when every skill is the same everywhere; patched again after an Apply. */
export function skillBar(hosts: HostSkills[], query: string): string {
  if (!hosts.length) return '<span id="skill-bar"></span>';
  return (
    `<span id="skill-bar" class="skill-bar" data-testid="skill-bar">`
      + hosts.map(({ host, skills }) => (
        `<button class="skill-btn" data-testid="skill-host" data-on:click="${attr(openDialog(host, query))}">`
          + `Resolve ${skills.length} differing skill${skills.length === 1 ? '' : 's'} between ${HERE} and ${escapeHtml(host)}`
        + `</button>`
      )).join('')
    + `</span>`
  );
}

/** The dialog, empty: opening one fills `#skill-dialog-body` and sets `$_skillOpen`. Hidden until Datastar has loaded. */
export function skillDialogHost(): string {
  return (
    `<div id="skill-dialog" data-testid="skill-dialog" style="display:none" data-show="$_skillOpen">`
      + `<div class="dlg-overlay" data-on:click="$_skillOpen = false"></div>`
      + `<div class="skill-modal" data-testid="skill-modal"><div id="skill-dialog-body"></div></div>`
    + `</div>`
  );
}

/** One row of the side-by-side diff: what the older version has on the left, what the newest has on the right. */
interface DiffRow {
  left?: { n: number; html: string; changed: boolean };
  right?: { n: number; html: string; changed: boolean };
  /** A run of unchanged lines left out. */
  gap?: number;
}

/**
 * A changed line next to the line that replaced it, with the part that
 * actually differs marked: what both share at the start and at the end is left
 * plain. Returns the two lines as HTML.
 */
function markWords(before: string, after: string): [string, string] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  // Two lines with nothing in common are simply two lines: the row colour says it all.
  if (start + end === 0) return [escapeHtml(before), escapeHtml(after)];
  const mark = (text: string): string => {
    const middle = text.slice(start, text.length - end);
    return escapeHtml(text.slice(0, start)) + (middle && `<span class="diff-word">${escapeHtml(middle)}</span>`) + escapeHtml(text.slice(text.length - end));
  };
  return [mark(before), mark(after)];
}

/**
 * The diff as rows of two columns. A run of removed lines followed by a run of
 * added ones is a replacement: they sit next to each other, pair by pair, and
 * whatever one side has more of faces an empty cell.
 */
function diffRows(lines: DiffLine[]): DiffRow[] {
  const rows: DiffRow[] = [];
  let left = 1;
  let right = 1;
  for (let at = 0; at < lines.length;) {
    const line = lines[at]!;
    if (line.kind === '@') { const hidden = Number(line.text); rows.push({ gap: hidden }); left += hidden; right += hidden; at++; continue; }
    if (line.kind === ' ') {
      const html = escapeHtml(line.text);
      rows.push({ left: { n: left++, html, changed: false }, right: { n: right++, html, changed: false } });
      at++;
      continue;
    }
    const removed: string[] = [];
    const added: string[] = [];
    while (lines[at]?.kind === '-') removed.push(lines[at++]!.text);
    while (lines[at]?.kind === '+') added.push(lines[at++]!.text);
    for (let pair = 0; pair < Math.max(removed.length, added.length); pair++) {
      const before = removed[pair];
      const after = added[pair];
      const [beforeHtml, afterHtml] = before !== undefined && after !== undefined ? markWords(before, after) : [escapeHtml(before ?? ''), escapeHtml(after ?? '')];
      rows.push({
        ...(before !== undefined && { left: { n: left++, html: beforeHtml, changed: true } }),
        ...(after !== undefined && { right: { n: right++, html: afterHtml, changed: true } }),
      });
    }
  }
  return rows;
}

/**
 * One file's diff drawn the way a code review draws it: the host's text on the
 * left, this machine's on the right, line numbers, lines only the host has
 * red, lines only this machine has green, and inside a changed line the words
 * that changed.
 */
function diffBlock(file: SkillFileDifference, host: string): string {
  if (!file.diff) return `<div class="skill-diff-none">Not text, or too large to compare here.</div>`;
  const side = (cell: DiffRow['left'], tone: 'del' | 'add'): string => (
    `<td class="diff-n${attr(cell?.changed ? ` diff-${tone}` : cell ? '' : ' diff-none')}">${cell ? String(cell.n) : ''}</td>`
      + `<td class="diff-text${attr(cell?.changed ? ` diff-${tone}` : cell ? '' : ' diff-none')}">${cell?.html ?? ''}</td>`
  );
  const newer = (file.there ?? -1) > (file.here ?? -1) ? 'there' : 'here';
  const head = (who: string, mtime: number | null, mine: boolean): string => (
    `<th colspan="2">`
      + `${who} · ${mtime === null ? 'no such file' : `changed ${escapeHtml(dayAndTime(mtime * 1000))}`}`
      + (newer === (mine ? 'here' : 'there') && mtime !== null ? ` <span class="skill-newer">newer</span>` : '')
    + `</th>`
  );
  return (
    `<div class="skill-diff" data-testid="skill-diff">`
      + `<table>`
        /* The table is fixed-layout, so the columns are sized here and not by the two-cell header. */
        + `<colgroup><col class="diff-n-col"/><col/><col class="diff-n-col"/><col/></colgroup>`
        + `<thead><tr>${head(name(host), file.there, false)}${head(HERE, file.here, true)}</tr></thead>`
        + `<tbody>`
          + diffRows(file.diff).map((row) => row.gap !== undefined
            ? `<tr class="diff-gap"><td colspan="4">⋯ ${row.gap} unchanged line${row.gap === 1 ? '' : 's'}</td></tr>`
            : `<tr>${side(row.left, 'del')}${side(row.right, 'add')}</tr>`).join('')
        + `</tbody>`
      + `</table>`
    + `</div>`
  );
}

interface Option {
  action: SkillAction | '';
  label: string;
  /** A few coloured words after the label: why this one, or what it costs. */
  hint?: { text: string; tone: 'good' | 'danger' };
}

/**
 * What can be done about a skill, in the order offered, and what each is
 * called. A skill one side lacks cannot be copied from there — and only then is
 * deleting the other copy on offer: it is the other way to make the two sides
 * agree. Two copies that differ are settled by copying.
 */
function options(skill: SkillDifference, host: string): Option[] {
  // Why the recommended copy is the recommended one.
  const why = !skill.there ? `Recommended: ${name(host)} does not have it`
    : !skill.here ? `Recommended: ${HERE} does not have it`
      : 'Recommended: newest';
  const recommended = (action: SkillAction): Pick<Option, 'hint'> => (skill.recommended === action ? { hint: { text: why, tone: 'good' } } : {});
  const lastCopy: Pick<Option, 'hint'> = { hint: { text: 'removes the only copy', tone: 'danger' } };
  const all: (Option | false)[] = [
    skill.here && { action: 'push', label: `copy skill from ${HERE} to ${name(host)}`, ...recommended('push') },
    skill.there && { action: 'pull', label: `copy skill from ${name(host)} to ${HERE}`, ...recommended('pull') },
    !skill.here && { action: 'delete-there', label: `delete skill on ${name(host)}`, ...lastCopy },
    !skill.there && { action: 'delete-here', label: `delete skill on ${HERE}`, ...lastCopy },
    { action: 'ignore', label: 'ignore the difference in this skill' },
    { action: '', label: 'decide later' },
  ];
  return all.filter((option): option is Option => option !== false);
}

/** In a few words, how the two copies differ. */
function brief(skill: SkillDifference, host: string): string {
  if (!skill.there) return `only on ${HERE}`;
  if (!skill.here) return `only on ${name(host)}`;
  const count = skill.files.length;
  return `${count} file${count === 1 ? '' : 's'} differ${count === 1 ? 's' : ''} · newer on ${skill.newer === 'here' ? HERE : name(host)}`;
}

/** One skill: its name and how it differs — click to unfold the diff of every file — and the decisions under it. */
function skillRow(skill: SkillDifference, n: number, host: string): string {
  return (
    `<div class="skill-row" data-testid="skill-row">`
      + `<details>`
        + `<summary data-testid="skill-expand"><span class="skill-name">/${escapeHtml(skill.skill)}</span> <span class="skill-brief">${brief(skill, host)}</span></summary>`
        + skill.files.map((file) => (
          `<div class="skill-file" data-testid="skill-file">`
            + `<div class="skill-path">${escapeHtml(file.path)}</div>`
            + diffBlock(file, host)
          + `</div>`
        )).join('')
      + `</details>`
      + `<div class="skill-options">`
        + options(skill, host).map(({ action, label, hint }) => (
          `<label class="${attr(action.startsWith('delete') ? 'skill-danger' : '')}">`
            + `<input type="radio" name="skill-do-${n}" value="${attr(action)}" data-testid="skill-do-${attr(action || 'later')}" data-bind="_skillDo.s${n}"/>`
            + ` ${label}${(hint && ` <span class="skill-hint skill-hint-${attr(hint.tone)}">(${hint.text})</span>`) || ''}`
          + `</label>`
        )).join('')
      + `</div>`
    + `</div>`
  );
}

/** What one carried-out decision did, in words: the dialog says it after an Apply. */
export function skillDone(host: string, skill: string, action: SkillAction): string {
  // Plain text, escaped where it is drawn: not name(), which is markup.
  const there = host;
  switch (action) {
    case 'push': return `Copied /${skill} from ${HERE} to ${there}.`;
    case 'pull': return `Copied /${skill} from ${there} to ${HERE}.`;
    case 'delete-there': return `Deleted /${skill} on ${there} (a copy is in ~/.claude/skills-backup there).`;
    case 'delete-here': return `Deleted /${skill} on ${HERE} (a copy is in ~/.claude/skills-backup).`;
    case 'ignore': return `Left /${skill} as it is on both, and stopped asking about this difference.`;
  }
}

/**
 * What `/api/skill-host` answers with: every differing skill of one host, to
 * decide about. After an Apply, `done` says what it did, at the top: the
 * dialog stays open on what is left, so the user sees the answer.
 */
export function skillDialogBody({ host, skills }: HostSkills, query: string, done: string[] = []): string {
  const only = '{filterSignals: {include: /^_skillDo\\./, exclude: /^$/}}';
  // Which skill each `s<n>` is, and the difference it was decided about: the decisions name positions.
  const order = skills.map((skill) => `${skill.skill}:${skill.signature}`).join(',');
  return (
    `<div id="skill-dialog-body">`
      + closeCross('skill-close', '$_skillOpen = false', { corner: true })
      + `<div class="dlg-title" data-testid="skill-title">Skills that differ between ${HERE} and ${name(host)}</div>`
      + (done.length ? `<div class="skill-done" data-testid="skill-done" role="status"><b>Done.</b>${done.map((line) => `<div>${escapeHtml(line)}</div>`).join('')}</div>` : '')
      + `<div class="dlg-subtitle" data-testid="skill-summary">`
        + (skills.length ? 'The recommended decision is selected for every skill. Change the ones you disagree with, then apply once. Click a skill to see what differs. A copy makes the receiving side identical to the sending one.' : 'Every skill is the same on both now.')
      + `</div>`
      + skills.map((skill, n) => skillRow(skill, n, host)).join('')
      + `<div class="dlg-subtitle">Whatever a machine has now is copied to ~/.claude/skills-backup there first, before a copy and before a delete.</div>`
      + `<div class="dlg-footer">`
        + `<button class="dlg-btn dlg-btn-primary" data-testid="skill-apply" data-indicator="_skillBusy"`
          + ` data-attr:disabled="$_skillBusy || !Object.values($_skillDo ?? {}).some(Boolean)"`
          + ` data-on:click="@post('${href('/api/skill-apply', { host, order }, query)}', ${attr(only)})">`
          + `<span data-show="!$_skillBusy">Apply</span>`
          + `<span data-show="$_skillBusy" style="display:none">Applying…</span>`
        + `</button>`
      + `</div>`
    + `</div>`
  );
}

/** Every row's starting decision: the recommended one. */
export function skillDecisions({ skills }: HostSkills): Record<string, string> {
  return Object.fromEntries(skills.map((skill, n) => [`s${n}`, skill.recommended]));
}

export const SKILLS_CSS = `
        .skill-bar { display: flex; flex-wrap: wrap; gap: 8px; margin: -8px 0 12px; }
        .skill-btn { background: none; border: 1px solid #d29922; color: #d29922; padding: 2px 8px; border-radius: 3px; font-family: inherit; font-size: 11px; cursor: pointer; }
        .skill-btn:hover { background: #d29922; color: #0d1117; }
        .skill-modal { position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:#161b22;border:1px solid #30363d;border-radius:8px;padding:20px;z-index:300;max-width:1200px;width:94%;max-height:88vh;overflow-y:auto;font-size:12px;color:#c9d1d9;font-family:"JetBrains Mono",monospace; }
        .skill-modal code { color:#e6edf3;background:#21262d;border-radius:3px;padding:0 4px; }
        .skill-row { background:#0d1117;border-radius:4px;padding:8px 10px;margin-bottom:8px; }
        .skill-row summary { cursor:pointer; }
        .skill-name { color:#e6edf3;font-weight:600; }
        .skill-brief { color:#8b949e; }
        /* One option per line: they are sentences to compare, not a toolbar. */
        .skill-options { display:flex;flex-direction:column;align-items:flex-start;gap:2px;margin-top:6px; }
        .skill-options label { cursor:pointer; }
        .skill-options label:has(input:checked) { color:#e6edf3; }
        .skill-options .skill-danger:has(input:checked) { color:#f85149; }
        .skill-file { margin:8px 0 4px 14px; }
        .skill-path { color:#e6edf3;margin-bottom:2px; }
        .skill-newer { color:#3fb950; }
        .skill-hint-good { color:#3fb950; }
        .skill-done { margin:8px 0 12px;padding:8px 12px;border:1px solid #238636;border-radius:6px;background:#0f2a17;color:#7ee787; }
        .skill-hint-danger { color:#d29922; }
        .skill-hint code { color:inherit; }
        .skill-diff { margin:6px 0 0;background:#010409;border:1px solid #21262d;border-radius:4px;overflow-x:auto;color:#c9d1d9;line-height:1.45; }
        .skill-diff table { width:100%;border-collapse:collapse;table-layout:fixed; }
        .skill-diff th { text-align:left;font-weight:600;color:#8b949e;background:#161b22;padding:4px 8px;border-bottom:1px solid #21262d; }
        .skill-diff .diff-n-col { width:44px; }
        .skill-diff th + th { border-left:1px solid #21262d; }
        .skill-diff td { padding:0 8px;vertical-align:top;border:none; }
        .skill-diff .diff-n { text-align:right;color:#484f58;user-select:none; }
        .skill-diff .diff-text { white-space:pre-wrap;overflow-wrap:anywhere; }
        .skill-diff .diff-text + .diff-n { border-left:1px solid #21262d; }
        .skill-diff .diff-del { background:rgba(248,81,73,.15); } .skill-diff .diff-add { background:rgba(63,185,80,.15); }
        .skill-diff .diff-del .diff-word { background:rgba(248,81,73,.45);border-radius:2px; } .skill-diff .diff-add .diff-word { background:rgba(63,185,80,.45);border-radius:2px; }
        .skill-diff .diff-none { background:#0d1117; }
        .skill-diff .diff-gap td { text-align:center;color:#484f58;background:#0d1117;padding:2px 8px; }
        .skill-diff-none { margin:6px 0;color:#8b949e; }`;
