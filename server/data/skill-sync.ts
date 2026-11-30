// The diverging-skills tracker: keeps ~/.claude/skills the same on this
// machine and on every ssh host the dashboard is connected to.
//
// A skill is a directory with a SKILL.md. Each pass lists every file of every
// skill on every machine — path, checksum, time of last change — and a skill
// whose files are not identical everywhere is a CONFLICT, which the page shows
// as a button in the nav.
//
// Resolving is per FILE, and the newest version of each file is the default:
//
// - Usually one machine was edited and the rest still hold the old copy. Then
//   one machine has the newest version of every file that differs (`ahead`),
//   and approving means "install that copy everywhere".
// - When two machines were each edited, no copy is ahead. The picker lists
//   every differing file with its versions, newest preselected, each older one
//   with its diff; the user flips the files where the older text should win,
//   and the combination is installed everywhere — including on the machines
//   that contributed to it.
//
// Either way the result is ONE set of files, installed on every machine that
// does not already have exactly that. What a machine had before is copied to
// ~/.claude/skills-backup first, so an approval can be undone by hand.
//
// A skill missing from a machine is the same case as an old copy: every file
// is 'absent' there, and absent is older than anything.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runCmd, shOn, shq } from '../lib/helpers.ts';
import { readJson, writeJson } from '../lib/json-file.ts';
import type { DiffLine, SkillConflict, SkillFileConflict, SkillFileVersion, SkillVariant } from '../../shared/types.ts';

const ABSENT = 'absent';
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
function runOn(machine: string, script: string, options: { stdin?: string; reason: string; timeout?: number }): Promise<string> {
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
    else if (near[at - 1]) shown.push({ kind: '@', text: '' });
  });
  return shown;
}

export class SkillSync {
  /** What each machine's last scan found. A machine that could not be scanned has no entry and takes no part. */
  private scans = new Map<string, Skills>();
  private readonly ignoredFile: string;

  /** `dir` is where the "keep them different" decisions are saved. */
  constructor(dir: string) {
    this.ignoredFile = join(dir, 'skills-ignored.json');
  }

  /**
   * List the skills of these machines again. Never rejects: a machine that
   * cannot be read drops out of the comparison and says why in the log —
   * guessing that it has no skills would offer to install all of them on it.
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

  private ignored(): Record<string, string> {
    return readJson(this.ignoredFile, {});
  }

  /** Leave this exact divergence alone. Any later change to the skill, on any machine, brings the conflict back. */
  ignore(skill: string, signature: string): void {
    writeJson(this.ignoredFile, { ...this.ignored(), [skill]: signature });
  }

  private compare(skill: string, machines: string[]): SkillConflict | null {
    const copies = machines.map((machine) => this.scans.get(machine)!.get(skill) ?? new Map<string, FileStat>());
    const paths = [...new Set(copies.flatMap((copy) => [...copy.keys()]))].sort();
    const files: SkillFileConflict[] = [];
    for (const path of paths) {
      const versions = new Map<string, SkillFileVersion>();
      machines.forEach((machine, at) => {
        const stat = copies[at]!.get(path);
        const id = stat?.id ?? ABSENT;
        const version = versions.get(id) ?? { id, machines: [], mtime: null };
        version.machines.push(machine);
        if (stat) version.mtime = Math.max(version.mtime ?? 0, stat.mtime);
        versions.set(id, version);
      });
      if (versions.size === 1) continue;
      // Newest first; absent is older than anything.
      files.push({ path, versions: [...versions.values()].sort((a, b) => (b.mtime ?? -1) - (a.mtime ?? -1)) });
    }
    if (!files.length) return null;
    const prints = copies.map((copy) => files.map((file) => copy.get(file.path)?.id ?? ABSENT).join(' '));
    const variants = new Map<string, SkillVariant>();
    machines.forEach((machine, at) => {
      const variant = variants.get(prints[at]!) ?? { machines: [], missing: copies[at]!.size === 0 };
      variant.machines.push(machine);
      variants.set(prints[at]!, variant);
    });
    const newest = files.map((file) => file.versions[0]!.id).join(' ');
    return {
      skill,
      machines,
      variants: [...variants.values()],
      files,
      ahead: variants.get(newest)?.machines ?? null,
      signature: createHash('md5').update(JSON.stringify([...variants.keys()].sort())).digest('hex').slice(0, 12),
    };
  }

  /** The machines among `wanted` that were scanned, in that order. */
  private scanned(wanted: string[]): string[] {
    return wanted.filter((machine) => this.scans.has(machine));
  }

  /** One skill's conflict as it stands right now — scanned afresh, because the user is about to act on it. null when it no longer differs. */
  private async current(skill: string, wanted: string[]): Promise<SkillConflict | null> {
    await this.scan(wanted);
    const machines = this.scanned(wanted);
    return machines.length < 2 ? null : this.compare(skill, machines);
  }

  /** Every skill that differs between these machines, by name — without the ones the user chose to keep different. */
  conflicts(wanted: string[]): SkillConflict[] {
    const machines = this.scanned(wanted);
    if (machines.length < 2) return [];
    const ignored = this.ignored();
    const skills = [...new Set(machines.flatMap((machine) => [...this.scans.get(machine)!.keys()]))].sort();
    return skills
      .map((skill) => this.compare(skill, machines))
      .filter((conflict): conflict is SkillConflict => !!conflict && ignored[conflict.skill] !== conflict.signature);
  }

