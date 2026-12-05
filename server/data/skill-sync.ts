// The diverging-skills tracker: keeps ~/.claude/skills the same on this
// machine and on the ssh hosts the dashboard is connected to.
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
// A copy makes the receiving side identical to the sending one — the files
// that differ are replaced, and a file only the receiver had is removed.
// Whatever a machine had is copied to ~/.claude/skills-backup first, before a
// copy and before a delete, so every decision can be undone by hand.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runCmd, shOn, shq } from '../lib/helpers.ts';
import { readJson, writeJson } from '../lib/json-file.ts';
import { SKILL_ACTIONS, type DiffLine, type SkillDecision, type SkillDifference, type SkillFileDifference } from '../../shared/types.ts';

const ABSENT = 'absent';
/** This machine, as a machine name. */
const HERE = '';
/** A file larger than this is not read for the dialog: it is not something to read a diff of. */
const DIFF_BYTES = 256 * 1024;
/** A copy of a large skill over a slow link. */
const INSTALL_TIMEOUT = 5 * 60 * 1000;
/** Lines of unchanged text shown around a change. */
const CONTEXT = 3;
/** Above this many line pairs a diff is not computed: the table would not fit in memory. */
const DIFF_BUDGET = 4_000_000;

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

/**
 * Lists every file of every skill as `mtime mode checksum-size path`. POSIX sh,
 * and both spellings of stat: the same text runs on macOS and on Linux.
 * Read-only. What a skill installs for itself (node_modules, .git, caches) is
 * not part of the skill.
 */
