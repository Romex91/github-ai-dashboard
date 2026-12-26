// Artifacts: what an agent attached to a checkout for a person to look at.
//
// The writer is not this server. It is `scripts/artifact` of the
// github-ai-dashboard-superpowers skill (skills/), run by an agent inside the checkout — on
// this machine or on an ssh host that cannot reach the dashboard at all. So the
// store is plain files in the dashboard's folder for the checkout, on the
// checkout's machine (checkout-dir.ts), and this module only reads them,
// through runIn() like every other command in a clone:
//
//   <the checkout's folder>/artifacts/<id>/
//     meta              title, file, open, source, created, commit, branch, seen, terminal, terminal_id — key=value lines;
//                       and question, for an answer to the user's question (published by the stop hook): its file is the answer, in Markdown
//     hidden            the user pressed its cross (hide() below): an artifact is listed no more, an answer goes under "older questions"
//     cleared           "clear all" on its ended terminal (clearAll() below): listed no more, an answer too
//     followups/<ms>-<pid>.md replies to an answer, with a `replied` marker so the listing finds their IDs
//     file/<name>       a copy of the artifact, as it was when attached
//     dir               a link to the folder it was attached from (not for piped input)
//     status            `git status --short` when it was attached
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { runIn, shq, spawnSsh } from '../lib/helpers.ts';
import { DIR } from './checkout-dir.ts';
import { cloneAddr, parseCloneAddr, type Artifact, type ArtifactKind, type ArtifactRow, type ChatFile, type ReportAsk, type Writing } from '../../shared/types.ts';

/** How much of an answer the listing carries: enough for the line that shows it, never the whole answer. */
const ANSWER_HEAD = 600;
/** Sets `s` to the artifact store of the checkout the shell is in; stops the script outside one. */
const STORE = `${DIR} || { echo "not a checkout: $PWD" >&2; exit 1; }; s="$d/artifacts"`;
/** Between two artifacts in the listing, and between two checkouts: bytes no title, file name or path holds. */
const RECORD = '\x1e';
const CHECKOUT = '\x1d';
/** Before each terminal's list of questions (hooks/questions.ts of the skill), and before the artifacts that follow them. */
const QUESTIONS = '\x1f';
/**
 * The awk program of LIST: given the folders of a checkout's artifacts, prints a record per artifact. One awk and one
 * `wc -c` for the whole checkout: a shell loop started about ten processes per artifact, 7.4 s for this checkout's 700.
 * A file's lines are joined by \001 where a value must stay on one line (parse() turns them back). No single quote in
 * it: the shell holds it in them.
 */