  /** The contents of some files of one machine's skills directory, by path. One command for all of them. */
  private async read(machine: string, paths: string[]): Promise<Map<string, Buffer>> {
    const script = `cd "$HOME/.claude/skills" || exit 1\n${paths.map((path, at) => `echo @@FILE ${at}; base64 < ${shq(path)}`).join('\n')}`;
    const out = await runOn(machine, script, { reason: 'read skill files' });
    const contents = new Map<string, Buffer>();
    for (const part of out.split('@@FILE ').slice(1)) {
      const end = part.indexOf('\n');
      contents.set(paths[Number(part.slice(0, end))]!, Buffer.from(part.slice(end + 1), 'base64'));
    }
    return contents;
  }

  /** The versions of `files` named by `pick` (one id per file), each read from the first machine that has it. */
  private async contents(skill: string, files: SkillFileConflict[], pick: (file: SkillFileConflict) => string[]): Promise<Map<string, Buffer>> {
    const wanted = new Map<string, { path: string; key: string }[]>();
    for (const file of files) {
      for (const id of pick(file)) {
        if (id === ABSENT) continue;
        const machine = file.versions.find((version) => version.id === id)!.machines[0]!;
        wanted.set(machine, [...(wanted.get(machine) ?? []), { path: `${skill}/${file.path}`, key: `${file.path}\0${id}` }]);
      }
    }
    const found = new Map<string, Buffer>();
    await Promise.all([...wanted].map(async ([machine, entries]) => {
      const read = await this.read(machine, entries.map((entry) => entry.path));
      for (const entry of entries) found.set(entry.key, read.get(entry.path)!);
    }));
    return found;
  }

  /**
   * One conflict for the dialog: as it stands right now, and with the diff of
   * every older version against the newest. null when the skill no longer differs.
   */
  async detail(skill: string, wanted: string[]): Promise<SkillConflict | null> {
    const conflict = await this.current(skill, wanted);
    if (!conflict) return null;
    const contents = await this.contents(skill, conflict.files, (file) => file.versions.map((version) => version.id));
    const text = (file: SkillFileConflict, id: string): string | null => {
      if (id === ABSENT) return '';
      const bytes = contents.get(`${file.path}\0${id}`)!;
      return bytes.includes(0) ? null : bytes.toString('utf8');
    };
    for (const file of conflict.files) {
      const newest = text(file, file.versions[0]!.id);
      file.diffs = Object.fromEntries(file.versions.slice(1).map((version) => {
        const older = text(file, version.id);
        return [version.id, newest === null || older === null ? null : lineDiff(older, newest)];
      }));
    }
    return conflict;
  }

  /**
   * Make the skill identical everywhere: for each differing file the version
   * `picks` names — one id per file of the conflict, in its order; the newest
   * where it names none — installed on every machine
   * that does not already hold exactly that combination.
   *
   * `signature` is the conflict the user was looking at. If the skill changed
   * since, on any machine, this refuses: the approval was for something else.
   *
   * Returns the machines that were changed.
   */
  async install(skill: string, signature: string, picks: (string | undefined)[], wanted: string[]): Promise<string[]> {
    if (!SAFE_NAME.test(skill)) throw new Error(`Not a skill name: ${skill}`);
    const conflict = await this.current(skill, wanted);
    if (!conflict) return [];
    if (conflict.signature !== signature) throw new Error(`The skill /${skill} changed on some machine since this dialog opened. Close it and open it again.`);
    const chosen = new Map<string, string>();
    for (const [at, file] of conflict.files.entries()) {
      const id = picks[at] ?? file.versions[0]!.id;
      if (!file.versions.some((version) => version.id === id)) throw new Error(`No such version of ${file.path}: ${id}`);
      chosen.set(file.path, id);
    }
    if (chosen.get('SKILL.md') === ABSENT) throw new Error('A skill without its SKILL.md is not a skill. To remove a skill, delete its folder on each machine.');
    const targets = conflict.machines.filter((machine) => {
      const copy = this.scans.get(machine)!.get(skill);
      return conflict.files.some((file) => (copy?.get(file.path)?.id ?? ABSENT) !== chosen.get(file.path));
    });
    if (!targets.length) return [];

    // The chosen files, as an archive. Only the files that differ travel: every
    // other file of the skill is the same everywhere already.
    const contents = await this.contents(skill, conflict.files, (file) => [chosen.get(file.path)!]);
    const stage = join(tmpdir(), `skill-sync-${randomBytes(6).toString('hex')}`);
    const kept = conflict.files.filter((file) => chosen.get(file.path) !== ABSENT);
    for (const file of kept) {
      const id = chosen.get(file.path)!;
      const version = file.versions.find((entry) => entry.id === id)!;
      const stat = this.scans.get(version.machines[0]!)!.get(skill)!.get(file.path)!;
      const to = join(stage, skill, file.path);
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, contents.get(`${file.path}\0${id}`)!);
      chmodSync(to, parseInt(stat.mode, 8));
      // The time it was last changed travels with it, so "newest" still means something after the install.
      utimesSync(to, version.mtime!, version.mtime!);
    }
    mkdirSync(join(stage, skill), { recursive: true });
    const archive = join(stage, 'skill.tgz');
    // COPYFILE_DISABLE: macOS tar otherwise adds a ._ twin for every file with extended attributes.
    await runCmd('tar', ['-czf', archive, '-C', stage, skill], { env: { ...process.env, COPYFILE_DISABLE: '1' }, reason: 'pack the chosen skill files' });
    const packed = readFileSync(archive).toString('base64');
    rmSync(stage, { recursive: true });

    const dropped = conflict.files.filter((file) => chosen.get(file.path) === ABSENT).map((file) => file.path);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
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
base64 --decode | tar -xzf - --strip-components 1`;
    await Promise.all(targets.map((machine) => runOn(machine, script, { stdin: packed, timeout: INSTALL_TIMEOUT, reason: `install the skill /${skill}` })));
    await this.scan(wanted);
    return targets;
  }
}
