import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * Where a checkout of this machine keeps its git data. `own`: its HEAD and
 * index. `common`: the branches, commits and config, which linked worktrees
 * (`git worktree add`) share with the main one. The same folder everywhere else.
 */
export interface GitDirs { own: string; common: string }

/** The git directories of the checkout at `path`, read off the disk. Null when it is no checkout, or a linked worktree whose main one was deleted. */
export function gitDirs(path: string): GitDirs | null {
  const dotGit = join(path, '.git');
  if (!existsSync(dotGit)) return null;
  // A linked worktree's `.git` is a file naming its own git directory, which names the shared one.
  const own = statSync(dotGit).isDirectory() ? dotGit : resolve(path, readFileSync(dotGit, 'utf8').replace(/^gitdir:\s*/, '').trim());
  if (!existsSync(own)) return null;
  const shared = join(own, 'commondir');
  return { own, common: existsSync(shared) ? resolve(own, readFileSync(shared, 'utf8').trim()) : own };
}

/** The folder of the linked worktree whose own git directory is `own`. Null when it was just removed. */
export function worktreeOf(own: string): string | null {
  const names = join(own, 'gitdir');
  return existsSync(names) ? dirname(resolve(own, readFileSync(names, 'utf8').trim())) : null;
}