const LIST_AWK = String.raw`
function slurp(f,   s, l, n) { s = ""; n = 0; while ((getline l < f) > 0) s = (n++ ? s "\001" : "") l; close(f); return s }
function there(f,   l, r) { r = (getline l < f); close(f); return r >= 0 }
function line(text, key,   n, ls, j) { n = split(text, ls, "\001"); for (j = 1; j <= n; j++) if (index(ls[j], key "=") == 1) return substr(ls[j], length(key) + 2); return "" }
BEGIN {
  q = "\047"; cmd = "wc -c"
  for (i = 1; i < ARGC; i++) {
    a = ARGV[i]; meta[i] = slurp(a "/meta"); file[i] = line(meta[i], "file"); p = a "/file/" file[i]
    e = p; gsub(q, q "\\" q q, e); cmd = cmd " " q e q
  }
  # Every file size from one wc: "  123 name" a line, and a total.
  while ((cmd | getline l) > 0) { sub(/^ */, "", l); sp = index(l, " "); size[substr(l, sp + 1)] = substr(l, 1, sp - 1) }
  close(cmd)
  for (i = 1; i < ARGC; i++) {
    a = ARGV[i]; f = file[i]; p = a "/file/" f
    changed = 0; while ((getline l < (a "/status")) > 0) changed++; close(a "/status")
    printf "\036id=%s\npath=%s/%s\nbytes=%s\nchanged=%d\n", a, d, p, size[p], changed
    if (there(a "/hidden")) print "hidden=1"
    if (there(a "/replied")) {
      e = a; gsub(q, q "\\" q q, e)
      cmd = "ls -1 " q e "/followups" q " 2>/dev/null"
      while ((cmd | getline l) > 0) print "reply_file=" l
      close(cmd)
    }
    if (there(a "/chat-question")) print "chat_question=1"
    # An answer first bytes: what its line in the Questions column shows.
    if (index("\001" meta[i], "\001question=")) print "answer_head=" substr(slurp(p), 1, head)
    # A decision asked with report ask, the pick taken for it (pickFor), and whether it still waits: no answer, and not withdrawn (stopped).
    asked = there(a "/ask"); answered = there(a "/answer")
    if (asked) { ask = slurp(a "/ask"); print "ask=" ask }
    if (answered) print "answer=" slurp(a "/answer")
    # An ask from before 2026-12-16 carries the pid of the report ask that waited on it: it waits only while that process lives.
    old = asked && match(ask, /"pid":[0-9]+/)
    if (asked && !answered && !there(a "/stopped") && (!old || system("kill -0 " substr(ask, RSTART + 6, RLENGTH - 6) " 2>/dev/null") == 0)) print "waiting=1"
    # Behind another decision of its terminal: its place (hooks/chain.ts).
    if (there(a "/queued")) print "queued=" slurp(a "/queued")
    # Answered, and its page waits for its agent to say what is next.
    if (there(a "/held")) print "held=1"
    # Answered while its agent was at other work: no quick reply is expected (answer() below).
    if (there(a "/busy")) print "busy=1"
    o = line(meta[i], "open")
    gsub(/\001/, "\n", meta[i]); print meta[i]
    # Its page in the folder it was attached from is gone (the report was removed or is being rebuilt): it opens its kept copy.
    if (substr(o, 1, 4) == "dir/" && !there(a "/" o)) print "open=file/" f
  }
}`;
/** Prints the terminals' lists of questions of the checkout the shell is in, then its artifacts. Prints no artifact when there are none, or it is no checkout. */
const LIST = `${DIR} && {
  for q in "$d"/questions/*.json; do [ -f "$q" ] || continue; a=\${q##*/}; a=\${a%.json}; printf '\\037%s\\t%s\\n' "$a" "$(awk -F'\\t' -v id="$a" '$1 == id { name = $2 } END { print name }' "$d/agents.tsv" 2>/dev/null)"; cat "$q"; done
  printf '\\037'
  [ -d "$d/artifacts" ] && cd "$d/artifacts" && {
    set --
    for m in */meta; do [ -f "$m" ] || continue; a=\${m%/meta}; [ -e "$a/cleared" ] || set -- "$@" "$a"; done
    [ $# -eq 0 ] || LC_ALL=C awk -v d="$d/artifacts" -v head=${ANSWER_HEAD} '${LIST_AWK}' "$@" 2>/dev/null
  }
}
:`;
/** The in-depth judge reads this many of the newest artifacts, and this much of each. */
const JUDGE_ARTIFACTS = 5;
const JUDGE_CHARS = 6000;
/**
 * How far behind its terminal's newest artifact another one may be and still
 * count as the same stretch of work. Measured from the NEWEST artifact, not
 * from now: a checkout nobody touched for a month still shows its last report.
 */
const FRESH_MS = 12 * 60 * 60 * 1000;
/**
 * Larger than this is not carried through a command's output at all: about the
 * most HTML Chrome will load. It travels as base64 in one string (a third more);
 * a review report with a large generated file in its diff passed 20 MB.
 */
const MAX_BYTES = 200_000_000;

const KINDS: Record<string, ArtifactKind> = {
  md: 'text', txt: 'text', log: 'text', json: 'text', diff: 'text', patch: 'text', csv: 'text', yml: 'text', yaml: 'text', xml: 'text',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image',
  html: 'html', htm: 'html',
};

function sh(addr: string, script: string, args: string[], reason: string): Promise<string> {
  // The script is the same every time and says nothing; the syscall log gets the reason instead.
  return runIn(addr, 'sh', ['-c', script, 'sh', ...args], { reason, display: reason });
}

/** An id as `artifact add` makes them. */
const isId = (id: string): boolean => /^[A-Za-z0-9-]+$/.test(id);

/** Checked before an id is put in a path. */
function assertId(id: string): void {
  if (!isId(id)) throw new Error(`Not an artifact id: ${JSON.stringify(id)}`);
}

