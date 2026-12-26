// ONE watch over the home directory, for the two things the dashboard used to
// find out by looking again on a timer or on a click:
//
// - a skill under ~/.claude/skills, or ~/.claude/CLAUDE.md, was edited, added or removed — so the
//   comparison with the ssh hosts (skill-sync.ts) is redone when it happens,
//   not within fifteen minutes;
// - a git checkout appeared, went away, switched branch, had its index
//   written (a commit, an add) or was pushed (its `origin/<branch>` moved) — so the clone index (repo-scan.ts) is already
//   right when the checkout dialog asks for it, the dialog does not have to
//   walk the home directory first, and a row's "N changed" chip follows a
//   commit. The watch says WHICH checkouts, so only those are read again, not
//   the whole home. An edit to a file in the working tree is NOT followed:
//   every save would run a `git status`. The count catches up with the next
//   git command that writes the index.
//
// One recursive watch and not one per folder: where a new checkout will appear
// is not known in advance. The operating system reports every change under the
// home directory; almost all of them are dropped here by their path, before
// anything is done about them.
//
// macOS and Windows only. There the system watches a whole tree as one thing.
// On Linux a recursive watch is one inotify watch per directory, and a home
// directory has more directories than the system allows watches — so there
// watchHome() says no, and its caller keeps looking for itself.
import { existsSync, readdirSync, realpathSync, watch } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { worktreeOf } from '../lib/git-dir.ts';
import { ALL_DIRS } from './checkout-dir.ts';
import { SKIP_HOME_DIRS } from './repo-scan.ts';

/** An editor saves in several writes, and a clone creates thousands of files: wait for them to stop. */
const SKILLS_SETTLE_MS = 500;
const REPOS_SETTLE_MS = 1000;
/** `artifact add` writes a few files, one after the other. */
const ARTIFACTS_SETTLE_MS = 300;

const SKILLS = join('.claude', 'skills');
/** The agents' global instructions, kept the same across machines like a skill (skill-sync.ts). */
const GLOBAL_INSTRUCTIONS = join('.claude', 'CLAUDE.md');

/**
 * Where skills live, from the home directory: ~/.claude/skills itself, and the
 * real folder of every skill that is a link there (the skills CLI keeps them in
 * ~/.agents/skills). A change is reported under the real path, never the link's.
 */
function skillRoots(home: string): string[] {
  const dir = join(home, SKILLS);
  if (!existsSync(dir)) return [SKILLS, GLOBAL_INSTRUCTIONS];
  const linked = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isSymbolicLink() && existsSync(join(dir, entry.name)))
    .map((entry) => relative(home, realpathSync(join(dir, entry.name))))
    // A skill linked from outside the home directory is outside this watch.
    .filter((path) => !path.startsWith('..'));
  return [SKILLS, GLOBAL_INSTRUCTIONS, ...linked];
}

/**
 * Is this the `.git` of a checkout the clone walk would list, its HEAD (the
 * branch it is on), its index (written by a commit, an add, a checkout) or a
 * ref under `refs/remotes/origin/` (written by a push or a fetch)?
 * Not `index.lock`: git writes that first and renames it to `index`. The walk skips hidden folders and the ones in
 * SKIP_HOME_DIRS, so a change under those is not about a checkout it knows.
 */
function isCheckoutChange(parts: string[]): boolean {
  const git = parts.indexOf('.git');
  if (git < 1) return false;
  const inside = parts.slice(git + 1);
  const pushed = inside[0] === 'refs' && inside[1] === 'remotes' && inside[2] === 'origin' && inside.length > 3 && !inside.at(-1)!.endsWith('.lock');
  if (!pushed && (inside.length > 1 || (inside.length === 1 && inside[0] !== 'HEAD' && inside[0] !== 'index'))) return false;
  return !parts.slice(0, git).some((part) => part.startsWith('.') || SKIP_HOME_DIRS.has(part));
}

