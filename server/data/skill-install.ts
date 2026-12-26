// Puts the dashboard's skills (skills/) on a machine — this one, and every ssh
// host the dashboard is connected to: github-ai-dashboard-superpowers, so the
// agents working in its checkouts know how to attach artifacts and keep the
// cooperation log; github-ai-dashboard-explain-diff, the way the user
// reviews code with them; and github-ai-dashboard-suggest-improvements, the
// way agents put their own ideas to the user.
//
// The installing is Vercel's `skills` CLI (`npx skills add`): it knows where
// each agent keeps its skills. This module only gets the skill's files onto the
// machine and runs it, once per version: the installed copy carries a VERSION
// file, and a machine that already has this one is left alone.
//
// Only once the user pressed Start on the setup page (agent-setup.ts), and only
// what is ticked there: the skills and hooks, the dashboard's terminals in VS
// Code, and both on the ssh hosts. Unticked later, it is taken out again on
// every machine (setupScript), a host that is away then when it connects; a
// host disconnected from the dashboard loses all of it.
//
// While the dashboard runs it also watches skills/ in its own checkout: an edit
// to the skill there is installed as it is saved, on this machine and on every
// ssh host connected now, so every agent reads the new text in its next
// session, without a restart. A host that is away gets it when it connects.
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, watch } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { shOn, shq } from '../lib/helpers.ts';
import { prompts } from './prompts.ts';
import { RULES_FILES } from './prompt-defaults.ts';
import type { PromptId } from '../../shared/types.ts';
import { MACHINE_NAME_SH, machineName } from './machine-name.ts';
import { PORT } from '../lib/ports.ts';

export const SKILL_NAME = 'github-ai-dashboard-superpowers';
/** Every skill the dashboard installs, its files, and which of them run as commands. They install together, under one version. */
const SKILLS: { name: string; files: string[]; commands: string[] }[] = [
  {
    name: SKILL_NAME,
    files: ['SKILL.md', 'scripts/artifact', 'scripts/report', 'scripts/film.ts', 'scripts/coop', 'scripts/todo', 'scripts/checkout-dir', 'scripts/tmux', 'scripts/terminals', 'rules/ask.md', 'scripts/dashboard-terminal', 'scripts/dashboard-only', 'scripts/ports', 'scripts/agents/README', 'scripts/agents/who.sh', 'scripts/agents/name.sh', 'scripts/agents/names.awk', 'assets/report.html'],
    commands: ['scripts/artifact', 'scripts/terminals', 'scripts/report', 'scripts/coop', 'scripts/todo', 'scripts/checkout-dir', 'scripts/dashboard-terminal', 'scripts/dashboard-only', 'scripts/ports'],
  },
  { name: 'github-ai-dashboard-explain-diff', files: ['SKILL.md'], commands: [] },
  { name: 'github-ai-dashboard-suggest-improvements', files: ['SKILL.md'], commands: [] },
];
/**
 * What these skills were called before: superpowers before it grew past
 * artifacts, explain-diff before it walked one report at a time, and before the user renamed it. An installed
 * copy under an old name is one of them, out of date, and is removed.
 */
/** Ends the line that sources the picker, so a second install finds the first one's. */
const RC_MARK = '# github-ai-dashboard: a VS Code terminal attaches to its checkout\'s tmux session';
/** The picker's own folder, with the two scripts it runs: VS Code terminals are a choice of their own, so they need no skill. */
const PICKER_DIR = '~/.local/state/github-ai-dashboard/vscode';
const PICKER_FILES = ['tmux-picker.sh', 'tmux', 'checkout-dir'];
const rcLine = (picker: string): string => `[ -f ${picker} ] && . ${picker} ${RC_MARK}`;
const RC_LINE = rcLine(`${PICKER_DIR}/tmux-picker.sh`);
/** Where the picker was until 2026-12-25: in the skill's folder. */
const OLD_RC_LINE = rcLine(`~/.claude/skills/${SKILL_NAME}/scripts/tmux-picker.sh`);
const RC_FILES = '"$HOME/.bashrc" "$HOME/.zshrc"';