/** A file LIST put on one line, its lines joined by \x01 (LIST_AWK). */
const lines = (value: string): string => value.replaceAll('\x01', '\n');

/**
 * The questions the user typed in a terminal that no artifact answers yet, newest first, each as the answer it waits for:
 * the Questions column draws them all alike. `lists`: per terminal, its id and the hook's list of them. A message (`reading`)
 * shows only once the hook's model found a question in it (the user, 2026-12-24).
 */
function unanswered(lists: string[], answered: Set<string>): Artifact[] {
  return lists.flatMap((list) => {
    const end = list.indexOf('\n');
    const [terminalId = '', name] = list.slice(0, end).split('\t');
    const { questions, tasks = [] } = JSON.parse(list.slice(end + 1)) as { questions: { id?: string; text: string; at: number; answeredBy?: string; reading?: true }[]; tasks?: { text: string; status: string; asked: number; words?: string }[] };
    const row = (id: string, text: string, at: number): Artifact => ({
      id, question: text, questionId: '', created: new Date(at).toISOString(), terminalId, replied: true, unanswered: true,
      title: text, file: '', kind: 'text', commit: '', branch: '', path: '', open: '', source: '', changedFiles: 0, bytes: 0, seen: '', terminal: name || terminalId, hidden: false,
      chatQuestion: false, answerHead: '', ask: null, answer: '', waiting: false, queued: 0, held: false, busy: false, chatSince: '', version: 1, versions: 1,
    });
    return [...tasks.map(({ text, status, asked, words }, i) => ({ ...row(`task-${i}`, text, asked), replied: false, task: status, taskWords: words, taskState: (/^(done|cancelled)\b/i.exec(status)?.[1]!.toLowerCase() ?? 'pending') as Artifact['taskState'] })), ...questions.filter(({ id, answeredBy, reading }) => id && isId(id) && !answeredBy && !reading && !answered.has(id)).map(({ id, text, at }) => row(id!, text, at))];
  }).sort((a, b) => (a.created < b.created ? 1 : -1));
}

/** What LIST printed for one checkout: its artifacts with their versions, newest first, and the decisions queued behind another, in no order. */
function parse(printed: string): { listed: Artifact[]; queued: Artifact[]; asked: Artifact[] } {
  const [, ...lists] = printed.split(QUESTIONS);
  const out = lists.pop() ?? '';
  const all = out.split(RECORD).filter(Boolean).map((record) => {
    const field = new Map(record.split('\n').filter(Boolean).map((line) => {
      const at = line.indexOf('=');
      return [line.slice(0, at), line.slice(at + 1)] as const;
    }));
    const text = (name: string): string => field.get(name) ?? '';
    const file = text('file');
    return {
      id: text('id'),
      title: text('title'),
      file,
      kind: KINDS[file.split('.').pop()!.toLowerCase()] ?? 'other',
      created: text('created'),
      commit: text('commit'),
      branch: text('branch'),
      path: text('path'),
      open: text('open'),
      source: text('source') || file,
      changedFiles: Number(field.get('changed')),
      bytes: Number(field.get('bytes')),
      seen: text('seen'),
      terminal: text('terminal'),
      terminalId: text('terminal_id'),
      hidden: field.has('hidden'),
      question: text('question'),
      questionId: text('question_id'),
      chatQuestion: field.has('chat_question'),
      replyFiles: record.split('\n').filter(line => line.startsWith('reply_file=')).map(line => line.slice(11)),
      answerHead: lines(text('answer_head')),
      ask: field.has('ask') ? JSON.parse(lines(text('ask'))) as ReportAsk : null,
      answer: lines(text('answer')),
      waiting: field.has('waiting'),
      queued: Number(field.get('queued') ?? 0),
      held: field.has('held'),
      busy: field.has('busy'),
      replied: false,
      unanswered: false,
      chatSince: text('chat_since'),
      version: 0,
      versions: 0,
    };
  })
    // The id ends up in element ids and URLs. A `meta` file is written by
    // whoever attached the artifact — an agent, or anything on an ssh host —
    // and its lines are read after the directory's own `id=` line, so a `meta`
    // can name its own id. One that is not an id is not listed at all.
    .filter((artifact) => isId(artifact.id))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  // Queued, or discarded there: the user never saw it, so it is no version of anything.
  const found = all.filter((artifact) => !artifact.queued);
  // Same file name, attached again from the same terminal: the next version of the same artifact.
  const versions = new Map<string, number>();
  const key = (artifact: Artifact): string => `${artifact.terminalId}\n${artifact.file}`;
  for (const artifact of found) {
    artifact.version = (versions.get(key(artifact)) ?? 0) + 1;
    versions.set(key(artifact), artifact.version);
  }
  for (const artifact of found) {
    artifact.versions = versions.get(key(artifact))!;
    // `dir/` is the file where it lies NOW. Only the newest version may show
    // that; a superseded one is its own kept copy, or every version would read the same.
    if (artifact.version < artifact.versions || !/^dir\/[^/]+$/.test(artifact.open)) artifact.open = `file/${artifact.file}`;
  }
  const resolved = new Set(found.map(artifact => artifact.questionId));
  const threadKey = (artifact: Artifact) => `${artifact.terminalId}\n${artifact.question}`;
  const legacyAnswers = new Map<string, number>();
  for (const artifact of found) if (artifact.question && !artifact.questionId) {
    const thread = threadKey(artifact);
    legacyAnswers.set(thread, Math.max(legacyAnswers.get(thread) ?? 0, Date.parse(artifact.created)));
  }
  const pendingThreads = new Set<string>();
  for (const artifact of found) for (const file of artifact.replyFiles) {
    if (!/^\d+(?:-\d+)?\.md$/.test(file)) continue;
    const stem = file.slice(0, -3);
    const legacyAnswered = !stem.includes('-') && (legacyAnswers.get(threadKey(artifact)) ?? 0) > Number(stem);
    if (!legacyAnswered && !resolved.has(`reply-${artifact.id}-${stem}`)) pendingThreads.add(threadKey(artifact));
  }
  return {
    listed: found.reverse().map(({ replyFiles: _, ...artifact }) => ({
      ...artifact,
      replied: !!artifact.question && pendingThreads.has(threadKey(artifact)),
    })),
    queued: all.filter((artifact) => artifact.queued && artifact.waiting).map(({ replyFiles: _, ...artifact }) => artifact),
    asked: unanswered(lists, resolved),
  };
}

