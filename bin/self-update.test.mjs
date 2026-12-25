// What the update button says to a dashboard on main, on another branch, and after the rebase its popup asks for: real git, in a throwaway folder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compare, newOnMain } from '../server/data/self-update.ts';

test('other branches hear of main, and a rebase settles it', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'self-update-ignored-by-dashboard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, 'origin.git'), author = join(root, 'author'), user = join(root, 'user');
  const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (dir, file, title) => { appendFileSync(join(dir, file), `${title}\n`); git(dir, 'add', file); git(dir, 'commit', '-q', '-m', title); };
  const titles = (commits = []) => commits.map((one) => one.replace(/^\w+ /, ''));
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'clone', '-q', origin, author);
  git(author, 'checkout', '-q', '-B', 'main');
  commit(author, 'app', 'First');
  git(author, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', origin, user);
  commit(author, 'app', 'New cats');
  git(author, 'push', '-q', 'origin', 'main');

  // Another branch whose name ends alike (cats/dogs) is not the one asked for (dogs, below).
  git(author, 'push', '-q', 'origin', 'main~1:refs/heads/cats/dogs');

  // On main: its own branch's update, not said twice.
  assert.deepEqual(titles((await compare(user)).commits), ['New cats']);
  assert.equal(await newOnMain(user), null);

  // On a branch only this machine has: no branch to follow, main all the same.
  git(user, 'checkout', '-q', '-b', 'dogs');
  commit(user, 'dogs', 'My dogs');
  assert.equal(await compare(user), null);
  const told = await newOnMain(user);
  assert.equal(told.branch, 'dogs');
  assert.deepEqual(titles(told.commits), ['New cats']);

  // Cloned with that one branch alone.
  git(user, 'push', '-q', 'origin', 'dogs');
  git(root, 'clone', '-q', '--single-branch', '-b', 'dogs', origin, join(root, 'narrow'));
  assert.deepEqual(titles((await newOnMain(join(root, 'narrow'))).commits), ['New cats']);

  // Pushed, then rebased as the popup says: the branch keeps its commit, and neither main nor its old copy at origin is "new".
  git(user, 'pull', '-q', '--rebase', 'origin', 'main');
  assert.equal(git(user, 'log', '--format=%s'), 'My dogs\nNew cats\nFirst');
  assert.equal(await newOnMain(user), null);
  assert.deepEqual((await compare(user)).commits, []);

  // With uncommitted changes git refuses, and they stay.
  commit(author, 'app', 'New dogs');
  git(author, 'push', '-q', 'origin', 'main');
  appendFileSync(join(user, 'dogs'), 'half done\n');
  assert.throws(() => git(user, 'pull', '-q', '--rebase', 'origin', 'main'));
  assert.equal(git(user, 'diff', '--name-only'), 'dogs');
  assert.equal(git(user, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dogs');
});
