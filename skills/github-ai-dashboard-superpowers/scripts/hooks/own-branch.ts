// own-branch.ts — one terminal's part of a transcript. `claude --resume` of a session still open in another terminal has both
// write into one file, as two branches of the entries' parents. A hook that read it whole sent an agent back for the other's
// words and edits (2026-12-24).

export interface Entry { type: string; uuid?: string; parentUuid?: string | null; message?: { id?: string; content?: unknown } }

const textOf = ({ type, message }: Entry): string => (type === 'assistant' && Array.isArray(message?.content)
  ? message.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n').trim() : '');

/** The entry that says `last`. */
export const newest = <T extends Entry>(entries: T[], last: string | undefined): T | undefined => (last?.trim() ? entries.findLast((entry) => textOf(entry) === last.trim()) : undefined);

/**
 * `entries` without the other branches; `last` is the newest message of this terminal's agent. All of them when it is not
 * written yet. What stands before the first entry of its own branch (a compacted session) stays.
 */
export function ownBranch<T extends Entry>(entries: T[], last: string | undefined): T[] {
  const end = newest(entries, last);
  if (!end) return entries;
  const byId = new Map(entries.map((entry) => [entry.uuid, entry]));
  const own = new Set<Entry>();
  for (let at: T | undefined = end; at && !own.has(at); at = at.parentUuid ? byId.get(at.parentUuid) : undefined) own.add(at);
  const messages = new Set([...own].map((entry) => entry.message?.id).filter(Boolean));
  const first = entries.findIndex((entry) => own.has(entry));
  // Tools run side by side leave short branches of results: ours, as the call is. Another terminal's begins with words or a message of its own.
  const foreign = new Set<Entry>();
  entries.forEach((entry, at) => {
    if (at < first || own.has(entry) || !entry.uuid) return;
    const content = entry.message?.content;
    const result = Array.isArray(content) && content.some((part) => part.type === 'tool_result');
    const parent = entry.parentUuid ? byId.get(entry.parentUuid) : undefined;
    const starts = entry.type === 'assistant' ? !messages.has(entry.message?.id) : entry.type === 'user' && !result;
    // After `end`, on its branch: a message typed since.
    if (parent && foreign.has(parent) || (starts && parent !== end)) foreign.add(entry);
  });
  return entries.filter((entry) => !foreign.has(entry));
}