/** The artifacts of the checkout at `addr` (a clone address), newest first. */
async function list(addr: string): Promise<Artifact[]> {
  return parse(await sh(addr, LIST, [], `artifacts in ${addr}`)).listed;
}

/**
 * Every artifact of many checkouts on ONE machine (`host`, or null for this
 * one), in one command: the Checkouts table is built on every pass, and a
 * command per checkout would be thirty of them, each a round trip over ssh.
 * A path that is gone since the walk is skipped. A queued decision is a row too, told by its `queued`, and a question without an answer, by its `unanswered`.
 */
export async function overview(host: string | null, paths: string[]): Promise<Omit<ArtifactRow, 'checkout' | 'group' | 'terminated' | 'pending'>[]> {
  if (!paths.length) return [];
  const out = await sh(cloneAddr(host, '/'), `for p in "$@"; do
  cd "$p" 2>/dev/null || continue
  printf '\\035%s\\n' "$p"
  ${LIST}
done`, paths, `artifacts of ${paths.length} checkouts${host ? ` on ${host}` : ''}`);
  return out.split(CHECKOUT).filter(Boolean).flatMap((block) => {
    const end = block.indexOf('\n');
    const { listed: all, queued, asked } = parse(end < 0 ? '' : block.slice(end + 1));
    const addr = cloneAddr(host, end < 0 ? block : block.slice(0, end));
    // A hidden artifact is listed no more; a hidden answer stays, under "older questions": the user's question is not thrown away.
    return [...all.filter((artifact) => !artifact.hidden || artifact.question).map((artifact) => ({ addr, artifact, fresh: !artifact.hidden && isFresh(artifact, all) })),
      ...queued.map((artifact) => ({ addr, artifact, fresh: false })),
      // A closed task folds under "older" as an answered question does, measured from its terminal's newest of both.
      ...asked.map((artifact) => ({ addr, artifact, fresh: artifact.taskState === undefined || artifact.taskState === 'pending'
        || Math.max(...[...all, ...asked].filter((each) => each.question && each.terminalId === artifact.terminalId).map((each) => Date.parse(each.created))) - Date.parse(artifact.created) <= FRESH_MS }))];
  });
}

