// The diverging-skills tracker: keeps ~/.claude/skills, and the agents' global
// instructions ~/.claude/CLAUDE.md (one more item, of one file), the same on
// this machine and on the ssh hosts the dashboard is connected to.
//
// A skill is a directory with a SKILL.md. Each pass lists every file of every
// skill on every machine — path, checksum, time of last change. The comparison
// is always between TWO copies: this machine's and one host's. A skill whose
// files are not identical on the two is a DIFFERENCE, and the page shows one
// button per host that has any.
//
// The user decides per skill, in that host's dialog, and applies the decisions
// together: copy the skill one way or the other, delete the only copy of a
// skill the other side does not have, or
// leave the two copies as they are (which hides the difference until either
// copy changes again).
//
// Which side changed it: whenever a scan finds the two copies identical, that
// is what they AGREED on, and it is saved (data/skills-agreed.json, the text of
// each small file under data/skills-agreed/). A later difference is then one
// side's edit — copy from it — or both sides' — a copy either way would lose
// one, so the two are merged (`git merge-file` against the agreed text) when
// their edits do not overlap. With no agreed copy on record the newer side is
// recommended, and a merge keeps every line either side has.
//
// A copy makes the receiving side identical to the sending one — the files
// that differ are replaced, and a file only the receiver had is removed.
// Whatever a machine had is copied to ~/.claude/skills-backup first, before a
// copy and before a delete, so every decision can be undone by hand.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runCmd, shOn, shq } from '../lib/helpers.ts';
import { readJson, writeJson } from '../lib/json-file.ts';
import { fullDiff, lineDiff, lines } from '../lib/line-diff.ts';
import { GLOBAL_INSTRUCTIONS, HUNK_PICKS, SKILL_ACTIONS, type HunkPick, type SkillChange, type SkillDecision, type SkillDifference, type SkillFileDifference, type SkillSegment } from '../../shared/types.ts';
import { machineName } from './machine-name.ts';

const ABSENT = 'absent';
/** This machine, as a machine name. */
const HERE = '';
/** A file larger than this is not read for the dialog: it is not something to read a diff of. */
const DIFF_BYTES = 256 * 1024;
/** A copy of a large skill over a slow link. */
const INSTALL_TIMEOUT = 5 * 60 * 1000;

interface FileStat {
  /** Checksum and size. */
  id: string;
  /** Seconds. */
  mtime: number;
  /** Permission bits, octal — an installed script has to stay executable. */
  mode: string;
}

/** One machine's skills: files by path, by skill. */
type Skills = Map<string, Map<string, FileStat>>;

/** The one file of GLOBAL_INSTRUCTIONS, from ~/.claude. */
const GLOBAL_FILE = 'CLAUDE.md';
/** A file of an item, from ~/.claude: what read() takes. */
const rel = (item: string, path: string): string => (item === GLOBAL_INSTRUCTIONS ? path : `skills/${item}/${path}`);
/** An item as a sentence names it. */
const named = (item: string): string => (item === GLOBAL_INSTRUCTIONS ? item : `the skill /${item}`);

/**
 * Lists every file of every skill as `mtime mode checksum-size path`, and
 * ~/.claude/CLAUDE.md as `… CLAUDE.md`. POSIX sh,
 * and both spellings of stat: the same text runs on macOS and on Linux.
 * Read-only. What a skill installs for itself (node_modules, .git, caches) is
 * not part of the skill.
 */
const SCAN = `cd "$HOME/.claude" 2>/dev/null || exit 0
if [ -f ${GLOBAL_FILE} ]; then
  m=$(stat -L -c '%Y %a' ${GLOBAL_FILE} 2>/dev/null || stat -L -f '%m %Lp' ${GLOBAL_FILE})
  set -- $(cksum < ${GLOBAL_FILE})
  printf '%s %s-%s %s\\n' "$m" "$1" "$2" ${GLOBAL_FILE}
fi
cd skills 2>/dev/null || exit 0
for d in */; do
  d=\${d%/}
  [ -f "$d/SKILL.md" ] || continue
  find -L "$d" -type f ! -path '*/node_modules/*' ! -path '*/.git/*' ! -path '*/__pycache__/*' ! -name .DS_Store | while IFS= read -r f; do
    m=$(stat -c '%Y %a' "$f" 2>/dev/null || stat -f '%m %Lp' "$f")
    set -- $(cksum < "$f")
    printf '%s %s-%s %s\\n' "$m" "$1" "$2" "$f"
  done
done`;

/** Run a script on a machine: '' is this one. */
function runOn(machine: string, script: string, options: { reason: string; timeout?: number }): Promise<string> {
  const display = `${options.reason}${machine ? ` on ${machine}` : ''}`;
  return shOn(machine || null, script, { ...options, display });
}

