// The update button: is a later version of the dashboard, or of a plugin, on
// its own branch at origin? And installing it. Each is a git checkout of its
// own; each follows the branch it is on, and installs from no other. A dashboard
// off main is also told what main has, to rebase on by hand. A plugin that is
// not a checkout of its own (its folder is not the top of a git repository) is
// left alone.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { UpdateInfo } from '../../shared/types.ts';
import { runCmd } from '../lib/helpers.ts';
import { pluginFolders } from './plugins.ts';

const APP_DIR = join(import.meta.dirname, '..', '..');
const R = 'check for app updates';

/**
 * This dashboard's version, as it was when the server started: package.json's,
 * which every commit raises (.githooks/pre-commit). Two dashboards pair only
 * on the same one.
 */
export const VERSION: string = JSON.parse(readFileSync(join(APP_DIR, 'package.json'), 'utf8')).version;

/** A checkout that updates: the dashboard, or a plugin under its folder name. */
interface Part { name: string | null; dir: string }

/** The checkouts the update button covers: the dashboard first, then every plugin that is a checkout of its own. */
function parts(): Part[] {
  const plugins: Part[] = [];
  for (const { name, dir } of pluginFolders()) {
    // A link whose folder is gone.
    if (!existsSync(dir)) continue;
    // The top of a checkout has .git in it (a folder, or a file in a worktree).
    const real = realpathSync(dir);
    if (existsSync(join(real, '.git'))) plugins.push({ name, dir: real });
  }
  return [{ name: null, dir: APP_DIR }, ...plugins];
}

const git = (dir: string, args: string[], reason = R): Promise<string> => runCmd('git', args, { cwd: dir, reason });

/** The branch a checkout is on; null when it is on no branch, or origin has no such branch (nothing to follow). */
async function followed(dir: string): Promise<string | null> {
  const branch = await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch === 'HEAD') return null;
  const heads = await git(dir, ['ls-remote', 'origin', `refs/heads/${branch}`]);
  return heads ? branch : null;
}

/** Where new versions of the dashboard come out: a dashboard on another branch hears of them too. */
const MAIN = 'main';

/**
 * The commits of `theirs` this checkout lacks, newest first. One it has under another id is not missing: after the rebase the
 * popup asks for, the branch's copy at origin still holds the commits as they were before it.
 */
async function lacks(dir: string, theirs: string): Promise<string[]> {
  const log = await git(dir, ['log', '--right-only', '--cherry-pick', '--format=%h %s%n%b%n---', `HEAD...${theirs}`]);
  return log.split(/^---$/m).map((line) => line.trim()).filter(Boolean);
}

/** One checkout against its branch at origin: the commits it lacks, and how many it has that origin lacks. */
export async function compare(dir: string): Promise<{ ahead: number; local: string; remote: string; commits: string[] } | null> {
  const branch = await followed(dir);
  if (!branch) return null;
  await git(dir, ['fetch', 'origin', branch, '--quiet']);
  const theirs = `origin/${branch}`;
  const local = await git(dir, ['rev-parse', '--short=7', 'HEAD']);
  const remote = await git(dir, ['rev-parse', '--short=7', theirs]);
  const ahead = parseInt(await git(dir, ['rev-list', '--count', `${theirs}..HEAD`]));
  return { ahead, local, remote, commits: await lacks(dir, theirs) };
}

/** The dashboard on a branch of its own, there at origin or not: what main has that it lacks. null: on main, on no branch, or nothing. */
export async function newOnMain(dir: string): Promise<UpdateInfo['main'] | null> {
  const branch = await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch === MAIN || branch === 'HEAD') return null;
  // A fork may have no main. Its refspec in full: a clone of one branch keeps no copy of main.
  if (!await git(dir, ['ls-remote', 'origin', `refs/heads/${MAIN}`])) return null;
  await git(dir, ['fetch', 'origin', `+refs/heads/${MAIN}:refs/remotes/origin/${MAIN}`, '--quiet']);
  const commits = await lacks(dir, `origin/${MAIN}`);
  return commits.length ? { branch, commits } : null;
}

/** What the update button offers: commits the dashboard and its plugins lack, each from its own branch, and what main has for a dashboard on another one. null: nothing to say. */
export async function checkForUpdates(): Promise<UpdateInfo | null> {
  // Under twin-servers the image has no .git and no upstream to compare against.
  if (process.env.TWIN_SERVERS === 'true') return null;
  const covered = parts();
  const found = await Promise.all(covered.map(({ dir }) => compare(dir)));
  // After it, not with it: two fetches into one checkout.
  const main = await newOnMain(APP_DIR);
  const app = found[0];
  const commits = found.flatMap((each, i) => (each?.commits ?? []).map((commit) => (covered[i]!.name ? `${covered[i]!.name}: ${commit}` : commit)));
  if (!commits.length && !main && !app?.ahead) return null;
  return { behind: commits.length, commits, ahead: commits.length ? 0 : app?.ahead ?? 0, local: app?.local, remote: app?.remote, ...(main ? { main } : {}) };
}

/**
 * The update button pressed: every checkout that lacks commits takes them
 * (fast-forward only: one with work of its own that origin lacks refuses, and
 * that refusal is the error), then the server ends. pm2 starts it again, on
 * the new code; open pages see a new build on their stream and reload.
 */
export async function installUpdates(): Promise<void> {
  const reason = 'install the update';
  const [app, ...plugins] = parts();
  const pull = async ({ dir }: Part): Promise<void> => {
    const branch = (await compare(dir))?.commits.length ? await followed(dir) : null;
    if (branch) await git(dir, ['pull', '--ff-only', '--quiet', 'origin', branch], reason);
  };
  await pull(app!);
  // One plugin that refuses holds back neither the dashboard nor the others: its update is offered again after the restart.
  for (const plugin of plugins) await pull(plugin).catch((err: Error) => console.error(`plugin ${plugin.name} was not updated:`, err.message));
  console.log('update installed: restarting');
  setTimeout(() => process.exit(0), 300).unref();
}
