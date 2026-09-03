import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { runCmd } from '../lib/helpers.ts';
import type { Clone, CloneIndex, DivergeStatus, Scan, ScannedClone } from '../../shared/types.ts';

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

// null means the heads match or one of them is missing.
export async function checkDivergence(
  cwd: string,
  localHead: string | null,
  remoteHead: string | null,
): Promise<DivergeStatus | null> {
  if (!localHead || !remoteHead || localHead === remoteHead) return null;
  // If the remote commit doesn't exist locally, we can't determine the relationship
  const remoteExists = await runCmd('git', ['cat-file', '-t', remoteHead], { cwd, reason: 'check branch divergence' }).then(() => true, () => false);
  if (!remoteExists) return null;
  const remoteIsAncestor = await runCmd('git', ['merge-base', '--is-ancestor', remoteHead, localHead], { cwd, reason: 'check branch divergence' }).then(() => true, () => false);
  if (remoteIsAncestor) return 'ahead';
  const localIsAncestor = await runCmd('git', ['merge-base', '--is-ancestor', localHead, remoteHead], { cwd, reason: 'check branch divergence' }).then(() => true, () => false);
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

  const repos: { dir: string; gitDir: string; remoteRepo: string }[] = [];
  for (const dir of gitDirs) {
    const gitDir = join(dir, '.git');
    const originUrl = readOriginUrl(gitDir);
    if (!originUrl) continue;
    const remoteRepo = extractRepoFromRemote(originUrl);
    if (!remoteRepo) continue;
    repos.push({ dir, gitDir, remoteRepo });
  }

  const results = await Promise.all(repos.map(async ({ dir, gitDir, remoteRepo }) => {
    const currentBranch = readCurrentBranch(gitDir);
    const status = await runCmd('git', ['status', '--porcelain'], { cwd: dir, reason: `dirty check: ${remoteRepo}` });
    const clone: Clone = {
      path: dir,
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

export async function scanForClones(
  repo: string,
  branch: string | null,
  headSha: string | null,
  index: CloneIndex,
): Promise<Scan> {
  const home = homedir();
  const matches = index.get(repo.toLowerCase()) || [];

  const clones: ScannedClone[] = await Promise.all(matches.map(async (clone: Clone) => {
    const gitDir = join(clone.path, '.git');
    const onPRBranch = branch ? clone.currentBranch === branch : false;
    const localHead = branch ? readRef(gitDir, `refs/heads/${branch}`) : null;
    const trackingHead = branch ? readRef(gitDir, `refs/remotes/origin/${branch}`) : null;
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

  // Compute next available clone path: ~/repo, ~/repo_2, ~/repo_3, ...
  const repoShort = repo.split('/').pop()!;
  let suggestedClonePath = join(home, repoShort);
  if (existsSync(suggestedClonePath)) {
    let i = 2;
    while (existsSync(join(home, `${repoShort}_${i}`))) i++;
    suggestedClonePath = join(home, `${repoShort}_${i}`);
  }

  return { clones, repo, branch, suggestedClonePath };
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
