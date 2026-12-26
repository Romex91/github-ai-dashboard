import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { homedir } from 'node:os';
import { gitDirs, type GitDirs } from '../lib/git-dir.ts';
import { runCmd, runIn, shOn, shq, ssh } from '../lib/helpers.ts';
import { MACHINE_NAME_SH, machineName } from './machine-name.ts';
import { cloneAddr, parseCloneAddr, shownPath, type Clone, type CloneIndex, type DivergeStatus, type Scan, type ScannedClone } from '../../shared/types.ts';

/** A checkout on one of these has no PR to summarise, and nothing to diff against. */
export const DEFAULT_BRANCHES = ['main', 'master', 'develop', 'development'];

// Handles https://github.com/org/repo.git, git@github.com:org/repo.git, and the same through an ssh alias (git@work:org/repo).
// A folder, or a host with a full name that is not GitHub's, is no GitHub repo: a clone of ~/slow/shakaperf was looked for there as "slow/shakaperf" (2026-12-25).
function extractRepoFromRemote(remote: string): string | null {
  const [, host = '', repo = null] = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+(?=\/))?[:/]([^/~]+\/[^/]+?)(?:\.git)?\/?$/.exec(remote) ?? [];
  return !host.includes('.') || /github/i.test(host) ? repo : null;
}

/**
 * What a checkout is listed under: its origin's `org/repo`, or — with no origin
 * a repo can be read from — the folder's own name. That one has no `/`, so it
 * never meets a GitHub repo's key, and no PR row ever finds it as a clone.
 */
const listedUnder = (originUrl: string, dir: string): string => extractRepoFromRemote(originUrl) ?? basename(dir);

/** A checkout listed under its folder's name: there is nothing on GitHub to ask about it. */
export const isLocalOnly = (repo: string): boolean => !repo.includes('/');