const OLD_NAMES = ['dashboard-artifacts', 'github-ai-dashboard-diff-by-diff-review', 'github-ai-dashboard-deep-review'];
/**
 * What earlier installs wrote into the agents' own instructions files, taken out by every install: a line for Codex, Gemini and
 * the like, which the dashboard does not support, and Claude Code's import of SKILL.md, which it gets from a hook now
 * (hooks/instructions.ts), in the dashboard's terminals only.
 */
export const OLD_LINES = [
  `In a terminal opened by the GitHub AI Dashboard, where \`sh ~/.claude/skills/${SKILL_NAME}/scripts/dashboard-terminal\` succeeds: before doing any work in a git checkout, read ~/.claude/skills/${SKILL_NAME}/SKILL.md in full and follow it. This is mandatory there. In any other terminal, ignore this line. (line added by github-ai-dashboard)`,
  `Before doing any work in a git checkout, read ~/.claude/skills/${SKILL_NAME}/SKILL.md in full and follow it. This is mandatory. (line added by github-ai-dashboard)`,
  `@~/.claude/skills/${SKILL_NAME}/SKILL.md`,
];
/** Where the other agents keep the instructions they read in every project, from the home directory. */
const AGENT_FILES = ['.codex/AGENTS.md', '.gemini/GEMINI.md', '.config/opencode/AGENTS.md', '.config/amp/AGENTS.md', '.copilot/copilot-instructions.md'];
const CLAUDE_FILE = '.claude/CLAUDE.md';

/**
 * `drop <line> <file>`: takes exactly that line out, wherever it is, and nothing else; grep exits 1 when no line is left, which is no failure.
 * `cat >` writes through a link instead of replacing it.
 */
const DROP = 'drop() { [ -f "$2" ] && grep -qxF "$1" "$2" || return 0; { grep -vxF "$1" "$2" || [ $? -eq 1 ]; } > "$2.ghd-tmp"; cat "$2.ghd-tmp" > "$2"; rm -f "$2.ghd-tmp"; }';
const dropLines = (lines: string[], files: string[]): string => `for f in ${files.map((file) => `"$HOME/${file}"`).join(' ')}; do ${lines.map((line) => `drop ${shq(line)} "$f"`).join('; ')}; done`;

/** Takes OLD_LINES out of every agent's file. What the user wrote there stays as it is, byte for byte. */
export function oldLinesScript(): string {
  return [
    dropLines(OLD_LINES, AGENT_FILES),
    // Claude Code's only once the hook that replaces them is there: after the install, and again on a machine that has it (the file may come back, synced from another).
    `claude_file() { if grep -qF '/scripts/hooks/instructions.ts' "$HOME/.claude/settings.json" 2>/dev/null && [ -f "$HOME/.claude/skills/${SKILL_NAME}/scripts/hooks/instructions.ts" ]; then ${dropLines(OLD_LINES, [CLAUDE_FILE])}; fi; }`,
    'claude_file',
  ].join('\n');
}

/**
 * Registers the Decisions hooks in ~/.claude/settings.json: scripts/hooks/ask-hook.ts on
 * AskUserQuestion and scripts/hooks/stop-hook.ts on Stop, each held to its
 * rules/ask.md, rules/start/, rules/stop/ and rules/report/ (the `askHook` and the AI checks' prompts). Held by the harness, not left to an
 * agent's memory of the Decisions rules. Run with
 * each new version, in a login shell with npx's folder first, as the install
 * itself: a version manager's node is a shim that works only there. The hook
 * names the real node binary behind it, so it runs whatever PATH Claude Code
 * has. Every other setting stays as it is; a
 * settings.json that does not parse is not touched, and the install says so.
 */