/**
 * Is this what its terminal's latest stretch of work left: the newest version,
 * attached close to the newest artifact of the same terminal and kind (an answer, or a file) — and not before
 * the user last typed in THAT terminal, as its newest artifact recorded it.
 * What came before that keystroke they have seen. Typing to another terminal
 * of the checkout says nothing about this one's artifacts. `all`: the
 * checkout's artifacts, newest first.
 */
function isFresh(artifact: Artifact, all: Artifact[]): boolean {
  // Answers and files are two lists, each fresh by its own newest: a report attached after an answer does not make the answer older.
  const newest = all.find((each) => each.terminalId === artifact.terminalId && !each.question === !artifact.question)!;
  return artifact.version === artifact.versions && Date.parse(newest.created) - Date.parse(artifact.created) <= FRESH_MS
    && !(newest.seen && Date.parse(artifact.created) < Date.parse(newest.seen));
}

/** One artifact's folder `$d` gets the mark `$mark`; a decision still waiting there is discarded. */
const MARK_SH = `: > "$d/$mark"
if [ -f "$d/ask" ] && [ ! -f "$d/answer" ] && [ ! -f "$d/stopped" ]; then printf 'closed by the user on the dashboard' > "$d/stopped"; fi`;

/**
 * The user pressed an artifact's cross (`hidden`), or "clear all" on its ended
 * terminal (`cleared`, which takes answers away too). Its files stay, like
 * every artifact's, until the stretch of work ends. A decision that still
 * waited for a pick is discarded with it (`stopped`, the mark a withdrawn one
 * has): closed and still "waiting", it let its agent stop on a question nobody
 * saw and blocked that terminal's next `report ask` (2026-12-17).
 */
export async function hide(addr: string, ids: string[]): Promise<void> {
  ids.forEach(assertId);
  await sh(addr, `${STORE}; mark=hidden
for id; do d="$s/$id"
[ -d "$d" ] || { echo "no artifact $id in this checkout" >&2; exit 1; }
${MARK_SH}
done`, ids, `hide artifact ${ids.join(' ')}`);
}

/**
 * "clear all": the tasks of the ended terminal `terminalId`, and every one of `ids`, cleared in ONE command. One command per
 * artifact was one ssh round trip each, and the list read again between two of
 * them ended the loop half way ("No artifact … Reload the page", 2026-12-18).
 * An artifact that is gone already is skipped: gone is what was asked for.
 */
export async function clearAll(addr: string, terminalId: string, ids: string[]): Promise<void> {
  ids.forEach(assertId);
  await sh(addr, `${STORE}; mark=cleared; q="$s/../questions/$1.json"; rm -f "$s/../claude/$1"; shift
[ ! -f "$q" ] || mv "$q" "$q.cleared" || exit 1
for id; do d="$s/$id"; [ -d "$d" ] || continue
${MARK_SH}
done`, [terminalId.replace(/[^$@\w]/g, ''), ...ids], `clear ${ids.length} artifacts`);
}

/** The Claude Code session the ended terminal `terminalId` ran, and the name it had, as its hook wrote them (hooks/turn-state.ts). Without its transcript there is nothing to resume. */
export interface ClaudeSession { id: string; transcript: boolean; name: string; auto: string; said: string }
/** Null for a terminal that ended before its session was written down (2026-12-26), or never ran Claude. */
export async function claudeSession(addr: string, terminalId: string): Promise<ClaudeSession | null> {
  const [there = '', id = '', , name = '', auto = '', said = ''] = (await sh(addr, `${DIR} && f="$d/claude/$1"; [ -f "$f" ] || exit 0
IFS="$(printf '\\t')" read -r _ t _ < "$f"; [ -f "$t" ] && printf 'there\\t' || printf 'gone\\t'; cat "$f"`, [terminalId], `the Claude session of an ended terminal in ${addr}`)).replace(/\n$/, '').split('\t');
  return /^[\da-f-]{36}$/.test(id) ? { id, transcript: there === 'there', name, auto, said } : null;
}

/**
 * What the ended terminal `from` left is the terminal `to`'s from now on: its artifacts, questions, waiting decisions and
 * Claude session. So a resumed agent finds its own, and no ended terminal stays behind to resume a second time.
 * What `to` has already stays: the two lists of questions become one.
 */