/** A name that is safe as one path segment and as a shell word. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const safePath = (path: string): boolean => !path.split('/').some((part) => part === '' || part === '.' || part === '..');

function parseScan(out: string): Skills {
  const skills: Skills = new Map();
  for (const line of out.split('\n')) {
    const whole = line.match(/^(\d+) (\d+) (\S+) (\S+)$/);
    if (whole?.[4] === GLOBAL_FILE) {
      skills.set(GLOBAL_INSTRUCTIONS, new Map([[GLOBAL_FILE, { id: whole[3]!, mtime: Number(whole[1]), mode: whole[2]! }]]));
      continue;
    }
    const found = line.match(/^(\d+) (\d+) (\S+) ([^/]+)\/(.+)$/);
    if (!found) continue;
    const [, mtime, mode, id, skill, path] = found as unknown as [string, string, string, string, string, string];
    if (!SAFE_NAME.test(skill) || !safePath(path)) continue;
    skills.set(skill, (skills.get(skill) ?? new Map()).set(path, { id, mtime: Number(mtime), mode }));
  }
  return skills;
}

/** Does `run` appear in `text` as consecutive lines? */
function holds(text: string[], run: string[]): boolean {
  return text.some((_, at) => run.every((line, k) => text[at + k] === line));
}

/**
 * Where two texts differ, as `git diff --patience` finds it, on this machine:
 * each hunk's first line and length on each side, counted from 0. Patience,
 * because it anchors on the lines each text has exactly once — the longest
 * common run (and histogram, on a short file) pairs up blank lines instead, so
 * a section added on each side becomes two hunks that each swallow the line
 * between them, and "pick both" writes that line twice.
 */
