#!/usr/bin/env node
// Dev auto-update: the files of this dashboard, and of every plugin that is a
// git checkout of its own, sent to other machines, which then restart too.
// restart.sh runs it after the local restart when GHD_DEV_SYNC names hosts
// (space-separated ssh names); unset, nothing happens. Usage:
//
//   node bin/dev-sync.mjs <ssh host>...
//
// - Files only: tracked and untracked ones, not the ignored ones, never `.git`.
//   The other machine's commits, branch and staging are left as they are.
// - Each checkout is at the same place under the home folder on every machine.
// - Never over the other machine's own work: each side records the state it
//   last synced (`.git/dev-sync-last`). A machine whose files changed since
//   then is refused, loudly, and nothing of it is overwritten. With no record
//   yet, it is taken only while it has no uncommitted change.
// - The other machine restarts with GHD_DEV_SYNC empty, so nothing comes back.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';

const hosts = process.argv.slice(2);
if (!hosts.length) throw new Error('usage: node bin/dev-sync.mjs <ssh host>...');

const HOME = realpathSync(homedir());
const APP = realpathSync(join(import.meta.dirname, '..'));
const PLUGINS = join(homedir(), '.config', 'github-ai-dashboard', 'plugins');

/** Run a command; its output, or a throw that says what failed. */
function run(cmd, args, { input, cwd } = {}) {
  const done = spawnSync(cmd, args, { cwd, input, maxBuffer: 1 << 28 });
  if (done.status !== 0) throw new Error(`${cmd} ${args.join(' ').slice(0, 200)} failed (${done.status ?? done.signal}): ${String(done.stderr).trim()}`);
  return done.stdout;
}
const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;
const ssh = (host, command, input) => run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, command], { input });

// A checkout's state, as one shell script that runs the same here and there:
// line 1 the tree of all its files (the record's unit), line 2 its HEAD's tree,
// line 3 the record, then `git ls-files -s -z` (mode, blob, path) of every file.
// A copy of the index takes the files in (`add -A`), so the real one is never touched.
const STATE = 'set -e; t=$(mktemp); cp -p "$(git rev-parse --git-path index)" "$t" 2>/dev/null || true;'
  + ' GIT_INDEX_FILE=$t git add -A; GIT_INDEX_FILE=$t git write-tree; git rev-parse "HEAD^{tree}";'
  + ' cat "$(git rev-parse --git-path dev-sync-last)" 2>/dev/null || echo; GIT_INDEX_FILE=$t git ls-files -s -z; rm -f "$t"';
const RECORD = (tree) => `echo ${tree} > "$(git rev-parse --git-path dev-sync-last)"`;

function parse(out) {
  const text = String(out);
  const [tree, head, record] = text.split('\n', 3);
  const files = new Map();
  for (const line of text.split('\n').slice(3).join('\n').split('\0')) {
    const match = /^(\d+) ([0-9a-f]+) \d\t(.+)$/s.exec(line);
    // A submodule (160000) is another repository: not ours to send.
    if (match && match[1] !== '160000') files.set(match[3], `${match[1]} ${match[2]}`);
  }
  return { tree, head, record: record.trim(), files };
}

/** The checkouts that go: this dashboard, then each plugin that is the top of a checkout. */
function checkouts() {
  const plugins = existsSync(PLUGINS) ? readdirSync(PLUGINS).map((name) => realpathSync(join(PLUGINS, name))).filter((dir) => existsSync(join(dir, '.git'))) : [];
  return [APP, ...plugins].map((dir) => {
    const at = relative(HOME, dir);
    if (at.startsWith('..')) throw new Error(`${dir} is not under the home folder: there is no same place for it on another machine`);
    return { dir, at };
  });
}

let failed = false;
function sync(host) {
  let restart = false;
  let lockChanged = false;
  for (const { dir, at } of checkouts()) {
    const there = `cd "$HOME"/${quote(at)} &&`;
    if (dir !== APP && !String(ssh(host, `[ ! -d "$HOME"/${quote(at)} ] || echo there`)).trim()) {
      console.log(`dev-sync: ${host} has no ~/${at}: not sent`);
      continue;
    }
    const here = parse(run('sh', ['-c', STATE], { cwd: dir }));
    const peer = parse(ssh(host, `${there} ${STATE}`));
    if (peer.tree === here.tree) {
      ssh(host, `${there} ${RECORD(here.tree)}`);
      run('sh', ['-c', RECORD(here.tree)], { cwd: dir });
      continue;
    }
    if (peer.record ? peer.tree !== peer.record : peer.tree !== peer.head) {
      console.error(`dev-sync: ${host}:~/${at} has changes of its own since it was last synced: left as it is. Bring them over by hand, or sync from there.`);
      failed = true;
      continue;
    }
    const send = [...here.files].filter(([path, id]) => peer.files.get(path) !== id).map(([path]) => path);
    const drop = [...peer.files.keys()].filter((path) => !here.files.has(path));
    if (drop.length) ssh(host, `${there} xargs -0 rm -f --`, drop.join('\0'));
    // No Apple metadata in the archive: Linux tar would warn on every file.
    if (send.length) run('sh', ['-c', `COPYFILE_DISABLE=1 tar -c --null -T - -f - | ssh -o BatchMode=yes -o ConnectTimeout=10 ${quote(host)} ${quote(`${there} tar -x -f -`)}`], { cwd: dir, input: send.join('\0') });
    const now = parse(ssh(host, `${there} ${STATE}`));
    if (now.tree !== here.tree) throw new Error(`dev-sync: ${host}:~/${at} did not come out the same as here (${now.tree} ≠ ${here.tree})`);
    ssh(host, `${there} ${RECORD(here.tree)}`);
    writeFileSync(String(run('git', ['rev-parse', '--git-path', 'dev-sync-last'], { cwd: dir })).trim().replace(/^(?!\/)/, `${dir}/`), `${here.tree}\n`);
    console.log(`dev-sync: ${host}:~/${at}: ${send.length} file(s) sent, ${drop.length} removed`);
    restart = true;
    if (dir === APP && send.includes('package-lock.json')) lockChanged = true;
  }
  if (!restart) console.log(`dev-sync: ${host}: already the same, not restarted`);
  if (restart) {
    // Its own login shell, for its own PATH (pm2, node); GHD_DEV_SYNC empty, so it sends nothing back.
    const app = quote(relative(HOME, APP));
    ssh(host, `exec "$SHELL" -lic ${quote(`cd "$HOME"/${app} && ${lockChanged ? 'npm ci --silent && ' : ''}GHD_DEV_SYNC= bash restart.sh`)} </dev/null`);
    console.log(`dev-sync: ${host} restarted`);
  }
}
// One machine that is asleep does not keep the others from their update.
for (const host of hosts) {
  try { sync(host); } catch (err) { console.error(`dev-sync: ${host} was not synced: ${err.message}`); failed = true; }
}
if (failed) process.exit(1);