export async function moveTerminal(addr: string, from: string, to: string): Promise<void> {
  const lists = (await sh(addr, `${DIR} && cd "$d" || exit 1; for t in "$1" "$2"; do [ ! -f questions/"$t".json ] || { cat questions/"$t".json; printf '${RECORD}'; }; done`, [from, to], `the questions of two terminals in ${addr}`))
    .split(RECORD).filter(Boolean).map((list) => JSON.parse(list) as { questions: { id?: string; at: number }[]; tasks?: unknown[] });
  // Without an id: from before 2026-12-19, on no page any more, and the agent would be sent back for each.
  const joined = lists.length === 2 ? JSON.stringify({ ...lists[1], questions: lists.flatMap(({ questions }) => questions).filter(({ id }) => id).sort((a, b) => a.at - b.at), tasks: lists.flatMap(({ tasks = [] }) => tasks) }) : '';
  await sh(addr, `${DIR} && cd "$d" || exit 1
if [ -n "$3" ]; then printf %s "$3" > questions/"$1".json.new && mv questions/"$1".json.new questions/"$1".json || exit 1; fi
for f in questions/"$1".json writing/"$1".jsonl demands/"$1".json claude/"$1"; do [ ! -f "$f" ] || mv "$f" "\${f%%/*}/$2\${f#*/"$1"}" || exit 1; done
rm -f sessions/"$1"
for f in coop-seen/_"\${1#?}".*; do [ ! -f "$f" ] || mv "$f" "coop-seen/_\${2#?}.\${f##*.}" || exit 1; done
grep -lxF "terminal_id=$1" artifacts/*/meta 2>/dev/null | while read -r m; do sed "s/^terminal_id=.*/terminal_id=$2/" "$m" > "$m.new" && mv "$m.new" "$m" || exit 1; done`, [from, to, joined], `hand an ended terminal's work to the one that resumes it in ${addr}`);
}

/**
 * The user's pick for a decision asked with `report ask`: written to the
 * artifact's `answer` file, which the skill's hooks read. Its `held`
 * mark keeps the page open until that agent says what is next (hooks/chain.ts).
 * Returns whether that agent was busy, in a turn of its own (hooks/turn-state.ts): `busy` then marks that no quick
 * reply is expected: a pick without words waits for none, and no time limit runs (the user, 2026-12-24).
 */
export async function answer(addr: string, id: string, text: string, question = ''): Promise<boolean> {
  assertId(id);
  return (await sh(addr, `${STORE}; d="$s/$1"
[ -f "$d/ask" ] || { echo "artifact $1 asks nothing" >&2; exit 1; }
[ -e "$d/answer" ] && { echo "artifact $1 is answered already" >&2; exit 1; }
if [ -n "$3" ]; then printf %s "$3" > "$d/chat-question.part" && mv "$d/chat-question.part" "$d/chat-question" || exit 1; fi
: > "$d/held" || exit 1
turn="$s/../sessions/$(sed -n "s/^terminal_id=//p" "$d/meta")"
if [ -f "$turn" ] && grep -q "^working" "$turn"; then : > "$d/busy" && echo busy || exit 1; fi
printf %s "$2" > "$d/answer.part" && mv "$d/answer.part" "$d/answer"`, [id, text, question], `answer the decision ${id}`)).trim() === 'busy';
}

/** The queued decision `id` is shown to the user: listed from the next read on. Shown or gone already: nothing to do. */
export async function showQueued(addr: string, id: string): Promise<void> {
  assertId(id);
  await sh(addr, `${STORE}; rm -f "$s/$1/queued"`, [id], `show the queued decision ${id}`);
}

/**
 * The agent said nothing after the pick on `id`: its page waits no more, and the decisions queued behind it, `queue` in
 * their order, are discarded; its next look tells it so (takeTimeout in hooks/chain.ts, which knows these words). An
 * agent that spoke first took `held` away.
 */
export async function releaseHeld(addr: string, id: string, queue: string[]): Promise<void> {
  [id, ...queue].forEach(assertId);
  await sh(addr, `${STORE}; h="$s/$1/held"; [ -f "$h" ] || exit 0
shift; for id; do printf 'no answer in 10 seconds' > "$s/$id/stopped"; done; rm -f "$h"`, [id, ...queue], `stop waiting after the pick on ${id}`);
}