async function gitHunks(left: string, right: string): Promise<{ at: number; size: number; to: number; toSize: number }[]> {
  const dir = join(tmpdir(), `skill-hunks-${randomBytes(6).toString('hex')}`);
  mkdirSync(dir, { recursive: true });
  // Each ends its last line: without that newline git calls the line changed, and "both" wrote it twice.
  const ended = (text: string): string => (!text || text.endsWith('\n') ? text : `${text}\n`);
  writeFileSync(join(dir, 'left'), ended(left));
  writeFileSync(join(dir, 'right'), ended(right));
  // Exit 1 is "they differ", which is the point; above that, it failed.
  const out = await runOn(HERE, `cd ${shq(dir)} && { git diff --no-index --no-ext-diff --no-color --patience -U0 left right; code=$?; [ $code -le 1 ] || exit $code; }`, { reason: 'split two copies of a skill file into hunks' });
  rmSync(dir, { recursive: true });
  return [...out.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map(([, a, b, c, d]) => {
    const size = b === undefined ? 1 : Number(b);
    const toSize = d === undefined ? 1 : Number(d);
    // A side with no lines in the hunk names the line it comes after.
    return { at: size ? Number(a) - 1 : Number(a), size, to: toSize ? Number(c) - 1 : Number(c), toSize };
  });
}

/**
 * The host's copy (`left`) and this machine's (`right`) as runs they share and
 * hunks between them. A hunk starts on the side that changed it since the
 * agreed copy `base`: the other side's lines are what `base` has there (an
 * empty side counts as the agreed one when the other's lines are new). With
 * no base, or where both moved away from it, a hunk keeps both.
 */
async function segments(left: string, right: string, base: string | null): Promise<SkillSegment[]> {
  const a = lines(left);
  const b = lines(right);
  const agreed = base === null ? null : lines(base);
  const isBase = (run: string[], other: string[]): boolean => (run.length ? holds(agreed!, run) : !holds(agreed!, other));
  const out: SkillSegment[] = [];
  let i = 0;
  for (const hunk of await gitHunks(left, right)) {
    if (hunk.at > i) out.push({ same: a.slice(i, hunk.at) });
    const part = { left: a.slice(hunk.at, hunk.at + hunk.size), right: b.slice(hunk.to, hunk.to + hunk.toSize) };
    const leftOld = agreed !== null && isBase(part.left, part.right);
    const rightOld = agreed !== null && isBase(part.right, part.left);
    out.push({ ...part, pick: leftOld && !rightOld ? 'right' : rightOld && !leftOld ? 'left' : 'both' });
    i = hunk.at + hunk.size;
  }
  if (i < a.length) out.push({ same: a.slice(i) });
  return out;
}

/** The text the picks make of a file's segments, one pick per hunk in order. */
function resolved(parts: SkillSegment[], picks: HunkPick[]): string {
  let hunk = 0;
  const kept = parts.flatMap((part) => {
    if ('same' in part) return part.same;
    const pick = picks[hunk++];
    return pick === 'left' ? part.left : pick === 'right' ? part.right : [...part.left, ...part.right];
  });
  return kept.length ? `${kept.join('\n')}\n` : '';
}

/** One file as a copy or a merge leaves it: its bytes, or null where it goes away. */
interface Written { path: string; bytes: Buffer | null; mode: string; mtime: number }

/** What this machine and each host last agreed on: by `host/item`, each file's id by its path. */
type Agreed = Record<string, Record<string, string>>;

/** Two copies of one item merged into one, as merged() finds it. */
interface Merge { clean: boolean; conflicts: string[]; guessed: boolean; files: Written[] }

/**
 * `here` and `there` merged against `base` with `git merge-file`, on this
 * machine: the text, or null when the two changed the same lines.
 */
async function mergeText(here: string, base: string, there: string): Promise<string | null> {
  const dir = join(tmpdir(), `skill-merge-${randomBytes(6).toString('hex')}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of [['here', here], ['base', base], ['there', there]] as const) writeFileSync(join(dir, name), text);
  // Its exit code is the number of overlaps; above 127 it failed. The markers keep the text whole: runCmd trims what it hears.
  const out = await runOn(HERE, `cd ${shq(dir)} && { echo @@BEGIN; git merge-file -p here base there; printf '\n@@EXIT %s\n' $?; }`, { reason: 'merge two copies of a skill file' });
  rmSync(dir, { recursive: true });
  const end = out.lastIndexOf('\n@@EXIT ');
  const code = Number(out.slice(end + '\n@@EXIT '.length));
  if (code > 127) throw new Error(`git merge-file failed (exit ${code}): ${out.slice(0, 500)}`);
  return code === 0 ? out.slice(out.indexOf('@@BEGIN\n') + '@@BEGIN\n'.length, end) : null;
}

export class SkillSync {
  /** What each machine's last scan found. A machine that could not be scanned has no entry and takes no part. */
  private scans = new Map<string, Skills>();
  /** Each host's differences as its dialog shows them, worked out after the scan that found them: the dialog opens on these at once. */
  private described = new Map<string, SkillDifference[]>();
  /** A host's description being worked out: a second asker waits for it rather than reading the files again. */
  private describing = new Map<string, Promise<SkillDifference[]>>();
  private readonly ignoredFile: string;
  private readonly agreedFile: string;
  /** The text of every agreed file, one file each, named by its id. */
  private readonly agreedTexts: string;

  /** `dir` is where the "ignore the difference" decisions and the agreed copies are saved. */
  constructor(dir: string) {
    this.ignoredFile = join(dir, 'skills-ignored.json');
    this.agreedFile = join(dir, 'skills-agreed.json');
    this.agreedTexts = join(dir, 'skills-agreed');
  }

  /**
   * List the skills of these machines again. Never rejects: a machine that
   * cannot be read drops out of the comparison and says why in the log —
   * guessing that it has no skills would offer to copy all of them onto it.
   */
  async scan(machines: string[]): Promise<void> {
    await Promise.all(machines.map((machine) => runOn(machine, SCAN, { reason: 'list the skills' }).then(
      (out) => { this.scans.set(machine, parseScan(out)); },
      (err: Error) => {
        this.scans.delete(machine);
        console.error(`skills: could not list them ${machine ? `on ${machine}` : `on ${machineName()}`} —`, err.message);
      },
    )));
    await this.agree();
    // Every host whose differences changed is described again now, ahead of its dialog.
    for (const host of [...this.scans.keys()].filter((machine) => machine !== HERE && (machines.includes(HERE) || machines.includes(machine)))) {
      if (this.differences(host).length && !this.ready(host)) {
        void this.describe(host).catch((err: Error) => console.error(`skills: could not read the differences with ${host} —`, err.message));
      }
    }
  }

  /** The two sides of every difference, as `skill:signature`: what a description was worked out for. */
  private key(differences: SkillDifference[]): string {
    return differences.map((difference) => `${difference.skill}:${difference.signature}`).join(',');
  }

  /** The host's description from the last scan, if it still matches what that scan found; else null. No command runs. */
  ready(host: string): SkillDifference[] | null {
    const described = this.described.get(host);
    return described && this.key(described) === this.key(this.differences(host)) ? described : null;
  }

  /** Whether two descriptions of a host show the same differences. */
  same(a: SkillDifference[], b: SkillDifference[]): boolean {
    return this.key(a) === this.key(b);
  }

  /** Stop comparing a machine. */
  forget(machine: string): void {
    this.scans.delete(machine);
    this.described.delete(machine);
  }

  /** `host/skill` → the signature of the difference the user chose to leave. */
  private ignored(): Record<string, string> {
    return readJson(this.ignoredFile, {});
  }

  private agreed(): Agreed {
    return readJson(this.agreedFile, {});
  }

  /**
   * Save what this machine and each host agree on now: every item whose two
   * copies are identical, and the text of its small files — read here, in one
   * command, only when it is new — so a later difference tells which side
   * changed, and can be merged.
   */
  private async agree(): Promise<void> {
    const here = this.scans.get(HERE);
    if (!here) return;
    const agreed = this.agreed();
    let moved = false;
    for (const [host, there] of this.scans) {
      if (host === HERE) continue;
      for (const [item, files] of here) {
        const theirs = there.get(item);
        if (!theirs || theirs.size !== files.size || [...files].some(([path, stat]) => theirs.get(path)?.id !== stat.id)) continue;
        const ids = Object.fromEntries([...files].map(([path, stat]) => [path, stat.id]));
        if (JSON.stringify(agreed[`${host}/${item}`]) === JSON.stringify(ids)) continue;
        agreed[`${host}/${item}`] = ids;
        moved = true;
      }
    }
    if (!moved) return;
    mkdirSync(this.agreedTexts, { recursive: true });
    const kept = new Set(readdirSync(this.agreedTexts));
    // Each text still missing, from this machine's copy: it is the agreed one while their ids match.
    const missing = new Map<string, string>();
    for (const [key, ids] of Object.entries(agreed)) {
      const item = key.slice(key.indexOf('/') + 1);
      for (const [path, id] of Object.entries(ids)) {
        if (!kept.has(id) && here.get(item)?.get(path)?.id === id && Number(id.split('-')[1]) <= DIFF_BYTES) missing.set(id, rel(item, path));
      }
    }
    const read = await this.read(HERE, [...new Set(missing.values())]);
    for (const [id, path] of missing) {
      const bytes = read.get(path);
      if (bytes && !bytes.includes(0)) writeFileSync(join(this.agreedTexts, id), bytes);
    }
    writeJson(this.agreedFile, agreed);
    // A text no agreement names any more is of no use.
    const used = new Set(Object.values(agreed).flatMap((ids) => Object.values(ids)));
    for (const id of readdirSync(this.agreedTexts)) if (!used.has(id)) rmSync(join(this.agreedTexts, id));
  }

  private compare(skill: string, host: string, agreedAll: Agreed = this.agreed()): SkillDifference | null {
    const here = this.scans.get(HERE)!.get(skill) ?? new Map<string, FileStat>();
    const there = this.scans.get(host)!.get(skill) ?? new Map<string, FileStat>();
    const files: SkillFileDifference[] = [...new Set([...here.keys(), ...there.keys()])].sort()
      .filter((path) => here.get(path)?.id !== there.get(path)?.id)
      .map((path) => ({ path, here: here.get(path)?.mtime ?? null, there: there.get(path)?.mtime ?? null }));
    if (!files.length) return null;
    const newest = (side: 'here' | 'there'): number => Math.max(...files.map((file) => file[side] ?? -1));
    const print = (copy: Map<string, FileStat>): string => files.map((file) => copy.get(file.path)?.id ?? ABSENT).join(' ');
    const agreed = agreedAll[`${host}/${skill}`];
    const movedOn = (copy: Map<string, FileStat>): boolean => files.some((file) => (copy.get(file.path)?.id ?? ABSENT) !== (agreed![file.path] ?? ABSENT));
    const changed: SkillChange = !agreed ? null : movedOn(here) && movedOn(there) ? 'both' : movedOn(here) ? 'here' : 'there';
    return {
      skill,
      here: here.size > 0,
      there: there.size > 0,
      newer: newest('there') > newest('here') ? 'there' : 'here',
      changed,
      // A side without the skill has no file times at all, so it is never the newer one: one rule covers both cases.
      recommended: !here.size ? 'pull' : !there.size ? 'push'
        : changed === 'here' ? 'push' : changed === 'there' ? 'pull' : changed === 'both' ? 'merge'
          : newest('there') > newest('here') ? 'pull' : 'push',
      files,
      signature: createHash('md5').update(`${print(here)}\n${print(there)}`).digest('hex').slice(0, 12),
    };
  }

  /**
   * Every skill that differs between this machine and `host`, by name —
   * without the ones the user chose to leave. No command runs. Nothing when
   * either side could not be read.
   */
  differences(host: string): SkillDifference[] {
    if (!this.scans.has(HERE) || !this.scans.has(host)) return [];
    const ignored = this.ignored();
    const agreed = this.agreed();
    return [...new Set([...this.scans.get(HERE)!.keys(), ...this.scans.get(host)!.keys()])].sort()
      .map((skill) => this.compare(skill, host, agreed))
      .filter((difference): difference is SkillDifference => !!difference && ignored[`${host}/${difference.skill}`] !== difference.signature);
  }

  /** The contents of some files of one machine's ~/.claude, by path (see rel). One command for all of them. */
  private async read(machine: string, paths: string[]): Promise<Map<string, Buffer>> {
    if (!paths.length) return new Map();
    const script = `cd "$HOME/.claude" || exit 1\n${paths.map((path, at) => `echo @@FILE ${at}; base64 < ${shq(path)}`).join('\n')}`;
    const out = await runOn(machine, script, { reason: 'read skill files' });
    const contents = new Map<string, Buffer>();
    for (const part of out.split('@@FILE ').slice(1)) {
      // No line after the last mark: that file is empty (runCmd trims). Read as file 0, it emptied another file of the skill.
      const [at = '', ...body] = part.split('\n');
      contents.set(paths[Number(at)]!, Buffer.from(body.join(''), 'base64'));
    }
    return contents;
  }

  /** The small differing files of these differences, each side's: two commands, one per machine. */
  private async texts(host: string, differences: SkillDifference[]): Promise<[Map<string, Buffer>, Map<string, Buffer>]> {
    // The size is the second half of a file's id; a big file is not read at all.
    const small = (machine: string, skill: string, path: string): boolean => {
      const stat = this.scans.get(machine)!.get(skill)?.get(path);
      return !!stat && Number(stat.id.split('-')[1]) <= DIFF_BYTES;
    };
    const wanted = (machine: string, side: 'here' | 'there'): string[] => differences.flatMap((difference) =>
      difference.files.filter((file) => file[side] !== null && small(machine, difference.skill, file.path)).map((file) => rel(difference.skill, file.path)));
    return Promise.all([this.read(HERE, wanted(HERE, 'here')), this.read(host, wanted(host, 'there'))]);
  }

  /**
   * The two copies of a skill both machines have, merged into one, file by
   * file. A file only one side changed since they agreed is that side's; one
   * both changed is merged against the agreed text. With no agreed copy on
   * record (`guessed`) the lines the two have in common stand in for it, and a
   * file only one side has is kept. Not clean when two edits overlap, or a
   * file both changed is not text, too large, or deleted on one side.
   */
  private async merged(host: string, difference: SkillDifference, mine: Map<string, Buffer>, theirs: Map<string, Buffer>): Promise<Merge> {
    const { skill } = difference;
    const agreed = this.agreed()[`${host}/${skill}`];
    const here = this.scans.get(HERE)!.get(skill)!;
    const there = this.scans.get(host)!.get(skill)!;
    const conflicts: string[] = [];
    const files: Written[] = [];
    const now = Math.floor(Date.now() / 1000);
    const text = (bytes: Buffer | undefined): string | null => (!bytes || bytes.includes(0) ? null : bytes.toString('utf8'));
    for (const { path } of difference.files) {
      const at = rel(skill, path);
      const ours = here.get(path);
      const other = there.get(path);
      const take = (stat: FileStat | undefined, contents: Map<string, Buffer>): void => {
        files.push({ path, bytes: stat ? contents.get(at) ?? null : null, mode: stat?.mode ?? '644', mtime: stat?.mtime ?? now });
        // A file to keep that was not read (too large) cannot be written from here.
        if (stat && !contents.has(at)) conflicts.push(path);
      };
      if (agreed && (ours?.id ?? ABSENT) === (agreed[path] ?? ABSENT)) { take(other, theirs); continue; }
      if (agreed && (other?.id ?? ABSENT) === (agreed[path] ?? ABSENT)) { take(ours, mine); continue; }
      if (!agreed && (!ours || !other)) { take(ours ?? other, ours ? mine : theirs); continue; }
      const a = ours && text(mine.get(at));
      const b = other && text(theirs.get(at));
      const base = agreed ? (agreed[path] ? (existsSync(join(this.agreedTexts, agreed[path]!)) ? readFileSync(join(this.agreedTexts, agreed[path]!), 'utf8') : null) : '')
        : a != null && b != null ? (fullDiff(a, b)?.filter((line) => line.kind === ' ').map((line) => `${line.text}\n`).join('') ?? null) : null;
      const result = a != null && b != null && base != null ? await mergeText(a, base, b) : null;
      if (result === null) { conflicts.push(path); continue; }
      files.push({ path, bytes: Buffer.from(result), mode: ours!.mode, mtime: now });
    }
    return { clean: !conflicts.length, conflicts, guessed: !agreed, files };
  }

  /**
   * Every differing file of a skill split into hunks (see segments), in the
   * order of `difference.files`; null when one of them cannot be split (not
   * text, too large, not read) — then the skill cannot be resolved by hand.
   */
  private async hunks(host: string, difference: SkillDifference, mine: Map<string, Buffer>, theirs: Map<string, Buffer>): Promise<SkillSegment[][] | null> {
    const agreed = this.agreed()[`${host}/${difference.skill}`];
    const text = (contents: Map<string, Buffer>, exists: boolean, path: string): string | null => {
      if (!exists) return '';
      const bytes = contents.get(path);
      return !bytes || bytes.includes(0) ? null : bytes.toString('utf8');
    };
    const out: SkillSegment[][] = [];
    for (const file of difference.files) {
      const at = rel(difference.skill, file.path);
      const left = text(theirs, file.there !== null, at);
      const right = text(mine, file.here !== null, at);
      const id = agreed?.[file.path];
      // The agreed text: '' where the file did not exist then, null where it is not on record.
      const base = !agreed ? null : !id ? '' : existsSync(join(this.agreedTexts, id)) ? readFileSync(join(this.agreedTexts, id), 'utf8') : null;
      if (left === null || right === null) return null;
      out.push(await segments(left, right, base));
    }
    return out;
  }

  /**
   * The differences with `host` for its dialog: as they stand right now —
   * scanned afresh, because the user is about to act on them — with every
   * differing file's diff, the host's text against this machine's, and whether
   * the two copies merge.
   */
  async detail(host: string): Promise<SkillDifference[]> {
    await this.scan([HERE, host]);
    return this.describe(host);
  }

  /** The differences the last scan found with `host`, with their diffs and merges (see detail): kept for its next dialog. */
  private async describe(host: string): Promise<SkillDifference[]> {
    while (this.describing.has(host)) await this.describing.get(host);
    const ready = this.ready(host);
    if (ready) return ready;
    const work = this.workOut(host).then((described) => { this.described.set(host, described); return described; })
      .finally(() => this.describing.delete(host));
    this.describing.set(host, work);
    return work;
  }

  /** The diffs, merges and hunks of every difference with `host`: one read per machine, then the work here. */
  private async workOut(host: string): Promise<SkillDifference[]> {
    const differences = this.differences(host);
    const [mine, theirs] = await this.texts(host, differences);
    /** '' for a file that is not there, null for one that is not text or was not read. */
    const text = (contents: Map<string, Buffer>, exists: boolean, path: string): string | null => {
      if (!exists) return '';
      const bytes = contents.get(path);
      return !bytes || bytes.includes(0) ? null : bytes.toString('utf8');
    };
    for (const difference of differences) {
      for (const file of difference.files) {
        const path = rel(difference.skill, file.path);
        const from = text(theirs, file.there !== null, path);
        const to = text(mine, file.here !== null, path);
        file.diff = from === null || to === null ? null : lineDiff(from, to);
      }
      const both = difference.here && difference.there;
      const merge = both ? await this.merged(host, difference, mine, theirs) : null;
      difference.merge = merge && { clean: merge.clean, conflicts: merge.conflicts, guessed: merge.guessed };
      if (both) {
        const parts = await this.hunks(host, difference, mine, theirs);
        difference.files.forEach((file, k) => { file.hunks = parts?.[k] ?? null; });
        // Both changed it, or nobody knows who did: the user goes through it hunk by hunk.
        if (parts && (difference.changed === 'both' || difference.changed === null)) difference.recommended = 'manual';
        // A file that cannot be resolved by hand, both changed it, and the edits overlap: no choice is safe enough to be the default.
        else if (difference.recommended === 'merge' && !merge?.clean) difference.recommended = '';
      }
    }
    return differences;
  }

  /** Copy the skill folder aside on `machine`, then remove it. A skill that is a link loses the link, not what it points at. */
  private async remove(machine: string, skill: string, stamp: string): Promise<void> {
    const script = skill === GLOBAL_INSTRUCTIONS ? `set -e
f="$HOME/.claude/${GLOBAL_FILE}"
[ -e "$f" ] || exit 0
mkdir -p "$HOME/.claude/skills-backup"
cp -L "$f" "$HOME/.claude/skills-backup/${GLOBAL_FILE}-${stamp}"
rm -f -- "$f"` : `set -e
d="$HOME/.claude/skills/${skill}"
[ -e "$d" ] || exit 0
mkdir -p "$HOME/.claude/skills-backup"
cp -RL "$d" "$HOME/.claude/skills-backup/${skill}-${stamp}"
if [ -L "$d" ]; then rm -f -- "$d"; else rm -rf -- "$d"; fi`;
    await runOn(machine, script, { reason: `delete ${named(skill)}` });
  }

  /**
   * Make `to`'s copy of the skill identical to `from`'s. Only the files that
   * differ travel — every other file is the same on both already — and a file
   * only `to` had is removed.
   */
  private async copy(difference: SkillDifference, from: string, to: string, stamp: string): Promise<void> {
    const { skill } = difference;
    const source = this.scans.get(from)!.get(skill)!;
    const sent = difference.files.filter((file) => source.has(file.path));
    const contents = await this.read(from, sent.map((file) => rel(skill, file.path)));
    await this.write(to, skill, difference.files.map(({ path }) => {
      const stat = source.get(path);
      return { path, bytes: stat ? contents.get(rel(skill, path))! : null, mode: stat?.mode ?? '644', mtime: stat?.mtime ?? 0 };
    }), stamp);
  }

  /**
   * Write these files of a skill on `to`, after copying what is there aside: a
   * file with no bytes is removed. GLOBAL_INSTRUCTIONS is written through, so a
   * CLAUDE.md that is a link into a dotfiles folder stays one.
   */
  private async write(to: string, skill: string, files: Written[], stamp: string): Promise<void> {
    if (skill === GLOBAL_INSTRUCTIONS) {
      const bytes = files[0]!.bytes;
      const script = `set -e
f="$HOME/.claude/${GLOBAL_FILE}"
if [ -e "$f" ]; then
  mkdir -p "$HOME/.claude/skills-backup"
  cp -L "$f" "$HOME/.claude/skills-backup/${GLOBAL_FILE}-${stamp}"
fi
${bytes ? `base64 --decode > "$f" <<'GHD_PACKED'\n${bytes.toString('base64')}\nGHD_PACKED` : 'rm -f -- "$f"'}`;
      await runOn(to, script, { reason: `write ${GLOBAL_INSTRUCTIONS}` });
      return;
    }
    const sent = files.filter((file) => file.bytes);
    const dropped = files.filter((file) => !file.bytes).map((file) => file.path);
    const stage = join(tmpdir(), `skill-sync-${randomBytes(6).toString('hex')}`);
    for (const file of sent) {
      const at = join(stage, skill, file.path);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, file.bytes!);
      chmodSync(at, parseInt(file.mode, 8));
      // The time it was last changed travels with it, so "newer" still means something after the copy.
      utimesSync(at, file.mtime, file.mtime);
    }
    mkdirSync(join(stage, skill), { recursive: true });
    const archive = join(stage, 'skill.tgz');
    // COPYFILE_DISABLE: macOS tar otherwise adds a ._ twin for every file with extended attributes.
    await runCmd('tar', ['-czf', archive, '-C', stage, skill], { env: { ...process.env, COPYFILE_DISABLE: '1' }, reason: 'pack the skill files' });
    const packed = readFileSync(archive).toString('base64');
    rmSync(stage, { recursive: true });
    // What was there is copied aside first. Then only the differing files are
    // touched — through the folder's real path, so a skill that is a symlink
    // into another directory stays one.
    const script = `set -e
d="$HOME/.claude/skills/${skill}"
if [ -e "$d" ]; then
  mkdir -p "$HOME/.claude/skills-backup"
  cp -RL "$d" "$HOME/.claude/skills-backup/${skill}-${stamp}"
else
  mkdir -p "$d"
fi
cd "$d"
${dropped.map((path) => `rm -f -- ${shq(path)}`).join('\n')}
base64 --decode <<'GHD_PACKED' | tar -xzf - --strip-components 1
${packed}
GHD_PACKED`;
    // The archive rides IN the script, as a here-document: the script itself is shOn's stdin (base64 holds no quote and no line that ends it).
    await runOn(to, script, { timeout: INSTALL_TIMEOUT, reason: `copy ${named(skill)}` });
  }

  /**
   * Carry out the user's decisions about the skills that differ between this
   * machine and `host`.
   *
   * Each decision names the difference it was made about (`signature`). The
   * two machines are read again first, and if any of those skills changed
   * since, on either side, this refuses before touching anything: the decision
   * was about something else. So does a merge whose edits overlap.
   */
  async apply(host: string, decisions: SkillDecision[]): Promise<void> {
    await this.scan([HERE, host]);
    if (!this.scans.has(HERE) || !this.scans.has(host)) throw new Error(`Could not list the skills on ${this.scans.has(HERE) ? host : machineName()}; nothing was changed. See the server log.`);
    const todo = decisions.map((decision) => {
      if (!SAFE_NAME.test(decision.skill) && decision.skill !== GLOBAL_INSTRUCTIONS) throw new Error(`Not a skill name: ${decision.skill}`);
      if (!SKILL_ACTIONS.includes(decision.action)) throw new Error(`Not something to do with a skill: ${decision.action}`);
      const difference = this.compare(decision.skill, host);
      const what = named(decision.skill);
      if (difference?.signature !== decision.signature) throw new Error(`${what} changed on ${machineName()} or on ${host} since this dialog opened. Nothing was changed. Close it and open it again.`);
      // A delete is for a skill only one side has. Two copies that differ are settled by copying one over the other.
      if (decision.action.startsWith('delete') && difference.here && difference.there) throw new Error(`Both ${machineName()} and ${host} have ${what}; copy it one way instead of deleting it.`);
      if ((decision.action === 'push' || decision.action === 'delete-here') && !difference.here) throw new Error(`${machineName()} does not have ${what}.`);
      if ((decision.action === 'pull' || decision.action === 'delete-there') && !difference.there) throw new Error(`${host} does not have ${what}.`);
      if ((decision.action === 'merge' || decision.action === 'manual') && !(difference.here && difference.there)) throw new Error(`Only one side has ${what}: copy it instead.`);
      return { ...decision, difference };
    });
    const merging = todo.filter(({ action }) => action === 'merge' || action === 'manual');
    const [mine, theirs] = await this.texts(host, merging.map(({ difference }) => difference));
    // What each merged or hand-resolved skill becomes, worked out before anything is touched.
    const merges = new Map<string, Written[]>();
    for (const { skill, action, difference, picks } of merging) {
      if (action === 'merge') {
        const merge = await this.merged(host, difference, mine, theirs);
        if (!merge.clean) throw new Error(`${named(skill)} cannot be merged: both machines changed the same lines of ${merge.conflicts.join(', ')}. Nothing was changed.`);
        merges.set(skill, merge.files);
        continue;
      }
      const parts = await this.hunks(host, difference, mine, theirs);
      if (!parts) throw new Error(`${named(skill)} has a file that is not text or is too large to resolve by hand. Nothing was changed.`);
      const counts = parts.map((file) => file.filter((part) => !('same' in part)).length);
      if (!picks || picks.length !== parts.length || picks.some((file, k) => file.length !== counts[k] || file.some((pick) => !HUNK_PICKS.includes(pick)))) {
        throw new Error(`${named(skill)}: a pick is missing for one of its hunks. Nothing was changed.`);
      }
      const here = this.scans.get(HERE)!.get(skill)!;
      const there = this.scans.get(host)!.get(skill)!;
      merges.set(skill, difference.files.map((file, k) => {
        const text = resolved(parts[k]!, picks[k]!);
        // Emptied by a pick, where one side never had it: the file goes, rather than stays as an empty one. One that is empty itself stays.
        const gone = text === '' && counts[k]! > 0 && (!here.has(file.path) || !there.has(file.path));
        return { path: file.path, bytes: gone ? null : Buffer.from(text), mode: (here.get(file.path) ?? there.get(file.path))!.mode, mtime: Math.floor(Date.now() / 1000) };
      }));
    }
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
    const ignored = this.ignored();
    await Promise.all(todo.map(({ skill, action, difference }) => {
      if (action === 'push') return this.copy(difference, HERE, host, stamp);
      if (action === 'pull') return this.copy(difference, host, HERE, stamp);
      if (action === 'merge' || action === 'manual') {
        // Each side gets only the files the merge changed for it.
        const files = merges.get(skill)!;
        const differ = (copy: Map<string, Buffer>, written: Written): boolean => {
          const was = copy.get(rel(skill, written.path));
          return written.bytes ? !was || !was.equals(written.bytes) : !!was || this.scans.get(copy === mine ? HERE : host)!.get(skill)!.has(written.path);
        };
        const forHere = files.filter((file) => differ(mine, file));
        const forThere = files.filter((file) => differ(theirs, file));
        return Promise.all([forHere.length && this.write(HERE, skill, forHere, stamp), forThere.length && this.write(host, skill, forThere, stamp)]);
      }
      if (action === 'delete-there') return this.remove(host, skill, stamp);
      if (action === 'delete-here') return this.remove(HERE, skill, stamp);
      ignored[`${host}/${skill}`] = difference.signature;
      return undefined;
    }));
    writeJson(this.ignoredFile, ignored);
    await this.scan([HERE, host]);
  }
}
