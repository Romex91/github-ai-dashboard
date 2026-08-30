#!/usr/bin/env node
// Host-side prep for twin-servers: copy local git checkouts into the build
// context so the dashboard's Checkouts tab discovers them inside the container.
// Discovery is a filesystem walk (buildCloneIndex reads .git/config, HEAD,
// refs and runs `git status`), so the repos must physically exist in the image
// — proxying git can't help. We copy `.git` + tracked files at their CURRENT
// (possibly dirty) content, skipping untracked/ignored cruft like node_modules,
// and stop once the cumulative size would exceed the budget (default 3 GB).
//
// Run this before `shaka-perf servers start-containers`. docker-compose.yml
// bind-mounts the staged dir read-only into both containers at
// /home/$USER/checkouts. The dir lives OUTSIDE the project tree (~/.cache/…) on
// purpose: `shaka-perf compare` discovers .abtest.ts files by scanning cwd, and
// the staged repos contain their own .abtest.ts files that would crash that
// scan if they sat under the project.
//
//   node twin-servers/stage-checkouts.mjs [destDir] [budgetBytes]
import { execFileSync } from 'node:child_process';
import { readdirSync, existsSync, statSync, rmSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, relative, dirname, basename, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { SKIP_HOME_DIRS } from '../repo-scan.js';

const HOME = homedir();
const PROJECT = process.cwd();
const DEST = process.argv[2]
  ? (isAbsolute(process.argv[2]) ? process.argv[2] : join(PROJECT, process.argv[2]))
  : join(HOME, '.cache', 'github-status-twin-checkouts');
const BUDGET = Number(process.argv[3] || 3 * 1024 * 1024 * 1024);
// Skip the sibling control clone (an artifact, not a real user checkout) and
// the staging dir itself (avoid recursing into our output). The HOME dirs
// excluded for both this scan and the app's runtime scan come from
// SKIP_HOME_DIRS in repo-scan.js.
const SKIP_PATHS = new Set([DEST, join(dirname(PROJECT), `${basename(PROJECT)}-control`)]);

const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 30 });
const fmt = (b) => `${(b / 1024 / 1024).toFixed(0)} MB`;

function findRepos(dir, out) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || SKIP_HOME_DIRS.has(e.name)) continue;
    const full = join(dir, e.name);
    if (SKIP_PATHS.has(full)) continue;
    const dotGit = join(full, '.git');
    if (existsSync(dotGit) && statSync(dotGit).isDirectory()) out.push(full);
    else findRepos(full, out);
  }
}

function sizeOf(repo) {
  let gitBytes = 0, trackedBytes = 0;
  try { gitBytes = Number(sh('du', ['-sk', join(repo, '.git')]).split('\t')[0]) * 1024; } catch { /* unreadable */ }
  let files = [];
  try { files = sh('git', ['-C', repo, 'ls-files', '-z']).split('\0').filter(Boolean); } catch { /* not a repo */ }
  for (const f of files) {
    try { trackedBytes += statSync(join(repo, f)).size; } catch { /* deleted-but-tracked */ }
  }
  return { gitBytes, trackedBytes, total: gitBytes + trackedBytes, fileCount: files.length };
}

// ── Checkout teleportation ───────────────────────────────────────────────────
//
// renderCloneRow() (public/repo-picker.js) has four mutually exclusive endings,
// and a normal machine produces exactly one of them: every checkout sits on some
// branch, clean, matching its remote. So `ready`, `dirty` and `diverged` had
// never appeared in any screenshot.
//
// Fix that here rather than in a test. The mount is read-only by design — that
// read-only-ness is what makes the two twins comparable — so only staging can
// arrange git state, and a test that stubbed the scan response would render four
// rows of data the app never computed.
//
// We teleport COPIES, never the user's real checkout. Each copy is a full clone
// of an already-staged repo, moved to one specific state:
//
//   -ready      on the PR branch, clean, local ref == the PR's head OID
//   -dirty      on the PR branch, with an uncommitted change
//   -diverged   branched from the PR head's PARENT plus a local commit, so
//               neither ref is an ancestor of the other
//   -ahead      exactly the PR head plus a local commit on top, so the PR head
//               IS an ancestor of the local ref
//   -checkout   clean, on a non-PR branch -> the "Checkout branch" button
//
// The states are defined against the PR's head OID, not against master:
// scanForClones passes `headRefOid` as remoteHead, and checkDivergence compares
// refs/heads/<branch> to THAT. Which is why this needs live PR data, and why it
// runs here — on the host, where gh is authenticated — rather than in a test.
const TELEPORT_REPO = process.env.TELEPORT_REPO || basename(PROJECT);