/**
 * A reply the user typed in an answer's thread: its followup file is the durable question registration.
 */
export async function reply(addr: string, id: string, text: string, at: number): Promise<void> {
  assertId(id);
  await sh(addr, `${STORE}; d="$s/$1"
[ -f "$d/meta" ] || { echo "no artifact $1 in this checkout" >&2; exit 1; }
# Tried again: the machine took it the first time, just before it went away.
for f in "$d/followups/$3-"*.md; do [ -e "$f" ] && printf '%s' "$2" | cmp -s - "$f" && exit 0; done
mkdir -p "$d/followups" && printf '%s' "$2" > "$d/followups/.$3-$$" && mv "$d/followups/.$3-$$" "$d/followups/$3-$$.md" && : > "$d/replied"`, [id, text, String(at)], `reply to the answer ${id}`);
}

/**
 * A file the user put in a chat, kept in `files/` of the artifact the chat is about, on ITS machine: the agent there
 * reads it by its path, which is the answer, and the chat shows it from there (fileUrl in artifact-view.ts).
 */
export async function keepFile(addr: string, id: string, { name, url }: ChatFile): Promise<string> {
  assertId(id);
  const [head, bytes] = url.split(';base64,');
  if (!head!.startsWith('data:') || bytes === undefined) throw new Error(`Not the bytes of a file: ${name}`);
  const [, stem = '', type = ''] = /^(.*?)(\.[A-Za-z0-9]{1,10})?$/s.exec(name) ?? [];
  const safe = stem.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+/, '').slice(-60) || 'file';
  const reason = `keep a file of a chat in ${addr}`;
  // As base64 on stdin: the command runners carry text, and an ssh host is reached the same way.
  return runIn(addr, 'sh', ['-c', `${STORE}; d="$s/$1"
[ -f "$d/meta" ] || { echo "no artifact $1 in this checkout" >&2; exit 1; }
mkdir -p "$d/files" && f="$d/files/$2" && base64 -d > "$f" && printf %s "$f"`, 'sh', id, `${safe}-${randomBytes(4).toString('hex')}${type}`], { reason, display: reason, stdin: bytes, timeout: 600_000 });
}

/** The replies in the folders of `ids`, each with its time in ms and its words, oldest first. */
export async function replies(addr: string, ids: string[]): Promise<{ id: string; at: number; text: string; legacy: boolean }[]> {
  ids.forEach(assertId);
  const out = await sh(addr, `${STORE}; for id in "$@"; do for f in "$s/$id"/followups/*.md; do [ -f "$f" ] || continue; n=\${f##*/}; printf '%s\t%s\t%s\n' "$id" "\${n%.md}" "$(base64 < "$f" | tr -d '\n')"; done; done`, ids, 'read the replies to an answer');
  return out.split('\n').filter(Boolean).map((line) => {
    const [artifact = '', stem = '', body = ''] = line.split('\t');
    const legacy = !stem.includes('-');
    const text = Buffer.from(body, 'base64').toString('utf8');
    return { id: `reply-${artifact}-${stem}`, at: Number(stem.split('-')[0]), text: legacy ? text.replace(/\n$/, '') : text, legacy };
  }).sort((a, b) => a.at - b.at);
}

/**
 * Follows what the terminal `terminalId` of the checkout at `addr` writes, line by line, until the returned function is called:
 * the file its message hook appends to (writingFile in hooks/questions.ts). One `tail -F` on the checkout's own machine, so
 * a line is here as soon as it is there. On an ssh host it ends with the next line it cannot send.
 */
export function followWriting(addr: string, terminalId: string, onText: (writing: Writing) => void): () => void {
  const { host, path } = parseCloneAddr(addr);
  const file = `"$d/writing/"${shq(`${terminalId.replace(/[^$@\w]/g, '')}.jsonl`)}`;
  const script = `cd ${shq(path)} && ${DIR} && mkdir -p "$d/writing" && : >> ${file} && exec tail -n 1 -F ${file} 2>/dev/null`;
  const child = host === null ? spawn('sh', ['-c', script], { stdio: ['ignore', 'pipe', 'pipe'] }) : spawnSsh(host, [], script);
  let pending = '', message = '', part = 0;
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop()!;
    for (const line of lines) {
      const read = JSON.parse(line) as Writing & { message: string; part: number };
      if (read.message === message && read.part <= part) continue;
      ({ message, part } = read);
      onText({ question: read.question, text: read.text });
    }
  });
  child.stderr!.on('data', (said: Buffer) => console.error(`following an answer in ${addr}:`, String(said).trim()));
  child.on('error', (err) => console.error(`following an answer in ${addr}: could not start —`, err.message));
  return () => { child.kill(); };
}

