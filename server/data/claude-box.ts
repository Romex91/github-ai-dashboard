// claude-box.ts — Claude Code's input box, read off a terminal's screen, so the dashboard types there only when it is safe.
//
// A permission question takes the box's place, and an Enter then presses its "Yes"; in a shell, a line would run. Neither
// has a box between two rulers, so neither is typed into.

export interface Box {
  /** What is in it, without the grey hint an empty one shows. */
  text: string;
  /** Claude Code holds one draft put aside (Ctrl+S), and puts it back once the next message is sent. */
  stashed: boolean;
}

const RULER = /^─{10}/;
/** The box's first line: ❯ and a no-break space. A question's "❯ 1. Yes" has a plain one, and shell mode a "!". */
const PROMPT = '❯\u00a0';
const SGR = /\x1b\[([\d;]*)m/g;
/** The hint of an empty box is grey or dim; the user's words start in the terminal's own colour. */
const FAINT = /^(?:\x1b\[[\d;]*m)*\x1b\[(?:2|90|38;5;2[34]\d|38;2;(\d+);\1;\1)m/;

/** What the editor has open, which Claude Code shows in the box before the user's words: `[⧉ In SKILL.md] `. Not a draft. */
const EDITOR = /^(?:\x1b\[[\d;]*m)*\[⧉ [^\]]*\](?:\x1b\[[\d;]*m)* ?/;

/** The box on `screen` (tmux capture-pane -e), or null when the terminal shows none. */
export function readBox(screen: string): Box | null {
  const raw = screen.split('\n');
  const lines = raw.map((line) => line.replace(SGR, '').trimEnd());
  const bottom = lines.findLastIndex((line) => RULER.test(line));
  const top = lines.slice(0, Math.max(bottom, 0)).findLastIndex((line) => RULER.test(line));
  if (top < 0 || !(lines[top + 1] + '\u00a0').startsWith(PROMPT)) return null;
  const first = raw[top + 1]!;
  const [before = '', ...after] = first.split(PROMPT);
  const shown = after.join(PROMPT);
  const typed = shown.replace(EDITOR, '');
  // "Press up to edit queued messages" has no colour of its own: it goes on in the ❯'s grey (2026-12-24).
  const hint = FAINT.test(shown.startsWith('\x1b') ? typed : before + typed);
  return {
    text: hint ? '' : [typed.replace(SGR, ''), ...lines.slice(top + 2, bottom)].join('\n').trim(),
    // Under the box after anything Claude Code says there ("/restart to apply draft stashed"). In the line right above it, which
    // may be the agent's own words, only before or after a "·", or alone at the right edge.
    stashed: lines.slice(bottom + 1).some((line) => /(?:^|\s)draft stashed(?: ·|$)/.test(line))
      || /(?:^|· | {2})\s*draft stashed(?: ·|$)/.test(lines[top - 1] ?? ''),
  };
}

/** A box this tall may show only the end of what is in it. */
const SCROLLS = 5;

/** Whether the box holds `text` and nothing else. It wraps a long line where it likes, and scrolls a long text. */
export function holds(box: Box | null, text: string): boolean {
  const squeeze = (words: string): string => words.replace(/\s+/g, '');
  if (!box?.text) return false;
  return squeeze(box.text) === squeeze(text) || (box.text.split('\n').length >= SCROLLS && squeeze(text).endsWith(squeeze(box.text)));
}