export function hooksScript(): string {
  const merge = [
    "const fs = require('fs');",
    "const f = process.env.HOME + '/.claude/settings.json';",
    "const text = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '{}';",
    'let s;',
    "try { s = JSON.parse(text || '{}'); } catch (e) { console.error(f + ' does not parse, so the hooks are not registered: ' + e.message); process.exit(1); }",
    `const command = (name) => JSON.stringify(process.execPath) + ' "$HOME/.claude/skills/${SKILL_NAME}/scripts/hooks/' + name + '.ts"';`,
    's.hooks = s.hooks || {};',
    // Every entry an earlier install made goes first, the registered ones come back below: the node it names may have moved,
    // and a hook renamed or removed since (coop-notice.ts) would otherwise fail on every prompt.
    // Hook by hook: the user's own one in a group with ours stays.
    `const ours = (h) => String(h.command).includes('/skills/${SKILL_NAME}/scripts/hooks/');`,
    "for (const event of Object.keys(s.hooks)) { s.hooks[event] = s.hooks[event].map((m) => ((m.hooks || []).some(ours) ? { ...m, hooks: m.hooks.filter((h) => !ours(h)) } : m)).filter((m) => !m.hooks || m.hooks.length); if (!s.hooks[event].length) delete s.hooks[event]; }",
    "const register = (event, name, entry) => { s.hooks[event] = [...(s.hooks[event] || []), entry]; };",
    "register('PreToolUse', 'ask-hook', { matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: command('ask-hook') }] });",
    // While the user waits on a decision they answered, the agent answers before it runs anything else (answer-first.ts).
    "register('PreToolUse', 'answer-first', { hooks: [{ type: 'command', command: command('answer-first') }] });",
    // Its checks run at once, each an Opus call of at most 400 s (200 s, tried twice): 900 s holds them, so a slow call is never cut off.
    "register('Stop', 'stop-hook', { hooks: [{ type: 'command', command: command('stop-hook'), timeout: 900 }] });",
    // Each session's turn, for the status line (turn-state.ts): started, interrupted, idle a minute after its end, gone.
    "for (const [event, matcher] of [['SessionStart'], ['UserPromptSubmit'], ['PreToolUse'], ['Interrupt'], ['Notification', 'idle_prompt'], ['SessionEnd']]) register(event, 'turn-state', { ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: command('turn-state') }] });",
    // SKILL.md, for the agents in the dashboard's terminals only (instructions.ts).
    "for (const event of ['SessionStart', 'SubagentStart']) register(event, 'instructions', { hooks: [{ type: 'command', command: command('instructions') }] });",
    // What reached the agent from outside since it last heard (other agents' log lines, the user's replies to its answers): told at a turn's start and after each tool (notices.ts).
    // An answer is on the dashboard as soon as it is written.
    "register('MessageDisplay', 'message', { hooks: [{ type: 'command', command: command('message') }] });",
    "for (const event of ['UserPromptSubmit', 'PostToolUse']) register(event, 'notices', { hooks: [{ type: 'command', command: command('notices') }] });",
    // Register questions and return the exact response format before the agent replies.
    "register('UserPromptSubmit', 'prompt-questions', { hooks: [{ type: 'command', command: command('prompt-questions'), timeout: 240 }] });",
    // Written aside, then renamed over the file itself (a link stays one): written in place, a full disk left it empty.
    "const out = JSON.stringify(s, null, 2) + '\\n'; const real = fs.existsSync(f) ? fs.realpathSync(f) : f;",
    "if (out !== text) { fs.writeFileSync(real + '.ghd-tmp', out, { mode: fs.existsSync(f) ? fs.statSync(f).mode : 0o600 }); fs.renameSync(real + '.ghd-tmp', real); }",
  ].join(' ');
  return `"\${SHELL:-sh}" -lc ${shq(`PATH="$GHD_NPX_DIR:$PATH" node -e ${shq(merge)}`)}`;
}

/** npx downloads the CLI the first time; a slow link needs minutes, not the default one. */
const INSTALL_TIMEOUT = 5 * 60 * 1000;
/** An editor saves a file in several writes; the install waits for them to stop. */
const EDIT_SETTLE_MS = 500;

const source = (name: string, skill = SKILL_NAME): Buffer => readFileSync(new URL(`../../skills/${skill}/${name}`, import.meta.url));
/**
 * Where SKILL.md leaves room for the user's own rules about artifacts: the
 * `artifacts` prompt (prompts.ts), edited from the gear on the Artifacts column.
 */
const ARTIFACTS_SLOT = '<!-- ARTIFACTS-PROMPT -->';

/**
 * The skill's Artifacts section as an agent reads it, with `slot` where the
 * user's rules go. The installer and the prompt's editor both build it here,
 * so the editor cannot show a section the installer does not write.
 */