/** One file of an artifact's directory, whole. base64 on the way, because a command's output is text. */
async function bytesOf(addr: string, id: string, path: string): Promise<Buffer> {
  assertId(id);
  return Buffer.from(await sh(addr, `${STORE}; f="$s/$1"
[ -f "$f" ] || { echo "no such file in the artifact: $1" >&2; exit 1; }
[ "$(wc -c < "$f")" -le ${MAX_BYTES} ] || { echo "larger than ${MAX_BYTES} bytes; open it in the checkout instead: $1" >&2; exit 1; }
base64 < "$f"`, [`${id}/${path}`], `read artifact ${id}`), 'base64');
}

/**
 * A file of an artifact the dashboard was asked for: the kept copy (`file/…`), or
 * anything below the folder the artifact was attached
 * from (`dir/…`) — which is how a page finds what sits next to it — or a file of its chat (`files/…`). Never a
 * path that climbs out of the artifact's directory.
 */
export function file(addr: string, id: string, path: string): Promise<Buffer> {
  const parts = path.split('/');
  const inside = ['file', 'dir', 'files'].includes(parts[0]!) && parts.length > 1;
  if (!inside || parts.some((part) => !part || part === '.' || part === '..')) throw new Error(`Not a file of an artifact: ${JSON.stringify(path)}`);
  return bytesOf(addr, id, path);
}

/**
 * What an HTML artifact says, without the page around it: no styles, no code,
 * no inlined images. A report's texts and annotations are JSON in a script
 * tag (skills/…/scripts/report), and they are the point of it, so those stay.
 */
function htmlText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->|<style[\s\S]*?<\/style>|<script(?![^>]*application\/json)[\s\S]*?<\/script>/gi, ' ')
    .replace(/data:[a-z/+.-]+;base64,[A-Za-z0-9+/=]+/g, '(image)')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}

/** How many artifacts the checkout has, every version counted: what a branch change would delete. */
export async function count(addr: string): Promise<number> {
  const out = await sh(addr, `${STORE}; [ -d "$s" ] && ls "$s" | wc -l || echo 0`, [], `count the artifacts of ${addr}`);
  return Number(out.trim());
}

/**
 * The fresh artifacts of a checkout, for the in-depth judge's prompt: what the
 * agents working there chose to report, with the state of the code each one
 * describes. Never a superseded version. Empty when there are none.
 */
export async function artifactsForJudge(addr: string): Promise<string> {
  const all = await list(addr);
  const newest = all.filter((artifact) => !artifact.hidden && isFresh(artifact, all)).slice(0, JUDGE_ARTIFACTS);
  return (await Promise.all(newest.map(async (artifact) => {
    // The kept copy: what the artifact said when it was attached. The judge cannot look at a page, but it can read what one says.
    const kept = async (): Promise<string> => (await bytesOf(addr, artifact.id, `file/${artifact.file}`)).toString('utf8');
    const text = artifact.kind === 'html' ? htmlText(await kept()) : artifact.kind === 'text' ? await kept() : null;
    const state = `attached ${artifact.created}, at commit ${artifact.commit.slice(0, 12)} on ${artifact.branch}, `
      + (artifact.changedFiles ? `with ${artifact.changedFiles} uncommitted file${artifact.changedFiles === 1 ? '' : 's'}` : 'with a clean tree');
    const body = text === null ? `(${artifact.kind === 'image' ? 'an image' : 'not text'}: ${artifact.file}, ${artifact.bytes} bytes)`
      : `\`\`\`\n${text.length > JUDGE_CHARS ? `${text.slice(0, JUDGE_CHARS)}\n… (cut)` : text}\n\`\`\``;
    return `## Artifact "${artifact.title}" (${artifact.file}${artifact.versions > 1 ? `, version ${artifact.version}` : ''})\n\n${state}\n\n${body}`;
  }))).join('\n\n');
}