function ghJson(args) {
  const out = sh('gh', args);
  return JSON.parse(out);
}

function teleport(stagedRel) {
  const src = join(DEST, stagedRel);
  if (!existsSync(src)) {
    console.log(`  teleport: ${stagedRel} was not staged — skipping`);
    return;
  }
  const remote = sh('git', ['-C', src, 'remote', 'get-url', 'origin']).trim();
  const slug = remote.replace(/^.*github\.com[:/]/, '').replace(/\.git$/, '');

  const prs = ghJson(['pr', 'list', '--repo', slug, '--state', 'open',
    '--json', 'number,headRefName,headRefOid', '--limit', '1']);
  if (prs.length === 0) {
    console.log(`  teleport: ${slug} has no open PR — the repo-picker states cannot be built.`);
    console.log('            "Repo picker every clone state" will report SETUP REQUIRED, correctly.');
    return;
  }
  const { number, headRefName: branch, headRefOid: head } = prs[0];
  console.log(`  teleport: targeting ${slug}#${number} (${branch} @ ${head.slice(0, 7)})`);

  const make = (suffix) => {
    const dest = `${src}-${suffix}`;
    rmSync(dest, { recursive: true, force: true });
    sh('cp', ['-R', src, dest]);
    // The PR head must exist locally or checkDivergence bails to null and every
    // state collapses to "behind" (repo-scan.js:165).
    sh('git', ['-C', dest, 'fetch', 'origin', branch, '--quiet']);
    // Staging copies tracked files at their CURRENT (dirty) content, so every copy
    // arrives modified. These are disposable fixtures — discard that, then set the
    // one state we want. Without this, `checkout` refuses and staging aborts.
    sh('git', ['-C', dest, 'reset', '--hard', '--quiet', 'HEAD']);
    return dest;
  };

  // ready: exactly the PR head, clean.
  const ready = make('ready');
  sh('git', ['-C', ready, 'checkout', '-f', '-B', branch, head, '--quiet']);

  // dirty: BEHIND the PR head, plus an uncommitted edit. It has to be behind (or
  // off-branch): renderCloneRow only reaches "dirty — commit or stash first" via
  // `dirty && (divergeStatus === 'behind' || !onPRBranch)`. Sitting ON the head
  // while dirty falls through to the `ready` chip instead.
  const dirty = make('dirty');
  sh('git', ['-C', dirty, 'checkout', '-f', '-B', branch, `${head}^`, '--quiet']);
  const tracked = sh('git', ['-C', dirty, 'ls-files']).split('\n').filter(Boolean)[0];
  appendFileSync(join(dirty, tracked), '\n// teleported: uncommitted change for the repo-picker dirty state\n');

  // diverged: branch from the PR head's PARENT and add a local commit, so
  // neither ref is an ancestor of the other.
  const diverged = make('diverged');
  sh('git', ['-C', diverged, 'checkout', '-f', '-B', branch, `${head}^`, '--quiet']);
  writeFileSync(join(diverged, 'TELEPORTED.md'), 'Local-only commit, so this clone diverges from the PR head.\n');
  sh('git', ['-C', diverged, 'add', 'TELEPORTED.md']);
  sh('git', ['-C', diverged, '-c', 'user.email=teleport@local', '-c', 'user.name=teleport',
    'commit', '-m', 'teleported: local-only commit', '--quiet']);

  // ahead: the PR head plus a local commit on top, so `merge-base --is-ancestor
  // <remote> <local>` succeeds and checkDivergence returns 'ahead'
  // (repo-scan.js:67). Note this state does NOT change the dialog's action row —
  // renderCloneRow has no branch for 'ahead', so it falls through to the same
  // green `ready` chip the -ready copy gets. What it does produce is the blue
  // "ahead of remote" chip from renderCloneChips, and that was the one
  // DIVERGE_LABELS entry (dashboard-html.js:25) no fixture had ever rendered —
  // in either the dialog or a decorated PR row.
  const ahead = make('ahead');
  sh('git', ['-C', ahead, 'checkout', '-f', '-B', branch, head, '--quiet']);
  writeFileSync(join(ahead, 'TELEPORTED-AHEAD.md'),
    'Local commit on top of the PR head, so this clone is ahead of its remote.\n');
  sh('git', ['-C', ahead, 'add', 'TELEPORTED-AHEAD.md']);
  sh('git', ['-C', ahead, '-c', 'user.email=teleport@local', '-c', 'user.name=teleport',
    'commit', '-m', 'teleported: commit on top of the PR head', '--quiet']);

  // checkout-needed: clean, and NOT on the PR branch -> the "Checkout branch"
  // button. The plain staged copy is already off-branch, but staging preserves
  // the user's uncommitted changes, so it is dirty — and `dirty && !onPRBranch`
  // wins the branch above it. A clean off-branch copy is the only way to reach
  // this ending while the user's own checkout has local edits.
  const checkout = make('checkout');
  const base = sh('git', ['-C', checkout, 'rev-parse', 'HEAD']).trim();
  sh('git', ['-C', checkout, 'checkout', '-f', '-B', 'teleport/not-the-pr-branch', base, '--quiet']);

  console.log(`  teleport: built ${basename(ready)}, ${basename(dirty)}, ${basename(diverged)}, ${basename(ahead)}, ${basename(checkout)}`);
}

