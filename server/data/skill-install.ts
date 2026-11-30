// Puts the github-ai-dashboard-superpowers skill (skills/) on a machine — this
// one, and every ssh host the dashboard is connected to — so the agents working
// in its checkouts know how to attach artifacts and keep the cooperation log,
// and so a terminal opened in VS Code lands in the checkout's tmux session.
//
// The installing is Vercel's `skills` CLI (`npx skills add`): it knows where
// each agent keeps its skills. This module only gets the skill's files onto the
// machine and runs it, once per version: the installed copy carries a VERSION
// file, and a machine that already has this one is left alone.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { shOn, shq } from '../lib/helpers.ts';

export const SKILL_NAME = 'github-ai-dashboard-superpowers';
const SKILL_FILES = ['SKILL.md', 'scripts/artifact', 'scripts/coop', 'scripts/tmux-picker.sh', 'assets/annotated-diff.html'];
/** What this skill was called before it grew past artifacts. An installed copy under that name is this skill, out of date. */
const OLD_NAME = 'dashboard-artifacts';
/** Ends the line that sources the picker, so a second install finds the first one's. */
const RC_MARK = '# github-ai-dashboard: a VS Code terminal attaches to its checkout\'s tmux session';
const PICKER = `~/.claude/skills/${SKILL_NAME}/scripts/tmux-picker.sh`;
const RC_LINE = `[ -f ${PICKER} ] && . ${PICKER} ${RC_MARK}`;
/** npx downloads the CLI the first time; a slow link needs minutes, not the default one. */
const INSTALL_TIMEOUT = 5 * 60 * 1000;

const files = SKILL_FILES.map((name) => ({ name, bytes: readFileSync(new URL(`../../skills/${SKILL_NAME}/${name}`, import.meta.url)) }));
const VERSION = createHash('md5').update(JSON.stringify(files.map((file) => [file.name, file.bytes.toString('base64')]))).digest('hex').slice(0, 12);

/**
 * The install, as one POSIX shell script: the same text runs here and over ssh.
 * A login shell runs npx, because that is where a machine's node is on the PATH.
 */
function installScript(): string {
  const stage = `/tmp/${SKILL_NAME}-${VERSION}`;
  const add = `DISABLE_TELEMETRY=1 DO_NOT_TRACK=1 npx --yes skills add ${stage} --global --agent claude-code --skill ${SKILL_NAME} --copy --yes`;
  return [
    'set -e',
    // The picker's line goes FIRST in the rc file: an rc that ends by opening a
    // menu or another tmux would get there before a line at the bottom. Only
    // rc files that exist, plus the one of the login shell. Written through
    // `cat >` so a symlinked rc stays a symlink.
    `for rc in "$HOME/.bashrc" "$HOME/.zshrc"; do`,
    `  [ -f "$rc" ] || [ "$rc" = "$HOME/.$(basename "\${SHELL:-sh}")rc" ] || continue`,
    `  touch "$rc"`,
    `  grep -qF ${shq(RC_MARK)} "$rc" && continue`,
    `  { printf '%s\\n' ${shq(RC_LINE)}; cat "$rc"; } > "$rc.ghd-tmp" && cat "$rc.ghd-tmp" > "$rc"`,
    `  rm -f "$rc.ghd-tmp"`,
    'done',
    `[ "$(cat "$HOME/.claude/skills/${SKILL_NAME}/VERSION" 2>/dev/null)" = ${VERSION} ] && exit 0`,
    `rm -rf "$HOME/.claude/skills/${OLD_NAME}"`,
    `rm -rf ${stage}`,
    `mkdir -p ${stage}/scripts ${stage}/assets`,
    ...files.map((file) => `printf %s ${shq(file.bytes.toString('base64'))} | base64 -d > ${stage}/${file.name}`),
    `chmod +x ${stage}/scripts/artifact ${stage}/scripts/coop`,
    `printf %s ${VERSION} > ${stage}/VERSION`,
    `"\${SHELL:-sh}" -lc ${shq(add)}`,
    `rm -rf ${stage}`,
  ].join('\n');
}

/** Which machines have the skill, as far as this process knows. `null` is this machine. */
export class SkillInstaller {
  private runs = new Map<string | null, Promise<void>>();
  private errors = new Map<string | null, string>();

  /**
   * Make sure `host` has this version of the skill. Never rejects: a machine
   * without node still has its clones listed, and says why it has no skill.
   * A machine that failed is tried again the next time it is asked for.
   */
  ensure(host: string | null): Promise<void> {
    const running = this.runs.get(host);
    if (running) return running;
    const options = { timeout: INSTALL_TIMEOUT, reason: 'install the dashboard skill', display: `install the ${SKILL_NAME} skill${host ? ` on ${host}` : ''}` };
    const run = shOn(host, installScript(), options).then(
      () => { this.errors.delete(host); },
      (err: Error) => {
        this.errors.set(host, err.message);
        this.runs.delete(host);
        console.error(`dashboard skill: could not install ${host ? `on ${host}` : 'on this machine'} —`, err.message);
      },
    );
    this.runs.set(host, run);
    return run;
  }

  /** Why the last install on `host` failed, or null. */
  error(host: string | null): string | null {
    return this.errors.get(host) ?? null;
  }
}
