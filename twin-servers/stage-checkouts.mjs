#!/usr/bin/env node
// Host-side prep for twin-servers: copy local git checkouts into the build
// context so the dashboard's Checkouts tab discovers them inside the container.
// Discovery is a filesystem walk (buildCloneIndex reads .git/config, HEAD,
// refs and runs `git status`), so the repos must physically exist in the image
// — proxying git can't help. We copy `.git` + tracked files at their CURRENT
// (possibly dirty) content, skipping untracked/ignored cruft like node_modules,
// and stop once the cumulative size would exceed the budget (default 3 GB).
//
// Run this before `shaka-perf servers build`, once per build dir. The Dockerfile
// then COPYs twin-servers/checkouts/ into /home/$USER/checkouts/.
//
//   node twin-servers/stage-checkouts.mjs [destDir] [budgetBytes]
import { execFileSync } from 'node:child_process';
import { readdirSync, existsSync, statSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, dirname, basename } from 'node:path';
import { homedir, tmpdir } from 'node:os';

const HOME = homedir();
const PROJECT = process.cwd();
const DEST = process.argv[2] ? join(PROJECT, process.argv[2]) : join(PROJECT, 'twin-servers', 'checkouts');
const BUDGET = Number(process.argv[3] || 3 * 1024 * 1024 * 1024);
// Match the app's scan, plus the sibling control clone (an artifact, not a real
// user checkout) and the staging dir itself (avoid recursing into our output).
const SKIP_NAMES = new Set(['Downloads', 'Documents', 'Desktop', 'Library', 'Music', 'Movies', 'Pictures', 'Public', 'Applications', 'node_modules', '.Trash']);
const SKIP_PATHS = new Set([DEST, join(dirname(PROJECT), `${basename(PROJECT)}-control`)]);

const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 30 });
const fmt = (b) => `${(b / 1024 / 1024).toFixed(0)} MB`;

function findRepos(dir, out) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || SKIP_NAMES.has(e.name)) continue;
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

const listFile = join(tmpdir(), `twin-stage-${process.pid}.list`);
let used = 0, staged = 0, skipped = 0;
for (const r of sized) {
  if (used + r.total > BUDGET) { skipped++; continue; }
  const rel = relative(HOME, r.repo);
  const dest = join(DEST, rel);
  mkdirSync(dest, { recursive: true });
  // Tracked files at their current (dirty) content, preserving structure.
  writeFileSync(listFile, sh('git', ['-C', r.repo, 'ls-files', '-z']));
  sh('rsync', ['-a', '--from0', `--files-from=${listFile}`, `${r.repo}/`, `${dest}/`]);
  // Full .git for accurate branch / ref / divergence detection.
  sh('rsync', ['-a', join(r.repo, '.git'), `${dest}/`]);
  used += r.total; staged++;
  console.log(`  + ${rel}  (${fmt(r.total)}, ${r.fileCount} files)`);
}
try { rmSync(listFile); } catch { /* best effort */ }

console.log(`\nStaged ${staged} repos into ${relative(PROJECT, DEST)} — ${fmt(used)} / ${fmt(BUDGET)} budget.`);
if (skipped) console.log(`Skipped ${skipped} repos that didn't fit the budget.`);
