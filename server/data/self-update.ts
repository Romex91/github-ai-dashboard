// The update button: is a later version of the dashboard, or of a plugin, on
// its own branch at origin? And installing it. Each is a git checkout of its
// own; each follows the branch it is on, never another one. A plugin that is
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
  const heads = await git(dir, ['ls-remote', '--heads', 'origin', branch]);
  return heads ? branch : null;
}

/** One checkout against its branch at origin: how many commits it lacks, and which; how many it has that origin lacks. */
async function compare({ name, dir }: Part): Promise<{ behind: number; ahead: number; local: string; remote: string; commits: string[] } | null> {
  const branch = await followed(dir);
  if (!branch) return null;
  await git(dir, ['fetch', 'origin', branch, '--quiet']);
  const local = await git(dir, ['rev-parse', 'HEAD']);
  const remote = await git(dir, ['rev-parse', `origin/${branch}`]);
  const behind = parseInt(await git(dir, ['rev-list', '--count', `${local}..${remote}`]));
  const ahead = parseInt(await git(dir, ['rev-list', '--count', `${remote}..${local}`]));
  const log = behind > 0 ? await git(dir, ['log', '--format=%h %s%n%b%n---', `${local}..${remote}`]) : '';
  const commits = log.split(/^---$/m).map((line) => line.trim()).filter(Boolean).map((commit) => (name ? `${name}: ${commit}` : commit));
  return { behind, ahead, local: local.slice(0, 7), remote: remote.slice(0, 7), commits };
}

/** What the update button offers: commits the dashboard and its plugins lack, each from its own branch. null: nothing to say. */
export async function checkForUpdates(): Promise<UpdateInfo | null> {
  // Under twin-servers the image has no .git and no upstream to compare against.
  if (process.env.TWIN_SERVERS === 'true') return null;
  const [app, ...plugins] = await Promise.all(parts().map(compare));
  const behind = (app?.behind ?? 0) + plugins.reduce((sum, each) => sum + (each?.behind ?? 0), 0);
  if (behind > 0) {
    return { behind, local: app?.local, remote: app?.remote, commits: [app, ...plugins].flatMap((each) => each?.commits ?? []) };
  }
  return app && app.ahead > 0 ? { ahead: app.ahead, local: app.local, remote: app.remote } : null;
}

/**
 * The update button pressed: every checkout that lacks commits takes them
 * (fast-forward only: one with work of its own that origin lacks refuses, and
 * that refusal is the error), then the server ends. pm2 starts it again, on
 * the new code; open pages see a new build on their stream and reload.
 */
export async function installUpdates(): Promise<void> {
  const reason = 'install the update';
  for (const part of parts()) {
    const branch = await followed(part.dir);
    if (branch) await git(part.dir, ['pull', '--ff-only', '--quiet', 'origin', branch], reason);
  }
  console.log('update installed: restarting');
  setTimeout(() => process.exit(0), 300).unref();
}
