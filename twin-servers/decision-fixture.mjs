#!/usr/bin/env node
// A decision report asked in this container, for ab-tests/report-chat.abtest.ts, and its agent's part of the talk.
// Runs INSIDE a twin container, in the app's folder, on that side's own skill: the page is that side's assets/report.html, and
// the agent answers with that side's `report answer-question`. The test pipes this file in (`docker exec -i <container>
// node --input-type=module - <command>`), so a control from before it runs it too.
//
//   take <name> <checkout>...          prints the first of them no other instance holds, once there is one: an answered
//                                      page opens its checkout's next question, so two decisions never share a checkout
//   ask <name> <checkout>              prints the report's path on the dashboard
//   queue <name> <checkout>            a second decision, behind the first: it opens once the agent moves on from that one
//   answer <name> <checkout> <words>   the agent answers what the user typed there
//   next <name> <checkout>             the agent moves on after a pick
//   end <name> <checkout>              its terminal closes, its files go, and the checkout is free
//
// <name> is the test instance's own: a tmux session and a report of that name, so instances running at once share nothing.
// `report ask` itself is not run: it needs Chrome and an AI judge, which check what an agent wrote. This report's words are fixed.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const [command, name, checkout, words] = process.argv.slice(2);
if (!/^[\w-]+$/.test(name ?? '') || !checkout) throw new Error('usage: take|ask|queue|answer|next|end <name> <checkout> [words]');
const SKILL = join(process.cwd(), 'skills', 'github-ai-dashboard-superpowers');
const dirOf = (path) => join(homedir(), '.local/state/github-ai-dashboard/checkouts', path.replaceAll('/', '%'));
const DIR = dirOf(checkout);
const run = (bin, args, env = {}) => execFileSync(bin, args, { cwd: checkout, encoding: 'utf8', env: { ...process.env, ...env } }).trim();
const tmux = (...args) => run('tmux', ['-u', ...args]);
/** What a program started in the session's own pane would have. */
const inside = () => {
  const [TMUX, TMUX_PANE] = tmux('list-panes', '-t', `=${name}`, '-F', '#{socket_path},#{pid},0 #{pane_id}').split(' ');
  return { TMUX, TMUX_PANE };
};

/** The report of the second decision the instance `name` asks. */
const queued = (name) => `${name}-next`;

/** Everything the instance `name` made in the checkout `path`, all of it or what it got to, and its hold on it. */
function end(name, path) {
  const dir = dirOf(path), store = join(dir, 'artifacts');
  if (spawnSync('tmux', ['has-session', '-t', `=${name}`]).status === 0) tmux('kill-session', '-t', `=${name}`);
  for (const id of existsSync(store) ? readdirSync(store) : []) {
    if (readFileSync(join(store, id, 'meta'), 'utf8').includes(`\nterminal=${name}\n`)) rmSync(join(store, id), { recursive: true });
  }
  for (const slug of [name, queued(name)]) rmSync(join(dir, 'reports', slug), { recursive: true, force: true });
  rmSync(lock(path), { recursive: true, force: true });
}

const option = (key, title, summary, recommended) => ({ key, name: title, summary, recommended, color: recommended ? 'green' : 'grey' });
const REPORT = {
  kind: 'decision', ask: { asked: true },
  title: 'When should I run the full suite?',
  problem: 'The full suite takes 20 minutes and delays review.',
  options: [option('A', 'Run now', 'I wait for all tests before requesting review.', false), option('B', 'Run during review', 'Review starts now. Failures may need another pass.', true)],
  sections: [
    { id: 's1', type: 'steps', title: 'What you see', steps: ['Open the review request', 'Read the checks'], outcomes: ['All results are there', 'The full suite is pending'] },
    { id: 's2', type: 'custom', title: 'The suites', asked: 'show me the suites', text: Array.from({ length: 24 }, (_, i) => `Suite ${i + 1}: ${50 + i * 3} seconds`).join('\n') },
  ],
};

/** The decision `content` asked from the instance's terminal; its path on the dashboard. */
function asked(content, env = {}) {
  const report = join(DIR, 'reports', content.slug);
  mkdirSync(report, { recursive: true });
  const key = randomBytes(24).toString('hex');
  writeFileSync(join(report, 'key'), key);
  const template = readFileSync(join(SKILL, 'assets/report.html'), 'utf8');
  const start = template.indexOf('>', template.search(/<script type="application\/json" id="report">/)) + 1;
  const page = join(report, 'report.html');
  writeFileSync(page, `${template.slice(0, start)}\n${JSON.stringify(content)}\n${template.slice(template.indexOf('</script>', start))}`);
  const ask = { key, thread: randomBytes(12).toString('hex'), question: content.title, options: content.options.map((o) => ({ key: o.key, name: o.name })) };
  const said = run('sh', [join(SKILL, 'scripts/artifact'), 'add', page, `Decide: ${content.title}`, `${content.slug}.html`],
    { ...inside(), ARTIFACT_ASK: JSON.stringify(ask), ARTIFACT_CHAT_SINCE: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), ...env });
  return new URL(/link: (\S+)/.exec(said)[1]).pathname;
}

/** Held by the instance named in it; one that failed never lets go, so after five minutes it is anybody's. */
const HELD_MS = 5 * 60_000;
const lock = (path) => `/tmp/decision-${path.replaceAll('/', '%')}`;

if (command === 'take') {
  const expired = (path) => Date.now() - (statSync(lock(path), { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > HELD_MS;
  const free = () => process.argv.slice(4).find((path) => {
    // One instance clears up what another left; the rest wait for it.
    const clearing = `${lock(path)}.clearing`;
    if (expired(path) && mkdirSync(clearing, { recursive: true })) {
      if (expired(path)) end(readFileSync(join(lock(path), 'name'), 'utf8'), path);
      rmSync(clearing, { recursive: true });
    }
    return !existsSync(lock(path)) && mkdirSync(lock(path), { recursive: true });
  });
  let mine;
  while (!(mine = free())) await new Promise((resolve) => setTimeout(resolve, 500));
  writeFileSync(join(lock(mine), 'name'), name);
  console.log(mine);
} else if (command === 'ask') {
  tmux('new-session', '-d', '-s', name, '-c', checkout);
  tmux('set-option', '-t', `=${name}:`, '@ghs_checkout', checkout);
  // Where scripts/artifact learns the links it prints; the installer writes it, and no installer runs here.
  mkdirSync(DIR, { recursive: true });
  writeFileSync(join(dirname(dirname(DIR)), 'dashboard.json'), '{"machine":"twin","port":3000}\n');
  console.log(asked({ ...REPORT, slug: name }));
} else if (command === 'queue') {
  console.log(asked({ ...REPORT, slug: queued(name), title: 'Who should review it?', problem: 'Two people know this code.',
    options: [option('A', 'The author', 'They know every line, and miss their own mistakes.', false), option('B', 'The other one', 'Fresh eyes. They need an hour to read it.', true)] }, { ARTIFACT_QUEUED: '1' }));
} else if (command === 'answer') {
  console.log(run('node', [join(SKILL, 'scripts/report'), 'answer-question', words], inside()));
} else if (command === 'next') {
  console.log(run('node', [join(SKILL, 'scripts/report'), 'show-next-decision'], inside()));
} else if (command === 'end') end(name, checkout);
else throw new Error(`no command ${command}`);