const SCAN = `cd "$HOME/.claude/skills" 2>/dev/null || exit 0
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
    const found = line.match(/^(\d+) (\d+) (\S+) ([^/]+)\/(.+)$/);
    if (!found) continue;
    const [, mtime, mode, id, skill, path] = found as unknown as [string, string, string, string, string, string];
    if (!SAFE_NAME.test(skill) || !safePath(path)) continue;
    skills.set(skill, (skills.get(skill) ?? new Map()).set(path, { id, mtime: Number(mtime), mode }));
  }
  return skills;
}

/** How `from` turns into `to`, line by line, with only the changes and a little around them. */
function lineDiff(from: string, to: string): DiffLine[] | null {
  // A final newline ends the last line; it does not start an empty one.
  const lines = (text: string): string[] => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));
  const a = lines(from);
  const b = lines(to);
  if (a.length * b.length > DIFF_BUDGET) return null;
  // lcs[i][j]: the longest common run of lines between a[i..] and b[j..].
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const all: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { all.push({ kind: ' ', text: a[i]! }); i++; j++; }
    else if (j < b.length && (i === a.length || lcs[i]![j + 1]! > lcs[i + 1]![j]!)) { all.push({ kind: '+', text: b[j]! }); j++; }
    else { all.push({ kind: '-', text: a[i]! }); i++; }
  }
  const near = all.map((_, at) => all.slice(Math.max(0, at - CONTEXT), at + CONTEXT + 1).some((line) => line.kind !== ' '));
  const shown: DiffLine[] = [];
  all.forEach((line, at) => {
    if (near[at]) shown.push(line);
    // A run of unchanged lines far from any change is one gap, which says how
    // many it stands for — so the reader of the diff can still number the lines.
    else if (at === 0 || near[at - 1]) shown.push({ kind: '@', text: String(near.indexOf(true, at) < 0 ? all.length - at : near.indexOf(true, at) - at) });
  });
  return shown;
}

export class SkillSync {
  /** What each machine's last scan found. A machine that could not be scanned has no entry and takes no part. */
  private scans = new Map<string, Skills>();
  private readonly ignoredFile: string;

  /** `dir` is where the "ignore the difference" decisions are saved. */
  constructor(dir: string) {
    this.ignoredFile = join(dir, 'skills-ignored.json');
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
        console.error(`skills: could not list them ${machine ? `on ${machine}` : 'on this machine'} —`, err.message);
      },
    )));
  }

  /** Stop comparing a machine. */
  forget(machine: string): void {
    this.scans.delete(machine);
  }

  /** `host/skill` → the signature of the difference the user chose to leave. */
  private ignored(): Record<string, string> {
    return readJson(this.ignoredFile, {});
  }

  private compare(skill: string, host: string): SkillDifference | null {
    const here = this.scans.get(HERE)!.get(skill) ?? new Map<string, FileStat>();
    const there = this.scans.get(host)!.get(skill) ?? new Map<string, FileStat>();
    const files: SkillFileDifference[] = [...new Set([...here.keys(), ...there.keys()])].sort()
      .filter((path) => here.get(path)?.id !== there.get(path)?.id)
      .map((path) => ({ path, here: here.get(path)?.mtime ?? null, there: there.get(path)?.mtime ?? null }));
    if (!files.length) return null;
    const newest = (side: 'here' | 'there'): number => Math.max(...files.map((file) => file[side] ?? -1));
    const print = (copy: Map<string, FileStat>): string => files.map((file) => copy.get(file.path)?.id ?? ABSENT).join(' ');
    return {
      skill,
      here: here.size > 0,
      there: there.size > 0,
      newer: newest('there') > newest('here') ? 'there' : 'here',
      // A side without the skill has no file times at all, so it is never the newer one: one rule covers both cases.
      recommended: newest('there') > newest('here') ? 'pull' : 'push',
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
    return [...new Set([...this.scans.get(HERE)!.keys(), ...this.scans.get(host)!.keys()])].sort()
      .map((skill) => this.compare(skill, host))
      .filter((difference): difference is SkillDifference => !!difference && ignored[`${host}/${difference.skill}`] !== difference.signature);
  }

  /** The contents of some files of one machine's skills directory, by path. One command for all of them. */
  private async read(machine: string, paths: string[]): Promise<Map<string, Buffer>> {
    if (!paths.length) return new Map();
    const script = `cd "$HOME/.claude/skills" || exit 1\n${paths.map((path, at) => `echo @@FILE ${at}; base64 < ${shq(path)}`).join('\n')}`;
    const out = await runOn(machine, script, { reason: 'read skill files' });
    const contents = new Map<string, Buffer>();
    for (const part of out.split('@@FILE ').slice(1)) {
      const end = part.indexOf('\n');
      contents.set(paths[Number(part.slice(0, end))]!, Buffer.from(part.slice(end + 1), 'base64'));
    }
    return contents;
  }

  /**
   * The differences with `host` for its dialog: as they stand right now —
   * scanned afresh, because the user is about to act on them — and with every
   * differing file's diff, the host's text against this machine's.
   */
  async detail(host: string): Promise<SkillDifference[]> {
    await this.scan([HERE, host]);
    const differences = this.differences(host);
    // The size is the second half of a file's id; a big file is not read at all.
    const small = (machine: string, skill: string, path: string): boolean => {
      const stat = this.scans.get(machine)!.get(skill)?.get(path);
      return !!stat && Number(stat.id.split('-')[1]) <= DIFF_BYTES;
    };
    const wanted = (machine: string, side: 'here' | 'there'): string[] => differences.flatMap((difference) =>
      difference.files.filter((file) => file[side] !== null && small(machine, difference.skill, file.path)).map((file) => `${difference.skill}/${file.path}`));
    const [mine, theirs] = await Promise.all([this.read(HERE, wanted(HERE, 'here')), this.read(host, wanted(host, 'there'))]);
    /** '' for a file that is not there, null for one that is not text or was not read. */
    const text = (contents: Map<string, Buffer>, exists: boolean, path: string): string | null => {
      if (!exists) return '';
      const bytes = contents.get(path);
      return !bytes || bytes.includes(0) ? null : bytes.toString('utf8');
    };
    for (const difference of differences) {
      for (const file of difference.files) {
        const path = `${difference.skill}/${file.path}`;
        const from = text(theirs, file.there !== null, path);
        const to = text(mine, file.here !== null, path);
        file.diff = from === null || to === null ? null : lineDiff(from, to);
      }
    }
    return differences;
  }

  /** Copy the skill folder aside on `machine`, then remove it. A skill that is a link loses the link, not what it points at. */
  private async remove(machine: string, skill: string, stamp: string): Promise<void> {
    const script = `set -e