console.log(`Scanning ${HOME} for git checkouts…`);
const repos = [];
findRepos(HOME, repos);
console.log(`Found ${repos.length} repos. Measuring (.git + tracked files)…`);

const sized = repos.map((repo) => ({ repo, ...sizeOf(repo) }))
  .filter((r) => r.fileCount > 0)        // skip empty/broken repos
  .sort((a, b) => a.total - b.total);     // smallest first → maximize coverage under budget

rmSync(DEST, { recursive: true, force: true });
mkdirSync(DEST, { recursive: true });
writeFileSync(join(DEST, '.keep'), '');   // ensure the dir exists even if nothing fits

let used = 0, staged = 0, skipped = 0;
for (const r of sized) {
  if (used + r.total > BUDGET) { skipped++; continue; }
  const rel = relative(HOME, r.repo);
  const dest = join(DEST, rel);
  mkdirSync(dest, { recursive: true });
  // Tracked files at their current (dirty) content, preserving structure.
  // `git ls-files` also lists deleted-but-tracked paths (removed from the
  // working tree, not yet staged). rsync cannot stat those and fails the whole
  // repo with exit 23, which aborts the entire staging run on the first one —
  // `sizeOf` above already tolerates the same case. Drop them here rather than
  // with rsync's --ignore-missing-args: macOS ships openrsync/rsync 2.6.9,
  // which does not have that flag.
  const fileList = sh('git', ['-C', r.repo, 'ls-files', '-z'])
    .split('\0')
    .filter((f) => f && existsSync(join(r.repo, f)))
    .join('\0') + '\0';
  execFileSync('rsync', ['-a', '--from0', '--files-from=-', `${r.repo}/`, `${dest}/`], { input: fileList, maxBuffer: 1 << 30 });
  // Full .git for accurate branch / ref / divergence detection.
  sh('rsync', ['-a', join(r.repo, '.git'), `${dest}/`]);
  used += r.total; staged++;
  console.log(`  + ${rel}  (${fmt(r.total)}, ${r.fileCount} files)`);
}

console.log(`\nStaged ${staged} repos into ${relative(PROJECT, DEST)} — ${fmt(used)} / ${fmt(BUDGET)} budget.`);

console.log(`\nTeleporting copies of ${TELEPORT_REPO} into repo-picker states…`);
teleport(relative(HOME, join(HOME, TELEPORT_REPO)));
if (skipped) console.log(`Skipped ${skipped} repos that didn't fit the budget.`);