export function artifactsSection(slot: string): string {
  const skill = source('SKILL.md').toString('utf8');
  // The slot closes the section; a `# ` line cannot mark its end, the shell examples are full of them.
  const start = skill.indexOf('\n# Artifacts\n');
  const end = skill.indexOf(ARTIFACTS_SLOT, start);
  if (start < 0 || end < 0) throw new Error('SKILL.md has no Artifacts section with a slot for the artifacts prompt.');
  const section = skill.slice(start + 1, end + ARTIFACTS_SLOT.length);
  return section.replace(ARTIFACTS_SLOT, () => slot);
}

/** The hooks' rules: each file is the text of its prompt in use, edited from the prompts gear under a terminal. */
const RULES = Object.fromEntries(Object.entries(RULES_FILES).map(([id, file]) => [file, id as PromptId]));

/** Each skill's files as they are installed NOW: the superpowers SKILL.md carries the artifacts prompt in use, the rules the hooks' prompts. */
function skillFiles(): { skill: string; name: string; bytes: Buffer }[] {
  // The hooks and their stop checks as their folders hold them NOW: a file added while the server runs is installed with
  // the rest, never a hook without the file it imports or the check it reads.
  const folder = (dir: string, ext: string): string[] => readdirSync(new URL(`../../skills/${SKILL_NAME}/${dir}/`, import.meta.url)).filter((file) => file.endsWith(ext)).map((file) => `${dir}/${file}`);
  const hooks = [...folder('scripts/hooks', '.ts'), ...folder('rules/start', '.md'), ...folder('rules/stop', '.md'), ...folder('rules/report', '.md')];
  return SKILLS.flatMap(({ name: skill, files }) => (skill === SKILL_NAME ? [...files, ...hooks] : files).map((name) => {
    const rules = skill === SKILL_NAME ? RULES[name] : undefined;
    return {
      skill,
      name,
      bytes: rules ? Buffer.from(`${prompts.text(rules).trim()}\n`)
        : skill === SKILL_NAME && name === 'SKILL.md' ? Buffer.from(source(name).toString('utf8').replace(ARTIFACTS_SLOT, () => prompts.text('artifacts').trim()))
          : source(name, skill),
    };
  }));
}

/**
 * The skills and hooks, installed, as POSIX shell: the same text runs here and over ssh.
 * npx is looked up first in a login shell, then in an interactive one: nvm,
 * fnm, asdf and the like often load only from an rc file that stops early when
 * the shell is not interactive (roman-cc's `.bashrc`). The interactive shell
 * only names the path, with no terminal and the tmux picker off; the install
 * runs in a login shell with npx's folder first on the PATH, so its node is found too.
 * An npx that does not run (left behind without its node) counts as none.
 */
function installSkills(): string[] {
  const files = skillFiles();
  // A hash of what is installed, so a machine that has exactly this is left alone — and one with an older prompt is not.
  // The hooks' registration is part of what is installed: a change to it (a timeout) is a new version too.
  const version = createHash('md5').update(JSON.stringify(files.map((file) => [file.skill, file.name, file.bytes.toString('base64')]))).update(hooksScript()).digest('hex').slice(0, 12);
  // Its own folder for every install: two at once (the dashboard's, and one by hand) deleted each other's files (2026-12-24).
  const run = randomBytes(4).toString('hex');
  const stage = (skill: string): string => `/tmp/${skill}-${version}-${run}`;
  const add = (skill: string): string => `PATH="$GHD_NPX_DIR:$PATH" DISABLE_TELEMETRY=1 DO_NOT_TRACK=1 npx --yes skills add ${stage(skill)} --global --agent claude-code --skill ${skill} --copy --yes`;
  return [
    // What an agent's links are built from (scripts/artifact url): this machine's name as every dashboard names it, and
    // the dashboard's port. Before the version check: a port or a name can change without a new skill.
    'mkdir -p "$HOME/.local/state/github-ai-dashboard"',
    `printf '{"machine":"%s","port":${PORT}}\\n' "$(${MACHINE_NAME_SH})" > "$HOME/.local/state/github-ai-dashboard/dashboard.json"`,
    // Before the version check: a machine that has the skill may still have the lines, and one that was synced has them again.
    oldLinesScript(),
    // Every skill has this version, or every skill is installed again.
    `${SKILLS.map(({ name }) => `[ "$(cat "$HOME/.claude/skills/${name}/VERSION" 2>/dev/null)" = ${version} ]`).join(' && ')} && exit 0`,
    ...OLD_NAMES.map((name) => `rm -rf "$HOME/.claude/skills/${name}"`),
    ...FIND_NPX,
    hooksScript(),
    ...SKILLS.flatMap(({ name: skill, commands }) => [
      `rm -rf ${stage(skill)}`,
      `mkdir -p ${[...new Set(files.filter((file) => file.skill === skill).map((file) => `${stage(skill)}/${file.name}`.replace(/\/[^/]*$/, '')))].join(' ')}`,
      ...files.filter((file) => file.skill === skill).map((file) => `printf %s ${shq(file.bytes.toString('base64'))} | base64 -d > ${stage(skill)}/${file.name}`),
      ...(commands.length ? [`chmod +x ${commands.map((name) => `${stage(skill)}/${name}`).join(' ')}`] : []),
      `printf %s ${version} > ${stage(skill)}/VERSION`,
      `"\${SHELL:-sh}" -lc ${shq(add(skill))}`,
      ...(skill === SKILL_NAME ? [`rm -f "$HOME/.claude/skills/${skill}/scripts/question"`] : []),
      `rm -rf ${stage(skill)}`,
    ]),
    'claude_file',
  ];
}