d="$HOME/.claude/skills/${skill}"
[ -e "$d" ] || exit 0
mkdir -p "$HOME/.claude/skills-backup"
cp -RL "$d" "$HOME/.claude/skills-backup/${skill}-${stamp}"
if [ -L "$d" ]; then rm -f -- "$d"; else rm -rf -- "$d"; fi`;
    await runOn(machine, script, { reason: `delete the skill /${skill}` });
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
    const dropped = difference.files.filter((file) => !source.has(file.path)).map((file) => file.path);
    const contents = await this.read(from, sent.map((file) => `${skill}/${file.path}`));
    const stage = join(tmpdir(), `skill-sync-${randomBytes(6).toString('hex')}`);
    for (const file of sent) {
      const stat = source.get(file.path)!;
      const at = join(stage, skill, file.path);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, contents.get(`${skill}/${file.path}`)!);
      chmodSync(at, parseInt(stat.mode, 8));
      // The time it was last changed travels with it, so "newer" still means something after the copy.
      utimesSync(at, stat.mtime, stat.mtime);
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
    await runOn(to, script, { timeout: INSTALL_TIMEOUT, reason: `copy the skill /${skill}` });
  }

  /**
   * Carry out the user's decisions about the skills that differ between this
   * machine and `host`.
   *
   * Each decision names the difference it was made about (`signature`). The
   * two machines are read again first, and if any of those skills changed
   * since, on either side, this refuses before touching anything: the decision
   * was about something else.
   */
  async apply(host: string, decisions: SkillDecision[]): Promise<void> {
    await this.scan([HERE, host]);
    if (!this.scans.has(HERE) || !this.scans.has(host)) throw new Error(`Could not list the skills on ${this.scans.has(HERE) ? host : 'this machine'}; nothing was changed. See the server log.`);
    const todo = decisions.map((decision) => {
      if (!SAFE_NAME.test(decision.skill)) throw new Error(`Not a skill name: ${decision.skill}`);
      if (!SKILL_ACTIONS.includes(decision.action)) throw new Error(`Not something to do with a skill: ${decision.action}`);
      const difference = this.compare(decision.skill, host);
      if (difference?.signature !== decision.signature) throw new Error(`The skill /${decision.skill} changed on this machine or on ${host} since this dialog opened. Nothing was changed. Close it and open it again.`);
      // A delete is for a skill only one side has. Two copies that differ are settled by copying one over the other.
      if (decision.action.startsWith('delete') && difference.here && difference.there) throw new Error(`Both this machine and ${host} have the skill /${decision.skill}; copy it one way instead of deleting it.`);
      if ((decision.action === 'push' || decision.action === 'delete-here') && !difference.here) throw new Error(`This machine does not have the skill /${decision.skill}.`);
      if ((decision.action === 'pull' || decision.action === 'delete-there') && !difference.there) throw new Error(`${host} does not have the skill /${decision.skill}.`);
      return { ...decision, difference };
    });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
    const ignored = this.ignored();
    await Promise.all(todo.map(({ skill, action, difference }) => {
      if (action === 'push') return this.copy(difference, HERE, host, stamp);
      if (action === 'pull') return this.copy(difference, host, HERE, stamp);
      if (action === 'delete-there') return this.remove(host, skill, stamp);
      if (action === 'delete-here') return this.remove(HERE, skill, stamp);
      ignored[`${host}/${skill}`] = difference.signature;
      return undefined;
    }));
    writeJson(this.ignoredFile, ignored);
    await this.scan([HERE, host]);
  }
}
