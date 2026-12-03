// Stacked PRs (gh stack, github/gh-stack): which PRs of the PR tables are
// stacked on each other, in what order, and whether this machine agrees.
//
// Two sources, compared:
// - GitHub's: `GET repos/{owner}/{repo}/stacks`, newest first, every stack with
//   its PRs from the bottom (next to the base) up. Fetched with the list pass,
//   one call per repo that has a PR in the tables, and saved with the lists, so
//   a restart asks nothing (CLAUDE.md, "GitHub calls").
// - this machine's: `<git dir>/gh-stack`, the file `gh stack` keeps in a
//   checkout (its `stacks[].number` is GitHub's stack number once submitted).
//   Read from the checkouts of this machine only; an ssh host's are not read.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gh } from '../lib/helpers.ts';
import { parseCloneAddr, type CloneIndex, type GithubItem, type PrStack } from '../../shared/types.ts';

/** One stack on GitHub, narrowed to what the tables need. */
export interface RemoteStack { number: number; base: string; prs: number[] }

/** By `owner/name`: the repo's stacks on GitHub that hold a PR of the tables. */
export type RemoteStacks = Record<string, RemoteStack[]>;

interface ApiStack { number: number; open: boolean; base: { ref: string }; pull_requests: { number: number }[] }

/** A page of stacks is 100; a PR in the tables is open, so its stack is a recent one. Three pages at most. */
const PAGES = 3;

/**
 * The stacks on GitHub of every PR in `prs`. Per repo, pages are read until
 * each of its PRs is placed or there are none left: usually one call a repo.
 */
export async function fetchStacks(prs: GithubItem[]): Promise<RemoteStacks> {
  const wanted = new Map<string, Set<number>>();
  for (const pr of prs) wanted.set(pr.repo, (wanted.get(pr.repo) ?? new Set()).add(pr.number));
  const out: RemoteStacks = {};
  await Promise.all([...wanted].map(async ([repo, numbers]) => {
    const found: RemoteStack[] = [];
    const left = new Set(numbers);
    for (let page = 1; page <= PAGES && left.size; page++) {
      const raw = await gh(['api', `repos/${repo}/stacks?per_page=100&page=${page}`], { reason: `stacked PRs of ${repo}` });
      const stacks = JSON.parse(raw) as ApiStack[];
      for (const stack of stacks) {
        const prNumbers = stack.pull_requests.map((pr) => pr.number);
        if (!prNumbers.some((n) => left.has(n))) continue;
        prNumbers.forEach((n) => left.delete(n));
        found.push({ number: stack.number, base: stack.base.ref, prs: prNumbers });
      }
      if (stacks.length < 100) break;
    }
    if (found.length) out[repo] = found;
  }));
  return out;
}

/** A stack as `gh stack` keeps it in a checkout. */
interface LocalStack { number: number | null; base: string; prs: number[] }

interface StackFile { stacks?: { number?: number; trunk?: { branch?: string }; branches?: { pullRequest?: { number?: number } }[] }[] }

/** The git directory a checkout shares with its worktrees, where `gh stack` keeps its file. Null when there is none. */
function commonGitDir(path: string): string | null {
  const dotGit = join(path, '.git');
  if (!existsSync(dotGit)) return null;
  if (statSync(dotGit).isDirectory()) return dotGit;
  // A worktree: `.git` is a file naming its own git dir, which names the shared one.
  const own = resolve(path, readFileSync(dotGit, 'utf8').replace(/^gitdir:\s*/, '').trim());
  const common = join(own, 'commondir');
  return existsSync(common) ? resolve(own, readFileSync(common, 'utf8').trim()) : dirname(dirname(own));
}

/** Every stack `gh stack` keeps in the checkouts of `repo` on this machine. A file shared by worktrees is read once. */
function localStacks(clones: CloneIndex, repo: string): LocalStack[] {
  const files = new Set<string>();
  // The index is keyed by the repo lowercased (repo-scan.ts).
  for (const clone of clones.get(repo.toLowerCase()) ?? []) {
    const { host, path } = parseCloneAddr(clone.path);
    const dir = host === null ? commonGitDir(path) : null;
    if (dir && existsSync(join(dir, 'gh-stack'))) files.add(join(dir, 'gh-stack'));
  }
  return [...files].flatMap((file) => (JSON.parse(readFileSync(file, 'utf8')) as StackFile).stacks ?? [])
    .map((stack) => ({
      number: stack.number ?? null,
      base: stack.trunk?.branch ?? '',
      prs: (stack.branches ?? []).map((branch) => branch.pullRequest?.number).filter((n): n is number => typeof n === 'number'),
    }));
}

const same = (a: number[], b: number[]): boolean => a.length === b.length && a.every((n, i) => n === b[i]);

/**
 * The stacks the PRs in `prs` belong to, each with its PRs (urls) in stack
 * order, bottom first, and what this machine says against GitHub:
 * - `stack is missing locally`: GitHub has the stack, no checkout here has it;
 * - `remote and local use different stacks`: a checkout here stacks these PRs
 *   another way (another stack, other PRs, another order);
 * - `stack is missing on GitHub`: only a checkout here stacks them.
 */
export function prStacks(prs: GithubItem[], remote: RemoteStacks, clones: CloneIndex): PrStack[] {
  const out: PrStack[] = [];
  for (const repo of new Set(prs.map((pr) => pr.repo))) {
    const listed = new Map(prs.filter((pr) => pr.repo === repo).map((pr) => [pr.number, pr.html_url]));
    const urls = (numbers: number[]): string[] => numbers.map((n) => listed.get(n)).filter((url): url is string => !!url);
    const locals = localStacks(clones, repo);
    const placed = new Set<number>();
    for (const stack of remote[repo] ?? []) {
      if (!urls(stack.prs).length) continue;
      stack.prs.forEach((n) => placed.add(n));
      const mine = locals.filter((local) => local.number === stack.number || local.prs.some((n) => stack.prs.includes(n)));
      const conflicts = !mine.length ? ['stack is missing locally']
        : mine.some((local) => local.number !== stack.number || !same(local.prs, stack.prs)) ? ['remote and local use different stacks'] : [];
      out.push({ repo, number: stack.number, base: stack.base, prs: urls(stack.prs), conflicts });
    }
    for (const local of locals) {
      const only = local.prs.filter((n) => !placed.has(n));
      if (!urls(only).length || only.length !== local.prs.length) continue;
      only.forEach((n) => placed.add(n));
      out.push({ repo, number: local.number, base: local.base, prs: urls(only), conflicts: ['stack is missing on GitHub'] });
    }
  }
  return out;
}