/** The linked worktree whose HEAD or index this is: they are in `worktrees/<name>/` of the main one's `.git`, and not in its folder. Null for any other file, or a worktree just removed. */
function linkedWorktree(home: string, parts: string[]): string | null {
  const git = parts.indexOf('.git');
  if (git < 1 || parts.length !== git + 4 || parts[git + 1] !== 'worktrees' || !['HEAD', 'index'].includes(parts[git + 3]!)) return null;
  return worktreeOf(join(home, ...parts.slice(0, git + 3)));
}

/** The folders of the linked worktrees of the checkout at `main`. */
function linkedTo(main: string): string[] {
  const dir = join(main, '.git', 'worktrees');
  return existsSync(dir) ? readdirSync(dir).map((name) => worktreeOf(join(dir, name))).filter((path): path is string => !!path && existsSync(path)) : [];
}

/** The checkouts' folders (checkout-dir.ts), from the home directory, split. */
const CHECKOUT_DIRS = ALL_DIRS.split('/');

/** Is this inside a checkout's artifact store — `artifacts/` of its folder (checkout-dir.ts), where `scripts/artifact` of the skill writes — or a terminal's list of questions (`questions/<terminal>.json`, hooks/questions.ts)? */
function isArtifactChange(parts: string[]): boolean {
  const inside = parts[CHECKOUT_DIRS.length + 1];
  return CHECKOUT_DIRS.every((part, at) => parts[at] === part) && (inside === 'artifacts' || (inside === 'questions' && parts.at(-1)!.endsWith('.json')));
}

/** Run `act` once the calls have stopped for `ms`. */
function settled(ms: number, act: () => void): () => void {
  let timer: NodeJS.Timeout | undefined;
  return () => { clearTimeout(timer); timer = setTimeout(act, ms); };
}

/** settled(), handing `act` every value the calls brought, once each. */
function settledWith(ms: number, act: (values: string[]) => void): (value: string) => void {
  const values = new Set<string>();
  const run = settled(ms, () => { const all = [...values]; values.clear(); act(all); });
  return (value) => { values.add(value); run(); };
}

/**
 * Watch the home directory. `onSkills` runs after a skill changed, `onRepos`
 * after checkouts appeared, left or switched branch — with their directories —
 * `onArtifacts` after something was attached to a checkout or cleared from it.
 * Returns false — and watches nothing — where a whole home directory cannot be
 * watched.
 */
export function watchHome(onSkills: () => void, onRepos: (dirs: string[]) => void, onArtifacts: () => void, known: (path: string) => string[]): boolean {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return false;
  const home = homedir();
  let roots = skillRoots(home);
  const skills = settled(SKILLS_SETTLE_MS, () => { roots = skillRoots(home); onSkills(); });
  const repos = settledWith(REPOS_SETTLE_MS, onRepos);
  const artifacts = settled(ARTIFACTS_SETTLE_MS, onArtifacts);
  watch(home, { recursive: true }, (event, file) => {
    if (!file) return;
    if (roots.some((root) => file === root || file.startsWith(root + sep))) skills();
    else if (isArtifactChange(file.split(sep))) artifacts();
    else if (!file.split(sep).includes('.git')) {
      // A folder moved or renamed (the Trash too) says only its own name, nothing about the `.git` in it.
      if (event !== 'rename' || file.split(sep).some((part) => part.startsWith('.') || SKIP_HOME_DIRS.has(part))) return;
      const path = join(home, file);
      known(path).forEach(repos);
      if (existsSync(join(path, '.git'))) repos(path);
    }
    else if (isCheckoutChange(file.split(sep))) {
      const parts = file.split(sep);
      const git = parts.indexOf('.git');
      const main = join(home, ...parts.slice(0, git));
      repos(main);
      // A pushed branch may be a linked worktree's: its ref is in the main one's .git.
      if (parts[git + 1] === 'refs') linkedTo(main).forEach(repos);
    }
    else {
      const linked = linkedWorktree(home, file.split(sep));
      if (linked) repos(linked);
    }
  }).on('error', (err) => console.error('home watch: it stopped, so skills and checkouts are no longer followed as they change —', err.message));
  return true;
}