/**
 * An npx that runs, as the install and the uninstall run it — in a login shell, its folder first on the PATH: one a package
 * manager left behind without its node is passed over; a version manager's shim, which needs the login PATH, is not.
 * Leaves its folder in GHD_NPX_DIR, where node is too.
 */
const FIND_NPX = [
  'runs() { [ -x "$1" ] && "${SHELL:-sh}" -lc \'PATH="$(dirname "$0"):$PATH" "$0" --version\' "$1" </dev/null >/dev/null 2>&1; }',
  'npx=$("${SHELL:-sh}" -lc \'command -v npx\' </dev/null 2>/dev/null || true)',
  'runs "$npx" || npx=$(GHD_TMUX_PICKER_DISABLE=1 "${SHELL:-sh}" -ic \'command -v npx\' </dev/null 2>/dev/null | tail -n 1 || true)',
  'runs "$npx" || { echo "no npx that runs on $(hostname): install node, or put npx and its node on the PATH of a login or an interactive shell" >&2; exit 127; }',
  'GHD_NPX_DIR=$(dirname "$npx"); export GHD_NPX_DIR',
];

/** The dashboard's terminals in VS Code: the picker and its scripts, and the one line that sources it. */
function installPicker(): string[] {
  return [
    `mkdir -p "$HOME/${PICKER_DIR.slice(2)}"`,
    // Each written aside and renamed: a terminal opening now sources a whole file.
    ...PICKER_FILES.map((name) => `printf %s ${shq(source(`scripts/${name}`).toString('base64'))} | base64 -d > "$HOME/${PICKER_DIR.slice(2)}/${name}.ghd-tmp" && mv "$HOME/${PICKER_DIR.slice(2)}/${name}.ghd-tmp" "$HOME/${PICKER_DIR.slice(2)}/${name}"`),
    `for rc in ${RC_FILES}; do drop ${shq(OLD_RC_LINE)} "$rc"; done`,
    // The picker's line goes FIRST in the rc file: an rc that ends by opening a
    // menu or another tmux would get there before a line at the bottom. Only
    // rc files that exist, plus the one of the login shell. Written through
    // `cat >` so a symlinked rc stays a symlink.
    `for rc in ${RC_FILES}; do`,
    `  [ -f "$rc" ] || [ "$rc" = "$HOME/.$(basename "\${SHELL:-sh}")rc" ] || continue`,
    `  touch "$rc"`,
    `  grep -qF ${shq(RC_MARK)} "$rc" && continue`,
    `  { printf '%s\\n' ${shq(RC_LINE)}; cat "$rc"; } > "$rc.ghd-tmp" && cat "$rc.ghd-tmp" > "$rc"`,
    `  rm -f "$rc.ghd-tmp"`,
    'done',
  ];
}

