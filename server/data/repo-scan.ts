import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { runCmd, runIn, ssh } from '../lib/helpers.ts';
import { cloneAddr, parseCloneAddr, type Clone, type CloneIndex, type DivergeStatus, type Scan, type ScannedClone } from '../../shared/types.ts';

/** A checkout on one of these has no PR to summarise, and nothing to diff against. */
export const DEFAULT_BRANCHES = ['main', 'master', 'develop', 'development'];

// Handles https://github.com/org/repo.git, git@github.com:org/repo.git, etc.
function extractRepoFromRemote(remote: string): string | null {
  const match = remote.match(/[:\/]([^/]+\/[^/]+?)(?:\.git)?$/);
  return match?.[1] ?? null;
}

// Read straight out of .git/config rather than spawning `git config`.
function readOriginUrl(gitDir: string): string | null {
  const configPath = join(gitDir, 'config');
  if (!existsSync(configPath)) return null;
  const config = readFileSync(configPath, 'utf8');
  const match = config.match(/\[remote "origin"\][^\[]*?url\s*=\s*(.+)/);
  return match?.[1]?.trim() ?? null;
}

// Reads .git/HEAD directly; null means detached HEAD.
function readCurrentBranch(gitDir: string): string | null {
  const headPath = join(gitDir, 'HEAD');
  if (!existsSync(headPath)) return null;
  const head = readFileSync(headPath, 'utf8').trim();
  const match = head.match(/^ref: refs\/heads\/(.+)$/);
  return match?.[1] ?? null;
}

function readRef(gitDir: string, ref: string): string | null {
  const loosePath = join(gitDir, ref);
  if (existsSync(loosePath)) {
    return readFileSync(loosePath, 'utf8').trim();
  }

  const packedPath = join(gitDir, 'packed-refs');
  if (existsSync(packedPath)) {
    const packed = readFileSync(packedPath, 'utf8');
    const match = packed.match(new RegExp(`^([0-9a-f]{40})\\s+${ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm'));
    return match?.[1] ?? null;
  }

  return null;
}

/**
 * A branch's local head and its origin tracking head in the clone at `addr`.
 * Here they are read off the disk; over ssh one `for-each-ref` answers both,
 * because every command there is a round trip.
 */
async function readHeads(addr: string, branch: string): Promise<{ localHead: string | null; trackingHead: string | null }> {
  const { host, path } = parseCloneAddr(addr);
  const local = `refs/heads/${branch}`;
  const tracking = `refs/remotes/origin/${branch}`;
  if (!host) {
    const gitDir = join(path, '.git');
    return { localHead: readRef(gitDir, local), trackingHead: readRef(gitDir, tracking) };
  }
  // A ref that does not exist is simply absent from the output, not an error.
  const out = await runIn(addr, 'git', ['for-each-ref', '--format=%(refname) %(objectname)', local, tracking], { reason: `branch heads: ${branch}` });
  const heads = new Map(out.split('\n').filter(Boolean).map((line) => line.split(' ') as [string, string]));
  return { localHead: heads.get(local) ?? null, trackingHead: heads.get(tracking) ?? null };
}

// null means the heads match or one of them is missing.
export async function checkDivergence(
  cwd: string,
  localHead: string | null,
  remoteHead: string | null,
): Promise<DivergeStatus | null> {
  if (!localHead || !remoteHead || localHead === remoteHead) return null;
  // If the remote commit doesn't exist locally, we can't determine the relationship
  const remoteExists = await runIn(cwd, 'git', ['cat-file', '-t', remoteHead], { reason: 'check branch divergence' }).then(() => true, () => false);
  if (!remoteExists) return null;
  const remoteIsAncestor = await runIn(cwd, 'git', ['merge-base', '--is-ancestor', remoteHead, localHead], { reason: 'check branch divergence' }).then(() => true, () => false);
  if (remoteIsAncestor) return 'ahead';
  const localIsAncestor = await runIn(cwd, 'git', ['merge-base', '--is-ancestor', localHead, remoteHead], { reason: 'check branch divergence' }).then(() => true, () => false);
  return localIsAncestor ? 'behind' : 'diverged';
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
    if (existsSync(join(full, '.git'))) {
      gitDirs.push(full);
    } else {
      findGitRepos(full, skipDirs, gitDirs);
    }
  }
}

// Top-level dirs under $HOME that never contain user git checkouts. Shared with
// twin-servers/stage-checkouts.mjs so both repo scanners skip the same dirs.
export const SKIP_HOME_DIRS = new Set(['Downloads', 'Documents', 'Desktop', 'Library', 'Music', 'Movies', 'Pictures', 'Public', 'Applications', 'node_modules', '.Trash']);

// Keyed by the "org/repo" remote lowercased, so lookups must lowercase too.
export async function buildCloneIndex(): Promise<CloneIndex> {
  const home = homedir();
  const index: CloneIndex = new Map();
  if (!existsSync(home)) return index;

  const gitDirs: string[] = [];
  findGitRepos(home, SKIP_HOME_DIRS, gitDirs);

  const repos: { dir: string; gitDir: string; remoteRepo: string; originUrl: string }[] = [];
  for (const dir of gitDirs) {
    const gitDir = join(dir, '.git');
    const originUrl = readOriginUrl(gitDir);
    if (!originUrl) continue;
    const remoteRepo = extractRepoFromRemote(originUrl);
    if (!remoteRepo) continue;
    repos.push({ dir, gitDir, remoteRepo, originUrl });
  }

  const results = await Promise.all(repos.map(async ({ dir, gitDir, remoteRepo, originUrl }) => {
    const currentBranch = readCurrentBranch(gitDir);
    const status = await runCmd('git', ['status', '--porcelain'], { cwd: dir, reason: `dirty check: ${remoteRepo}` });
    const clone: Clone = {
      path: dir,
      originUrl,
      currentBranch,
      dirty: !!status,
      changedFiles: status ? status.split('\n') : [],
      localHead: currentBranch ? readRef(gitDir, `refs/heads/${currentBranch}`) : null,
      trackingHead: currentBranch ? readRef(gitDir, `refs/remotes/origin/${currentBranch}`) : null,
    };
    return { remoteRepo, clone };
  }));

  for (const { remoteRepo, clone } of results) {
    const key = remoteRepo.toLowerCase();
    if (!index.has(key)) index.set(key, []);
    index.get(key)!.push(clone);
  }

  console.log(`Clone index: ${gitDirs.length} repos scanned, ${index.size} unique remotes`);
  return index;
}

/** One ssh host's walk: its home directory and the clones under it. */
export interface HostWalk {
  host: string;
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
const HOST_WALK_SCRIPT = `
cd "$HOME" || exit 1
printf '%s' "$HOME"
find "$HOME" -mindepth 1 \\( -name .git -print -prune \\) -o \\( \\( -name '.*' ${[...SKIP_HOME_DIRS].map((dir) => `-o -name '${dir}'`).join(' ')} \\) -prune \\) 2>/dev/null \\
  | LC_ALL=C sort \\
  | awk '{ d = $0; sub(/\\/\\.git$/, "", d); n = split(d, part, "/"); p = ""; nested = 0
          for (i = 2; i < n; i++) { p = p "/" part[i]; if (p in seen) { nested = 1; break } }
          if (!nested) { seen[d] = 1; print d } }' \\
  | while IFS= read -r d; do
      url=$(git -C "$d" config --get remote.origin.url 2>/dev/null) || continue
      branch=$(git -C "$d" symbolic-ref -q --short HEAD 2>/dev/null)
      head=; tracking=
      if [ -n "$branch" ]; then
        head=$(git -C "$d" rev-parse -q --verify "refs/heads/$branch" 2>/dev/null)
        tracking=$(git -C "$d" rev-parse -q --verify "refs/remotes/origin/$branch" 2>/dev/null)
      fi
      status=$(git -C "$d" --no-optional-locks status --porcelain) || exit 1
      printf '\\036%s\\037%s\\037%s\\037%s\\037%s\\037%s' "$d" "$url" "$branch" "$head" "$tracking" "$status"
    done
`;

/**
 * buildCloneIndex() for a machine reached over ssh: one connection, one
 * script. The script goes in on stdin to `sh`, not as the command line —
 * the command line is read by whatever shell that user logs in with.
 */
export async function walkHost(host: string): Promise<HostWalk> {
  const out = await ssh(host, 'sh', { stdin: HOST_WALK_SCRIPT, reason: `clone walk: ${host}`, timeout: 120000, display: `ssh ${host} <clone walk>` });
  const [home = '', ...records] = out.split('\x1e');
  const index: CloneIndex = new Map();
  for (const record of records) {
    const [dir = '', originUrl = '', branch = '', head = '', tracking = '', status = ''] = record.split('\x1f');
    const remoteRepo = extractRepoFromRemote(originUrl);
    if (!remoteRepo) continue;
    const changedFiles = status.split('\n').filter(Boolean);
    const clone: Clone = {
      path: cloneAddr(host, dir),
      originUrl,
      currentBranch: branch || null,
      dirty: changedFiles.length > 0,
      changedFiles,
      localHead: head || null,
      trackingHead: tracking || null,
    };
    const key = remoteRepo.toLowerCase();
    if (!index.has(key)) index.set(key, []);
    index.get(key)!.push(clone);
  }
  console.log(`Clone index of ${host}: ${records.length} repos scanned, ${index.size} unique remotes`);
  return { host, home: home.trim(), index };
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
): Promise<Scan> {
  const key = repo.toLowerCase();
  const matches = [...(index.get(key) || []), ...hosts.flatMap((walk) => walk.index.get(key) || [])];

  const clones: ScannedClone[] = await Promise.all(matches.map(async (clone: Clone) => {
    const onPRBranch = branch ? clone.currentBranch === branch : false;
    const { localHead, trackingHead } = branch ? await readHeads(clone.path, branch) : { localHead: null, trackingHead: null };
    const remoteHead = branch ? (headSha || trackingHead) : null;

    // Use headSha for divergence check, fall back to tracking ref if it doesn't exist locally.
    // If neither works but API says remote differs, assume behind (pull will do the real check).
    let divergeStatus = await checkDivergence(clone.path, localHead, remoteHead)
      ?? await checkDivergence(clone.path, localHead, trackingHead);
    if (!divergeStatus && localHead && remoteHead && localHead !== remoteHead) {
      divergeStatus = 'behind';
    }

    return {
      path: clone.path,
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

  return { clones, repo, branch, cloneTargets };
}

/** A checkout's diff against the merge-base with its default branch, for the chat prompt. */
export async function branchDiff(cwd: string): Promise<{ branch: string; against: string; diff: string }> {
  const branch = (await runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd })).trim();
  const refs = new Set(
    (await runCmd('git', ['for-each-ref', '--format=%(refname:short)', ...DEFAULT_BRANCHES.map((n) => `refs/heads/${n}`)], { cwd }))
      .split('\n').filter(Boolean),
  );
  const defaultBranch = DEFAULT_BRANCHES.find((name) => refs.has(name)) || null;
  if (!defaultBranch || branch === defaultBranch) {
    return { branch, against: defaultBranch || 'default branch', diff: '(on default branch, no diff)' };
  }
  const mergeBase = (await runCmd('git', ['merge-base', defaultBranch, 'HEAD'], { cwd })).trim();
  const diff = await runCmd('git', ['diff', mergeBase, 'HEAD'], { cwd });
  return { branch, against: defaultBranch, diff: diff.length > 20000 ? diff.slice(0, 20000) + '\n... (truncated)' : diff };
}