/** A file under .git, read straight off the disk rather than through a spawned `git`. */
function readGitFile(gitDir: string, name: string): string | null {
  const path = join(gitDir, name);
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

function readOriginUrl(gitDir: string): string | null {
  return readGitFile(gitDir, 'config')?.match(/\[remote "origin"\][^\[]*?url\s*=\s*(.+)/)?.[1]?.trim() ?? null;
}

// null means detached HEAD.
function readCurrentBranch(gitDir: string): string | null {
  return readGitFile(gitDir, 'HEAD')?.trim().match(/^ref: refs\/heads\/(.+)$/)?.[1] ?? null;
}

function readRef(gitDir: string, ref: string): string | null {
  const loose = readGitFile(gitDir, ref);
  if (loose !== null) return loose.trim();
  const packed = new RegExp(`^([0-9a-f]{40})\\s+${ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm');
  return readGitFile(gitDir, 'packed-refs')?.match(packed)?.[1] ?? null;
}

/** A branch's local head and its origin tracking head in the local clone at `path`, read off the disk. A host's clones: readHostHeads. */
function readHeads(path: string, branch: string): { localHead: string | null; trackingHead: string | null } {
  const dirs = gitDirs(path);
  if (!dirs) throw new Error(`${path} is no longer a git checkout. Reload the page.`);
  return { localHead: readRef(dirs.common, `refs/heads/${branch}`), trackingHead: readRef(dirs.common, `refs/remotes/origin/${branch}`) };
}

/** What one clone on a host says about the PR's branch: both heads, and the divergence against each candidate remote head. */
interface HostHeads { localHead: string | null; trackingHead: string | null; vsRemote: DivergeStatus | null; vsTracking: DivergeStatus | null }

/**
 * readHeads() and checkDivergence() for every clone of the repo on one host, in
 * ONE ssh call. One call per clone was 13 round trips a row for a repo cloned
 * eleven times on one host — seconds a row away from the host's network, and
 * every row's scan waits for the one before it. The checks are the same:
 * against `headSha` (or the tracking ref when there is none), then against the
 * tracking ref. A clone that cannot be read fails the whole call, as one failed
 * command failed the scan before.
 */
async function readHostHeads(host: string, paths: string[], branch: string, headSha: string | null): Promise<Map<string, HostHeads>> {
  const script = `b=${shq(branch)}; h=${shq(headSha ?? '')}; failed=0
div() {
  if [ -z "$1" ] || [ -z "$2" ] || [ "$1" = "$2" ]; then echo -; return; fi
  if ! git cat-file -t "$2" >/dev/null 2>&1; then echo -; return; fi
  if git merge-base --is-ancestor "$2" "$1" 2>/dev/null; then echo ahead
  elif git merge-base --is-ancestor "$1" "$2" 2>/dev/null; then echo behind
  else echo diverged; fi
}
for p in ${paths.map(shq).join(' ')}; do
  if cd "$p"; then
    l=$(git rev-parse -q --verify "refs/heads/$b"); t=$(git rev-parse -q --verify "refs/remotes/origin/$b"); r=\${h:-$t}
    printf '%s\t%s\t%s\t%s\t%s\n' "$p" "$l" "$t" "$(div "$l" "$r")" "$(div "$l" "$t")"
  else failed=1; fi
done
exit $failed`;
  const out = await shOn(host, script, { reason: `branch heads: ${branch}`, display: `ssh ${host} <branch heads of ${paths.length} clones: ${branch}>` });
  const status = (word: string | undefined): DivergeStatus | null => (word === 'ahead' || word === 'behind' || word === 'diverged' ? word : null);
  return new Map(out.split('\n').filter(Boolean).map((line) => {
    const [path = '', local, tracking, vsRemote, vsTracking] = line.split('\t');
    return [path, { localHead: local || null, trackingHead: tracking || null, vsRemote: status(vsRemote), vsTracking: status(vsTracking) }];
  }));
}

// null means the heads match or one of them is missing.
export async function checkDivergence(
  cwd: string,
  localHead: string | null,
  remoteHead: string | null,
): Promise<DivergeStatus | null> {
  if (!localHead || !remoteHead || localHead === remoteHead) return null;
  const succeeds = (...args: string[]) => runIn(cwd, 'git', args, { reason: 'check branch divergence' }).then(() => true, () => false);
  // If the remote commit doesn't exist locally, we can't determine the relationship
  if (!await succeeds('cat-file', '-t', remoteHead)) return null;
  if (await succeeds('merge-base', '--is-ancestor', remoteHead, localHead)) return 'ahead';
  return await succeeds('merge-base', '--is-ancestor', localHead, remoteHead) ? 'behind' : 'diverged';
}

// No depth limit, but stops descending once a directory has a .git — nested
// repos inside a checkout are not reported.
function findGitRepos(dir: string, skipDirs: Set<string>, gitDirs: string[]): void {
  let entries;
  // Walking all of $HOME hits dirs the user cannot read (permissions, dead
  // symlinks, sockets). That is a normal condition of the walk, not an app
  // error: skip the dir and keep going.
  // eslint-disable-next-line no-restricted-syntax -- see above
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || skipDirs.has(e.name)) continue;
    const full = join(dir, e.name);
    if (ignored(full, machineName())) continue;
    if (existsSync(join(full, '.git'))) gitDirs.push(full);
    else findGitRepos(full, skipDirs, gitDirs);
  }
}

/**
 * A checkout or worktree whose path holds this word is a throwaway an agent
 * made: the dashboard never walks into it, lists it or reads it. The skill
 * (SKILL.md, "Throwaway checkouts") tells agents to name theirs so.
 */
const IGNORED_MARK = 'ignored-by-dashboard';
/**
 * One piece of a path to ignore. Written `name:piece` it is that machine's only
 * (`mac:~/scratch`, `linux-fast:/srv/tmp`): the machine as every dashboard
 * names it (machine-name.ts), and a leading `~` stands for any home. Without a
 * name it is every machine's. One with a character that means something in a
 * regex is a regex, which a checkout's path or a folder above it matches.
 */
interface Piece { machine: string | null; piece: string; regex: RegExp | null }
/** What makes a piece a regex, and the quote a host's search could not carry. */
const REGEX_PIECE = /['\\^$.*+?()[\]{}|]/;
const MACHINE_PIECE = /^([A-Za-z0-9._-]+):(.+)$/;
const pieceOf = (typed: string): Piece => {
  const named = typed.match(MACHINE_PIECE);
  const piece = named ? named[2]!.replace(/^~/, '') : typed;
  return { machine: named?.[1] ?? null, piece, regex: REGEX_PIECE.test(piece) ? new RegExp(piece) : null };
};
/** The mark, and what the user typed in the tray's Settings (ignored-checkouts.ts): the same rule for both. */
let ignoredPieces: readonly Piece[] = [pieceOf(IGNORED_MARK)];
/** Whether `path`, a path ON `machine`, is ignored there. */
const ignored = (path: string, machine: string): boolean =>
  ignoredPieces.some(({ machine: only, piece, regex }) => (!only || only === machine) && (regex ? withFoldersAbove(path).some((at) => regex.test(at)) : path.includes(piece)));
/** `/a/b/c`, `/a/b` and `/a`: a folder that `_old$` ignores takes the checkouts in it along, on a host too, where a search finds those first. */
const withFoldersAbove = (path: string): string[] => path.split('/').slice(1).map((_, n, parts) => `/${parts.slice(0, n + 1).join('/')}`);

/**
 * From now on, also never walk into, list or read a checkout whose path holds
 * one of `pieces` — here and on every ssh host. Takes effect at the next walk;
 * the caller walks again. Throws on a regex that is not one, naming it.
 */
export function ignoreCheckouts(pieces: readonly string[]): void {
  ignoredPieces = [IGNORED_MARK, ...pieces].map(pieceOf);
}

// Top-level dirs under $HOME that never contain user git checkouts. Shared with
// twin-servers/stage-checkouts.mjs so both repo scanners skip the same dirs.
export const SKIP_HOME_DIRS = new Set(['Downloads', 'Documents', 'Desktop', 'Library', 'Music', 'Movies', 'Pictures', 'Public', 'Applications', 'node_modules', '.Trash']);

// Keyed by the "org/repo" remote lowercased (a folder's name for a checkout with no GitHub remote), so lookups must lowercase too.
function addClone(index: CloneIndex, remoteRepo: string, clone: Clone, machine: string): void {
  unread.delete(clone.path);
  if (ignored(parseCloneAddr(clone.path).path, machine)) return;
  const key = remoteRepo.toLowerCase();
  index.set(key, [...(index.get(key) || []), clone]);
}

/** How many changed files are looked at for the time of the last edit: a checkout with thousands of them is not read file by file. */
const EDITED_FILES = 50;

/** One checkout as it is right now: which repo it is a clone of (listedUnder), its branch and what is changed in it. */
async function readClone({ dir, own, common }: GitDirs & { dir: string }): Promise<{ remoteRepo: string; clone: Clone }> {
  const originUrl = readOriginUrl(common) ?? '';
  const remoteRepo = listedUnder(originUrl, dir);
  const currentBranch = readCurrentBranch(own);
  // `--no-optional-locks`: a plain `git status` may write .git/index, which the home watch (home-watch.ts) answers by reading the checkout again — for ever.
  const status = await runCmd('git', ['--no-optional-locks', 'status', '--porcelain'], { cwd: dir, reason: `dirty check: ${remoteRepo}` });
  // runCmd trims: a first line ` M name` has lost its space, and its name would be read one letter short.
  const changedFiles = status ? status.split('\n').map((line) => (/^\S \S/.test(line) ? ` ${line}` : line)) : [];
  // The newest commit on any local branch. `--branches` and not HEAD: a clone with no commit yet then answers nothing instead of failing.
  const committed = Number(await runCmd('git', ['log', '-1', '--format=%ct', '--branches'], { cwd: dir, reason: `last commit: ${remoteRepo}` })) * 1000;
  // A renamed file reads `old -> new`; one whose name git had to quote is not found, and does not count.
  const saved = changedFiles.slice(0, EDITED_FILES).map((line) => statSync(join(dir, line.slice(3).split(' -> ').pop()!), { throwIfNoEntry: false })?.mtimeMs ?? 0);
  const localHead = currentBranch ? readRef(common, `refs/heads/${currentBranch}`) : null;
  const trackingHead = currentBranch ? readRef(common, `refs/remotes/origin/${currentBranch}`) : null;
  const unpushed = !!localHead && !!trackingHead && localHead !== trackingHead
    && !!await runCmd('git', ['rev-list', '-n', '1', `${trackingHead}..${localHead}`], { cwd: dir, reason: `unpushed commits: ${remoteRepo}` });
  const clone: Clone = {
    path: dir,
    shown: shownPath(machineName(), homedir(), dir),
    originUrl,
    linked: own !== common,
    currentBranch,
    dirty: !!status,
    changedFiles,
    lastEditAt: Math.max(committed, ...saved) || null,
    localHead,
    trackingHead,
    unpushed,
  };
  return { remoteRepo, clone };
}

/** readClone() for each of `dirs` that is a checkout. A linked worktree whose main one was deleted is none: git refuses every command there. */
const readClones = (dirs: string[]): Promise<{ remoteRepo: string; clone: Clone }[]> =>
  Promise.all(dirs.flatMap((dir) => { const git = gitDirs(dir); return git ? [readClone({ dir, ...git })] : []; }));

/** A checkout git cannot read (a damaged index) is said in the console and left out: it took the whole dashboard with it (2026-12-25). */
const leftOut = (path: string, why: string): void => {
  unread.add(path);
  console.error(`checkout ${path}: git cannot read it, so it is not listed — ${why}`);
};
/** The checkouts left out at their last read: there, though no list has them. */
export const unread = new Set<string>();

/** The paths of the clones of `repo` that `index` lists. */
export const clonePaths = (index: CloneIndex, repo: string): string[] => (index.get(repo.toLowerCase()) ?? []).map((clone) => clone.path);

/**
 * Put what was just read about the checkouts at `paths` into `index`: each of
 * them leaves the repo it was listed under (its origin may point elsewhere
 * now, or it may be gone), and the ones `found` has are listed again. One
 * synchronous step, so a reader never sees a checkout half moved.
 */
function replaceClones(index: CloneIndex, paths: string[], found: { remoteRepo: string; clone: Clone }[], machine: string): void {
  const leaving = new Set(paths);
  for (const [key, clones] of index) {
    const kept = clones.filter((clone) => !leaving.has(clone.path));
    if (kept.length !== clones.length) {
      if (kept.length) index.set(key, kept);
      else index.delete(key);
    }
  }
  for (const repo of found) addClone(index, repo.remoteRepo, repo.clone, machine);
}

/** A checkout nested inside one `index` already lists: the walk does not report those, so neither does a re-read. */
const nestedIn = (index: CloneIndex, path: string): boolean =>
  [...index.values()].flat().some((clone) => path.startsWith(clone.path + '/'));

/**
 * Read the checkouts at these directories of this machine again, and only
 * them: what the home watch saw change (one appeared, went away or switched
 * branch), or the clones of one repo the checkout dialog is about to show.
 * A directory with no `.git` left leaves the index.
 */
export async function rereadClones(index: CloneIndex, dirs: string[]): Promise<void> {
  const wanted = [...new Set(dirs)].filter((dir) => !ignored(dir, machineName()) && !nestedIn(index, dir));
  const found = await readClones(wanted);
  replaceClones(index, wanted, found, machineName());
}

export async function buildCloneIndex(): Promise<CloneIndex> {
  const home = homedir();
  const index: CloneIndex = new Map();
  if (!existsSync(home)) return index;

  const dirs: string[] = [];
  findGitRepos(home, SKIP_HOME_DIRS, dirs);

  // Awaited in walk order, so the index lists a repo's clones in that order.
  const found = (await Promise.all(dirs.map((dir) => readClones([dir]).catch((err: Error) => { leftOut(dir, err.message); return []; })))).flat();
  for (const repo of found) addClone(index, repo.remoteRepo, repo.clone, machineName());

  console.log(`Clone index: ${dirs.length} repos scanned, ${index.size} unique remotes`);
  return index;
}

/** One ssh host's walk: its home directory and the clones under it. */
export interface HostWalk {
  host: string;
  /** The host's name, as every dashboard names it (machine-name.ts); '' before its first walk. */
  name: string;
  home: string;
  index: CloneIndex;
}

/**
 * The walk, as the shell script a remote machine runs. Same rules as
 * findGitRepos above: all of $HOME, no dot-directories, none of SKIP_HOME_DIRS,
 * and nothing nested inside a checkout. One record per clone, fields split by
 * the ASCII unit separator and records by the record separator, because a
 * `git status` is many lines and a path may hold anything else.
 *
 * READ-ONLY, deliberately: `--no-optional-locks` keeps even `git status` from
 * refreshing the index of a machine that only asked to be looked at.
 */
/** Prints the `.git` paths it is given, all but those whose checkout, or a folder above it, one of its arguments matches: `ignored()`, on a host. */
const DROP_IGNORED = 'my @ignored = map { eval { qr/$_/ } // () } splice @ARGV; '
  + 'LINE: while (my $git = <STDIN>) { (my $at = $git) =~ s{/\\.git\\n?\\z}{}; while ($at ne "") { for my $re (@ignored) { next LINE if $at =~ $re } $at =~ s{/[^/]*\\z}{} or last } print $git }';
/**
 * Lists the `.git` of every checkout under $HOME, one per line, as the
 * ignored pieces stand now: a plain one is not walked into, and what a regex
 * ignores is dropped from the list before anything in it is read. Exported for
 * host-watch.ts, which runs it on the host to notice a checkout appear or go.
 */
export const hostFindGits = (): string => {
  // perl: its regexes are JavaScript's, while `find` and `grep` differ in theirs from host to host.
  const drop = (pieces: readonly Piece[]) => { const regexes = pieces.filter(({ regex }) => regex).map(({ piece }) => shq(piece)); return regexes.length ? ` | perl -e ${shq(DROP_IGNORED)} -- ${regexes.join(' ')}` : ''; };
  const everyMachines = ignoredPieces.filter(({ machine }) => !machine);
  const prune = (pieces: readonly Piece[]) => pieces.filter(({ regex }) => !regex).map(({ piece }) => `-o -path '*${piece}*'`).join(' ');
  const machines = [...new Set(ignoredPieces.flatMap(({ machine }) => (machine ? [machine] : [])))];
  // The pieces of every machine, plus the ones naming THIS host: which that is, the host says itself.
  const find = (own: readonly Piece[]) => `find "$HOME" -mindepth 1 \\( -name .git -print -prune \\) -o \\( \\( -name '.*' ${[...SKIP_HOME_DIRS].map((dir) => `-o -name '${dir}'`).join(' ')} ${prune([...everyMachines, ...own])} \\) -prune \\) 2>/dev/null${drop([...everyMachines, ...own])}`;
  if (!machines.length) return find([]);
  return `case "$(${MACHINE_NAME_SH})" in ${machines.map((name) => `'${name}') ${find(ignoredPieces.filter(({ machine }) => machine === name))} ;;`).join(' ')} *) ${find([])} ;; esac`;
};

/** The rest of the record of a checkout git cannot read: empty fields, and a status no `git status` prints. */
const BROKEN = `${'\\037'.repeat(8)}!`;

/** Reads checkout directories, one per line, and prints one record for each: with no origin, an empty url. */
const HOST_RECORDS = `while IFS= read -r d; do
      [ -e "$d/.git" ] || continue
      linked=
      if [ -f "$d/.git" ]; then
        # A linked worktree. One whose main one was deleted is no checkout: git refuses every command there.
        own=$(git -C "$d" rev-parse --absolute-git-dir 2>/dev/null) || continue
        if [ -f "$own/commondir" ]; then linked=1; fi
      fi
      url=$(git -C "$d" config --get remote.origin.url 2>/dev/null)
      branch=$(git -C "$d" symbolic-ref -q --short HEAD 2>/dev/null)
      head=; tracking=; unpushed=
      if [ -n "$branch" ]; then
        head=$(git -C "$d" rev-parse -q --verify "refs/heads/$branch" 2>/dev/null)
        tracking=$(git -C "$d" rev-parse -q --verify "refs/remotes/origin/$branch" 2>/dev/null)
      fi
      if [ -n "$head" ] && [ -n "$tracking" ] && [ "$head" != "$tracking" ]; then
        unpushed=$(git -C "$d" rev-list -n 1 "$tracking..$head") || { printf '\\036%s${BROKEN}' "$d"; continue; }
      fi
      status=$(git -C "$d" --no-optional-locks status --porcelain) || { printf '\\036%s${BROKEN}' "$d"; continue; }
      edited=$({ git -C "$d" log -1 --format=%ct --branches 2>/dev/null; printf '%s\\n' "$status" | cut -c4- | head -n ${EDITED_FILES} | while IFS= read -r f; do date -r "$d/\${f##* -> }" +%s 2>/dev/null; done; } | sort -n | tail -n 1)
      printf '\\036%s\\037%s\\037%s\\037%s\\037%s\\037%s\\037%s\\037%s\\037%s' "$d" "$url" "$linked" "$branch" "$head" "$tracking" "$unpushed" "$edited" "$status"
    done`;

// First the home directory and the machine's name, then a record per checkout.
const HOST_HEAD = `printf '%s\\037%s' "$HOME" "$(${MACHINE_NAME_SH})"`;

const hostWalkScript = (): string => `
cd "$HOME" || exit 1
${HOST_HEAD}
${hostFindGits()} \\
  | LC_ALL=C sort \\
  | awk '{ d = $0; sub(/\\/\\.git$/, "", d); n = split(d, part, "/"); p = ""; nested = 0
          for (i = 2; i < n; i++) { p = p "/" part[i]; if (p in seen) { nested = 1; break } }
          if (!nested) { seen[d] = 1; print d } }' \\
  | ${HOST_RECORDS}
`;

/** What a host's script printed, as its home directory, its name and its clones by repo. */
function parseHostRecords(host: string, out: string): { home: string; name: string; index: CloneIndex; count: number } {
  const [head = '', ...records] = out.split('\x1e');
  const [home = '', name = ''] = head.split('\x1f').map((part) => part.trim());
  const index: CloneIndex = new Map();
  for (const record of records) {
    const [dir = '', originUrl = '', linked = '', branch = '', head = '', tracking = '', unpushed = '', edited = '', status = ''] = record.split('\x1f');
    if (status === '!') { leftOut(cloneAddr(host, dir), 'git status failed there'); continue; }
    const remoteRepo = listedUnder(originUrl, dir);
    const changedFiles = status.split('\n').filter(Boolean);
    addClone(index, remoteRepo, {
      path: cloneAddr(host, dir),
      shown: shownPath(name, home, dir),
      originUrl,
      linked: !!linked,
      currentBranch: branch || null,
      dirty: changedFiles.length > 0,
      changedFiles,
      localHead: head || null,
      trackingHead: tracking || null,
      unpushed: !!unpushed,
      lastEditAt: Number(edited) * 1000 || null,
    }, name);
  }
  return { home, name, index, count: records.length };
}

/**
 * buildCloneIndex() for a machine reached over ssh: one connection, one
 * script. The script goes in on stdin to `sh`, not as the command line —
 * the command line is read by whatever shell that user logs in with.
 */
export async function walkHost(host: string): Promise<HostWalk> {
  const out = await ssh(host, 'sh', { stdin: hostWalkScript(), reason: `clone walk: ${host}`, timeout: 120000, display: `ssh ${host} <clone walk>` });
  const { home, name, index, count } = parseHostRecords(host, out);
  console.log(`Clone index of ${host} (${name}): ${count} repos scanned, ${index.size} unique remotes`);
  return { host, name, home, index };
}

/**
 * rereadClones() for a host: one command, a `git status` in each of these
 * directories and nowhere else. `dirs` are paths ON the host. Still read-only.
 */
export async function rereadHostClones(walk: HostWalk, dirs: string[]): Promise<void> {
  const addrs = [...new Set(dirs)].filter((dir) => !ignored(dir, walk.name)).map((dir) => cloneAddr(walk.host, dir)).filter((addr) => !nestedIn(walk.index, addr));
  if (!addrs.length) return;
  // The directories ride a here-document: a path is data, and never a word of the script.
  const paths = addrs.map((addr) => parseCloneAddr(addr).path);
  const script = `cd "$HOME" || exit 1\n${HOST_HEAD}\n${HOST_RECORDS} <<'GHD_CLONES'\n${paths.join('\n')}\nGHD_CLONES\n`;
  const out = await ssh(walk.host, 'sh', { stdin: script, reason: `${paths.length} clone(s): ${walk.host}`, timeout: 60000, display: `ssh ${walk.host} <${paths.length} clone(s)>` });
  const found = [...parseHostRecords(walk.host, out).index].flatMap(([remoteRepo, clones]) => clones.map((clone) => ({ remoteRepo, clone })));
  replaceClones(walk.index, addrs, found, walk.name);
}

/** `dir/repo`, or `dir/repo_2`, `dir/repo_3`, ... — the first one `taken` does not claim. */
function freePath(dir: string, name: string, taken: (path: string) => boolean): string {
  let path = join(dir, name);
  for (let i = 2; taken(path); i++) path = join(dir, `${name}_${i}`);
  return path;
}

/** The clones of `repo` here and on every host in `hosts`, measured against a PR's branch. */
export async function scanForClones(
  repo: string,
  branch: string | null,
  headSha: string | null,
  index: CloneIndex,
  hosts: HostWalk[],
  quick = false,
): Promise<Scan> {
  const key = repo.toLowerCase();
  const matches = [...(index.get(key) || []), ...hosts.flatMap((walk) => walk.index.get(key) || [])];
  // A host's clones are read in one call each (readHostHeads), before the clones are gone through.
  const onHosts = branch && !quick ? await Promise.all(hosts.filter((walk) => walk.index.get(key)?.length).map((walk) =>
    readHostHeads(walk.host, walk.index.get(key)!.map((clone) => parseCloneAddr(clone.path).path), branch, headSha)
      .then((heads) => new Map([...heads].map(([path, read]) => [cloneAddr(walk.host, path), read]))))) : [];
  const fromHost = new Map(onHosts.flatMap((heads) => [...heads]));

  const clones: ScannedClone[] = await Promise.all(matches.map(async (clone: Clone) => {
    const onPRBranch = branch ? clone.currentBranch === branch : false;
    const read = fromHost.get(clone.path);
    if (read) {
      const remoteHead = headSha || read.trackingHead;
      const divergeStatus = read.vsRemote ?? read.vsTracking ?? (read.localHead && remoteHead && read.localHead !== remoteHead ? 'behind' : null);
      return { path: clone.path, shown: clone.shown, currentBranch: clone.currentBranch, onPRBranch, dirty: clone.dirty, changedFiles: clone.changedFiles, divergeStatus, localHead: read.localHead, remoteHead };
    }
    // `quick`: what the index already holds, and no command at all — the heads
    // of the branch the clone is on, and no divergence. For a dialog to open on
    // at once, before the full look below says more.
    const none = { localHead: null, trackingHead: null };
    const { localHead, trackingHead } = !branch ? none
      : quick ? (onPRBranch ? { localHead: clone.localHead, trackingHead: clone.trackingHead } : none)
        : readHeads(clone.path, branch);
    const remoteHead = branch ? (headSha || trackingHead) : null;

    // Use headSha for divergence check, fall back to tracking ref if it doesn't exist locally.
    // If neither works but API says remote differs, assume behind (pull will do the real check).
    let divergeStatus = quick ? null : await checkDivergence(clone.path, localHead, remoteHead)
      ?? await checkDivergence(clone.path, localHead, trackingHead);
    if (!quick && !divergeStatus && localHead && remoteHead && localHead !== remoteHead) {
      divergeStatus = 'behind';
    }

    return {
      path: clone.path,
      shown: clone.shown,
      currentBranch: clone.currentBranch,
      onPRBranch,
      dirty: clone.dirty,
      changedFiles: clone.changedFiles,
      divergeStatus,
      localHead,
      remoteHead,
    };
  }));

  // Sort: on PR branch first, then clean, then dirty
  clones.sort((a, b) => {
    if (a.onPRBranch !== b.onPRBranch) return a.onPRBranch ? -1 : 1;
    if (a.dirty !== b.dirty) return a.dirty ? 1 : -1;
    return a.path.localeCompare(b.path);
  });

  // The next free path per machine: ~/repo, ~/repo_2, ~/repo_3, ... Here the
  // disk says what is taken. On a host the walk does — a directory there that
  // is not a clone is not known to it, and `git clone` refuses it by name.
  const repoShort = repo.split('/').pop()!;
  const cloneTargets = [
    freePath(homedir(), repoShort, existsSync),
    ...hosts.map((walk) => {
      const taken = new Set([...walk.index.values()].flat().map((clone) => parseCloneAddr(clone.path).path));
      return cloneAddr(walk.host, freePath(walk.home, repoShort, (path) => taken.has(path)));
    }),
  ];

  return { clones, repo, branch, cloneTargets, quick };
}

/**
 * Create the clone at `addr` and put it on `branch`. `originUrl` is the origin
 * of a clone of this repo already on that ssh host, when there is one.
 */
export async function cloneRepo(repo: string, addr: string, branch: string, originUrl?: string): Promise<void> {
  const { host, path } = parseCloneAddr(addr);
  if (!host) {
    await runCmd('gh', ['repo', 'clone', repo, path], { timeout: 600000 });
  } else if (originUrl) {
    // An address that machine already cloned this repo from is one its
    // credentials are known to work for; `gh` may not even be installed there.
    await ssh(host, `git clone ${shq(originUrl)} ${shq(path)}`, { timeout: 600000 });
  } else {
    // A LOGIN shell: a plain ssh command gets a bare PATH, and gh rarely lives on it.
    await ssh(host, `exec "$SHELL" -lc ${shq(`gh repo clone ${shq(repo)} ${shq(path)}`)}`, { timeout: 600000 });
  }
  await runIn(addr, 'git', ['switch', branch]);
}