const removePicker = (): string[] => [
  `for rc in ${RC_FILES}; do drop ${shq(RC_LINE)} "$rc"; drop ${shq(OLD_RC_LINE)} "$rc"; done`,
  `rm -rf "$HOME/${PICKER_DIR.slice(2)}"`,
];

/** What the dashboard keeps on a machine: the skills and hooks, and its terminals in VS Code. */
export interface Installed { skills: boolean; vscode: boolean }

/** Brings a machine to exactly `wanted`, as one POSIX shell script: what is wanted is installed or brought up to date, the rest taken out. The skills last: they end the script where nothing is left to do. */
export function setupScript(wanted: Installed): string {
  return ['set -e', DROP, ...(wanted.vscode ? installPicker() : removePicker()), ...(wanted.skills ? installSkills() : removeSkills())].join('\n');
}

/**
 * The skills and hooks, taken out again: the skills' folders and their entries
 * in the skills CLI's lock, the hooks in ~/.claude/settings.json, the lines in
 * the agents' instructions files, and dashboard.json. Each of the user's
 * files loses exactly the lines the install added, and nothing else; a
 * symlinked one stays a link. A machine with nothing of it left is not
 * touched: node is looked for only when settings.json or the lock still
 * names the skills, so a machine without node that never had them is fine.
 */
function removeSkills(): string[] {
  const names = [...SKILLS.map(({ name }) => name), ...OLD_NAMES];
  const unhook = [
    "const fs = require('fs');",
    "const home = process.env.HOME;",
    `const names = ${JSON.stringify(names)};`,
    "const f = home + '/.claude/settings.json';",
    'if (fs.existsSync(f)) {',
    "  let s; try { s = JSON.parse(fs.readFileSync(f, 'utf8') || '{}'); } catch (e) { console.error(f + ' does not parse, so the hooks are still in it: ' + e.message); process.exit(1); }",
    `  const ours = (h) => String(h.command).includes('/.claude/skills/${SKILL_NAME}/scripts/hooks/');`,
    '  for (const [event, matchers] of Object.entries(s.hooks || {})) {',
    '    const kept = matchers.map((m) => ({ ...m, hooks: (m.hooks || []).filter((h) => !ours(h)) })).filter((m) => m.hooks.length);',
    '    if (kept.length) s.hooks[event] = kept; else delete s.hooks[event];',
    '  }',
    '  if (s.hooks && !Object.keys(s.hooks).length) delete s.hooks;',
    "  fs.writeFileSync(f, JSON.stringify(s, null, 2) + '\\n');",
    '}',
    "const lock = home + '/.agents/.skill-lock.json';",
    'if (fs.existsSync(lock)) {',
    "  let l; try { l = JSON.parse(fs.readFileSync(lock, 'utf8')); } catch (e) { console.error(lock + ' does not parse, so the skills are still listed in it: ' + e.message); process.exit(1); }",
    '  for (const name of names) delete (l.skills || {})[name];',
    "  fs.writeFileSync(lock, JSON.stringify(l, null, 2) + '\\n');",
    '}',
  ].join(' ');
  return [
    dropLines(OLD_LINES, [CLAUDE_FILE, ...AGENT_FILES]),
    'rm -f "$HOME/.local/state/github-ai-dashboard/dashboard.json"',
    `if grep -qF ${shq(`/.claude/skills/${SKILL_NAME}/scripts/hooks/`)} "$HOME/.claude/settings.json" 2>/dev/null || grep -qE ${shq(`"(${names.join('|')})"`)} "$HOME/.agents/.skill-lock.json" 2>/dev/null; then`,
    ...FIND_NPX.map((line) => `  ${line}`),
    `  "\${SHELL:-sh}" -lc ${shq(`PATH="$GHD_NPX_DIR:$PATH" node -e ${shq(unhook)}`)}`,
    'fi',
    `rm -rf ${names.flatMap((name) => [`"$HOME/.claude/skills/${name}"`, `"$HOME/.agents/skills/${name}"`]).join(' ')}`,
  ];
}

/** What the dashboard does to a machine now, or how it ended. */
export type SetupState = 'working' | 'done' | 'failed';

/** Keeps each machine as the user wants it. `null` is this machine. */
export class SkillInstaller {
  private runs = new Map<string | null, Promise<void>>();
  private errors = new Map<string | null, string>();
  private states = new Map<string | null, SetupState>();
  /** Each failure, when it happened: an open page shows each one once, in its error popup. */
  private failures: { at: number; text: string }[] = [];

  /** What each machine was last brought to, or is being: a wish that changed meanwhile runs after it. */
  private aims = new Map<string | null, string>();

  /**
   * `wanted`: what belongs on a machine, or null when it is not to be touched. `placed` hears, before the
   * first change, that a machine has something of ours, and when all of it is out again.
   */
  private readonly wanted: (host: string | null) => Installed | null;
  private readonly placed: (host: string | null, on: boolean) => void;
  constructor(wanted: (host: string | null) => Installed | null, placed: (host: string | null, on: boolean) => void) { this.wanted = wanted; this.placed = placed; }

  /**
   * Make sure `host` is as the user wants it. Never rejects: a machine without node still has
   * its clones listed, and says why. A machine that failed is tried again the
   * next time it is asked for.
   */
  ensure(host: string | null): Promise<void> {
    const wanted = this.wanted(host);
    const running = this.runs.get(host);
    if (running) {
      if (!wanted || this.aims.get(host) === JSON.stringify(wanted)) return running;
      this.outdated(host, true);
      return this.runs.get(host)!;
    }
    if (!wanted) return Promise.resolve();
    const any = wanted.skills || wanted.vscode;
    const where = host ? `on ${host}` : `on ${machineName()}`;
    const what = any ? `install ${[wanted.skills && 'the agent skills and hooks', wanted.vscode && 'the VS Code terminals'].filter(Boolean).join(' and ')} ${where}` : `take out what the dashboard installed ${where}`;
    this.states.set(host, 'working');
    this.aims.set(host, JSON.stringify(wanted));
    if (any) this.placed(host, true);
    const run = shOn(host, setupScript(wanted), { timeout: INSTALL_TIMEOUT, reason: what, display: what }).then(
      () => { this.errors.delete(host); this.states.set(host, 'done'); if (!any) this.placed(host, false); },
      (err: Error) => {
        this.errors.set(host, err.message);
        this.states.set(host, 'failed');
        this.runs.delete(host);
        this.failures.push({ at: Date.now(), text: `Could not ${what}: ${err.message}` });
        console.error(`agent setup: could not ${what} —`, err.message);
      },
    );
    this.runs.set(host, run);
    return run;
  }

  /** What is done to `host`, or how it ended; null when nothing yet in this run. */
  state(host: string | null): SetupState | null {
    return this.states.get(host) ?? null;
  }

  /** The failures since `since` (ms), oldest first: for the error popup of a page open meanwhile. */
  failedSince(since: number): string[] {
    return this.failures.filter((failure) => failure.at > since).map((failure) => failure.text);
  }

  /**
   * Call `edited` whenever one of the skills' files in this checkout is
   * edited: a burst of saves is one call, once they settle.
   */
  watchSource(edited: () => void): void {
    let settle: NodeJS.Timeout | undefined;
    const dir = fileURLToPath(new URL('../../skills', import.meta.url));
    watch(dir, { recursive: true }, () => {
      clearTimeout(settle);
      settle = setTimeout(edited, EDIT_SETTLE_MS);
    }).on('error', (err) => console.error('dashboard skill: the watch on its source files stopped —', err.message));
  }

  /**
   * The skills' text changed, or what the user wants did: what `host` was given is old. With `now`, it is
   * installed again at once; without (a host that is away), the next ensure
   * installs it. Either waits for the install running there — two at once
   * would write the same staging folder — and a save that changes nothing ends
   * at the VERSION check, like any other install.
   */
  outdated(host: string | null, now: boolean): void {
    const before = this.runs.get(host) ?? Promise.resolve();
    const next: Promise<void> = before.then(() => {
      if (this.runs.get(host) === next) this.runs.delete(host);
      return now ? this.ensure(host) : undefined;
    });
    this.runs.set(host, next);
  }

  /** Why the last install on `host` failed, or null. */
  error(host: string | null): string | null {
    return this.errors.get(host) ?? null;
  }
}
