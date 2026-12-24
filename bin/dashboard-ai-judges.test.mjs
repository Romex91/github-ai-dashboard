// The dashboard's own questions to its models, on the harness of dashboard-ai.test.mjs: that snapshot follows an
// agent and its hooks, this one what the dashboard asks by itself about GitHub, the checkouts and the terminals.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scenario } from './fixtures/dashboard-ai-harness.mjs';
import { until } from './fixtures/dashboard-ai-http.mjs';

const repo = 'acme/release-dashboard';
const mine = { number: 42, title: 'Keep saved report links working', branch: 'stable-report-links' };
const review = { number: 51, title: 'Load charts on demand', branch: 'lazy-charts' };
const mentioned = { number: 38, title: 'Switch the report store to SQLite', branch: 'sqlite-store' };
const assigned = { number: 23, title: 'Old report links answer 404 after a rename' };
const asked = { number: 17, title: 'How long should reports be kept?' };
const page = (kind, { number }) => `https://github.com/${repo}/${kind}/${number}`;

await scenario({
  url: import.meta.url,
  name: 'dashboard-ai-judges',
  title: 'Dashboard judges prompt trace',
  intro: 'Prompts the dashboard sends to live models on its own: about GitHub rows, checkouts, notifications and terminals. GitHub, the user and the agent are scripted. Paths, IDs, and times are normalized.',
  smoke: 'the dashboard lists the scripted GitHub rows',
  live: 'record the questions the dashboard asks its models by itself',
  // The in-depth and stall judges are off under TWIN_SERVERS unless asked for. Fixed commit dates give fixed commit ids.
  env: { TWIN_DEEP_JUDGE: 'true', DASHBOARD_AI_STRETCH: `\nTitle: ${asked.title}\n`, GIT_AUTHOR_DATE: '2026-01-02T09:00:00Z', GIT_COMMITTER_DATE: '2026-01-02T09:00:00Z', BASH_SILENCE_DEPRECATION_WARNING: '1', PS1: '$ ' },
  setup,
  session,
  check({ events, calls }) {
    const called = new Set(calls.map(call => call.operation));
    for (const { id, source } of events.filter(event => event.kind === 'helper')) assert.ok(called.has(id), `No model call for ${source}`);
    const startup = events.find(event => event.source === 'dashboard-startup').id;
    assert.deepEqual(calls.filter(call => call.operation === startup && !call.input.includes('nickname')).map(call => call.input.slice(0, 300)), [],
      'Every call the dashboard makes must be named by the scenario');
  },
});

/** Three checkouts of one repository: my pull request with an agent in it, a pull request to review, and a branch without one. */
function setup({ home, work, write, run, ago }) {
  const git = (path, ...args) => run('git', ['-C', path, '-c', 'user.name=Alex', '-c', 'user.email=alex@example.test', ...args]).trim();
  const commit = (path, message) => { git(path, 'add', '.'); git(path, 'commit', '-qm', message); };
  const links = `const reports = new Map();

export function save(report) {
  reports.set(report.name, report);
  return \`/reports/\${encodeURIComponent(report.name)}\`;
}

export function open(link) {
  return reports.get(decodeURIComponent(link.split('/').pop()));
}
`;
  const page42 = page('pull', mine);
  write(join(work, 'src/links.js'), links);
  write(join(work, 'src/startup.js'), `import { drawCharts } from './charts.js';

export function start(page) {
  page.showReports();
  drawCharts(page);
  page.ready();
}
`);
  write(join(work, 'src/charts.js'), 'export function drawCharts(page) {\n  page.charts.forEach(chart => chart.draw());\n}\n');
  commit(work, 'Add report links and charts');

  git(work, 'checkout', '-qb', review.branch);
  write(join(work, 'src/startup.js'), `export function start(page) {
  page.showReports();
  import('./charts.js').then(({ drawCharts }) => drawCharts(page));
  page.ready();
}
`);
  commit(work, 'Load charts after the report list');

  git(work, 'checkout', '-qb', mine.branch, 'main');
  write(join(work, 'src/links.js'), links.replace('reports.set(report.name, report);\n  return `/reports/${encodeURIComponent(report.name)}`', 'reports.set(report.id, report);\n  return `/reports/${report.id}`')
    .replace("reports.get(decodeURIComponent(link.split('/').pop()))", "reports.get(link.split('/').pop())"));
  commit(work, 'Link reports by id');

  const origin = `https://github.com/${repo}.git`;
  const clone = (name, branch) => {
    const path = join(home, 'Projects', name);
    git(work, 'clone', '-q', '--branch', branch, work, path);
    git(path, 'remote', 'set-url', 'origin', origin);
    return path;
  };
  clone('release-dashboard-review', review.branch);
  const docs = clone('release-dashboard-docs', 'main');
  git(docs, 'checkout', '-qb', 'document-retention');
  write(join(docs, 'README.md'), `${readFileSync(join(docs, 'README.md'), 'utf8')}\nReports are kept for 30 days. TODO: say how to keep one longer.\n`);
  git(work, 'remote', 'add', 'origin', origin);
  for (const branch of ['main', mine.branch]) git(work, 'update-ref', `refs/remotes/origin/${branch}`, branch);

  // The notifications look back a week. What is older than that is on the rows only, so each notification is one kind of event.
  const old = 9 * 24 * 60;
  const by = login => ({ login });
  const pull = ({ number, title, branch }, author, lists, minutes, { view = {}, threads = {}, diff } = {}) => {
    const own = [mine.branch, review.branch].includes(branch);
    const head = own ? git(work, 'rev-parse', branch) : 'c0ffee0000000000000000000000000000000038';
    return {
      number, title, repo, author, lists, url: page('pull', { number }), updatedAt: ago(minutes),
      diff: diff ?? `${git(work, 'diff', `main...${branch}`)}\n`,
      view: {
        reviewDecision: 'REVIEW_REQUIRED', statusCheckRollup: [], comments: [], reviews: [], reviewRequests: [], latestReviews: [], updatedAt: ago(minutes),
        isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED', author: by(author), labels: [], body: '', headRefName: branch, headRefOid: head, ...view,
      },
      threads: {
        url: page('pull', { number }), createdAt: ago(minutes + 300), timelineItems: { nodes: [] }, comments: { nodes: [] },
        commits: { nodes: [{ commit: { oid: head, message: title, committedDate: ago(minutes + 310), author: { user: by(author) } } }] },
        reviewThreads: { nodes: [] }, ...threads,
      },
    };
  };
  const issue = ({ number, title }, author, lists, minutes, view) => ({
    number, title, repo, author, lists, url: page('issues', { number }), updatedAt: ago(minutes),
    view: { body: '', createdAt: ago(minutes + 600), author: by(author), labels: { nodes: [] }, assignees: { nodes: [] }, comments: { nodes: [] }, timelineItems: { nodes: [] }, ...view },
  });
  return {
    github: {
      teams: ['acme/web'],
      prs: [
        pull(mine, 'alex', ['author'], 40, { view: {
          body: 'Reports are linked by id, so renaming a report keeps its saved links working.',
          statusCheckRollup: [
            { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: ago(62), completedAt: ago(61), detailsUrl: `https://github.com/${repo}/actions/runs/1/job/1` },
            { __typename: 'CheckRun', name: 'link tests', status: 'COMPLETED', conclusion: 'FAILURE', startedAt: ago(62), completedAt: ago(58), detailsUrl: `https://github.com/${repo}/actions/runs/1/job/2` },
          ],
          comments: [{ author: by('sam'), createdAt: ago(40), url: `${page42}#issuecomment-1001`, body: 'Links saved before this change hold the report name. @alex, can you keep those opening for a month?' }],
        } }),
        pull(review, 'sam', ['review-requested'], 90, {
          view: { body: 'The report list shows before the chart code loads. Startup drops from 900 ms to 400 ms on my laptop.', reviewRequests: [{ __typename: 'Team', name: 'web', slug: 'acme/web' }] },
          threads: { timelineItems: { nodes: [{ __typename: 'ReviewRequestedEvent', createdAt: ago(90), actor: by('sam'), requestedReviewer: { combinedSlug: 'acme/web' } }] } },
        }),
        pull(mentioned, 'kim', ['mentions'], 120, {
          view: { body: 'Moves saved reports from memory to SQLite.', comments: [
            { author: by('alex'), createdAt: ago(old + 60), url: `${page('pull', mentioned)}#issuecomment-1002`, body: 'Does this keep reports over a restart?' },
            { author: by('kim'), createdAt: ago(old), url: `${page('pull', mentioned)}#issuecomment-1003`, body: '@alex Yes, they are on disk now.' },
            { author: by('kim'), createdAt: ago(120), url: `${page('pull', mentioned)}#issuecomment-1005`, body: '@sam I will rebase this after lunch, no need to look before that.' },
          ] },
          diff: 'diff --git a/src/store.js b/src/store.js\nnew file mode 100644\n--- /dev/null\n+++ b/src/store.js\n@@ -0,0 +1,2 @@\n+import { DatabaseSync } from \'node:sqlite\';\n+export const store = new DatabaseSync(\'reports.db\');\n',
        }),
      ],
      issues: [
        issue(assigned, 'kim', ['assignee'], old, {
          body: 'Rename a report, then open a link saved before the rename. It answers 404.', labels: { nodes: [{ name: 'bug' }] }, assignees: { nodes: [by('alex')] },
          timelineItems: { nodes: [{ __typename: 'AssignedEvent', createdAt: ago(old), actor: by('kim'), assignee: by('alex') }] },
        }),
        issue(asked, 'sam', ['mentions'], old, {
          body: 'Reports pile up. I suggest 30 days.',
          comments: { nodes: [{ databaseId: 1004, author: by('kim'), createdAt: ago(old), url: `${page('issues', asked)}#issuecomment-1004`, body: '@alex do the release notes link to reports older than 30 days?', reactions: { nodes: [] } }] },
        }),
      ],
    },
    // What the agent's terminal shows, and the background shell its Claude Code session keeps, as the process table names one.
    terminal: {
      screen: '⏺ The link test fails on links saved by name. I pushed nothing.\n⏺ Watching the checks of pull request 42.\n\n❯ \n  1 shell still running',
      background: ': ~/.claude/shell-snapshots/snapshot-sh.sh; while :; do sleep 5; done',
    },
  };
}

async function session({ smoke, root, home, server, query, bashPane, begin, note, helper, asking, event, toolUse, coopFrom, stateOf, tmuxCommand, request, work }) {
  const checkout = name => join(home, 'Projects', name);
  const log = () => readFileSync(join(root, 'dashboard.log'), 'utf8');
  if (smoke) {
    const listed = await request('GET', `${server.origin}/`);
    for (const { title } of [mine, review, mentioned, assigned, asked]) assert.ok(listed.includes(title), `The dashboard does not list "${title}"`);
    return;
  }

  begin('The dashboard reads GitHub');
  const about = (item, type) => input => input.startsWith('You are a JSON API.') && input.includes(`\nTitle: ${item.title}\n`) && input.includes(`\nType: ${type}\n`);
  // A pull request with a checkout has two rows and one question: the harness fails on a second one, as on any call not named here.
  const row = async (name, item, type) => assert.equal((await helper(name, about(item, type), swept)).length, 1, `${name} was asked about more than once`);
  const swept = () => {
    assert.doesNotMatch(log(), /AI sweep failed|in-depth judgement failed|stall check failed/);
    return log().includes('AI sweep: ');
  };
  await row('my-pull-request', mine, 'My PR');
  await row('pull-request-to-review', review, 'Review requested from me');
  await row('pull-request-mentioning-me', mentioned, 'Mentioned in this PR');
  await row('issue-assigned-to-me', assigned, 'Assigned to me');
  const [, again] = await helper('issue-mentioning-me',
    input => about(asked, 'Mentioned in this issue')(input) || input.startsWith('You gave the answer below.'), swept);
  assert.ok(again, 'An answer over the length limit was not asked for again');

  // What each pull request's two rows were told, as kept for the `bad` button: the same question, the same answer.
  const sent = subject => JSON.parse(readFileSync(join(root, 'dashboard/data/sent-prompts', `${createHash('md5').update(`status ${subject}`).digest('hex')}.json`), 'utf8'));
  for (const [section, item, name] of [['mine', mine, 'release-dashboard'], ['review', review, 'release-dashboard-review']]) {
    const [listed, checkedOut] = [sent(`${section}\0${page('pull', item)}`), sent(`checkout\0${checkout(name)}`)];
    assert.deepEqual([checkedOut.prompt, checkedOut.answer], [listed.prompt, listed.answer], `Pull request ${item.number} reads differently on its checkout`);
  }

  begin('A checkout without a terminal is judged in depth');
  const inDepth = name => [input => input.startsWith('You are inside') && input.includes(checkout(name)), () => existsSync(join(stateOf(checkout(name)), 'todo.md'))];
  await helper('review-checkout', ...inDepth('release-dashboard-review'));
  await helper('checkout-without-a-pull-request', ...inDepth('release-dashboard-docs'));

  begin('The user adds a TODO item to a checkout already judged');
  const list = join(stateOf(checkout('release-dashboard-review')), 'todo.md');
  const before = readFileSync(list, 'utf8');
  const item = 'Check what the page shows when the chart code fails to load';
  await request('POST', query('/api/todo-add', { subject: page('pull', review), field: 'item' }), { _todoNew: { item } });
  note('The user added to the checklist of pull request 51', item);
  await helper('review-checkout-again', input => input.startsWith('# What changed since your last answer'), () => swept() && readFileSync(list, 'utf8') !== before);

  begin('The agent ends its turn with a watcher running');
  coopFrom(bashPane, 'link-fixer', 'The link test fails on links saved by name.');
  toolUse('Bash', { command: 'gh pr checks 42 --watch', run_in_background: true }, () => 'Command running in background with ID: checks1');
  event('Notification', { notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
  const verdict = () => Object.entries(existsSync(join(root, 'dashboard/data/turn-stalls.json')) ? JSON.parse(readFileSync(join(root, 'dashboard/data/turn-stalls.json'), 'utf8')) : {})
    .find(([addr, stall]) => addr === work && stall.at)?.[1];
  await helper('stall-check', input => input.includes('Decide whether the work here has stalled'), verdict);
  note('The checkout’s row shows', verdict().stalled ? `Stalled... ${verdict().nextStep || verdict().status}` : verdict().status);

  begin('Notifications are judged before they pop up');
  const popups = async () => JSON.parse(await request('GET', query('/api/notifications', { since: '0' }))).notifications;
  await popups();
  const kept = () => (existsSync(join(root, 'dashboard/data/notifications.json')) ? Object.values(JSON.parse(readFileSync(join(root, 'dashboard/data/notifications.json'), 'utf8'))) : []);
  const judged = () => kept().filter(each => each.judged).length === 4;
  const needsMe = (item, happened) => input => input.startsWith('You read one thing that happened on GitHub') && input.includes(`Title: ${item.title}\n`) && input.split('# What happened')[1].includes(happened);
  await helper('comment-on-my-pull-request', needsMe(mine, '@sam'), judged);
  await helper('failed-checks-on-my-pull-request', needsMe(mine, 'checks of my PR'), judged);
  await helper('review-request', input => input.startsWith('You explain a GitHub review request'), judged);
  await helper('comment-between-others', needsMe(mentioned, '@kim'), judged);
  assert.ok(kept().every(each => !each.judged.failed), 'A notification was not judged');
  note('The desktop pops up', (await popups()).map(({ title, body }) => `${title}\n${body}`).join('\n\n') || 'Nothing.');

  begin('The user marks a status as bad');
  const key = `mentioned\0${page('pull', mentioned)}`;
  const dialog = await request('GET', query('/api/bad-output', { key }));
  const write = /\/api\/bad-rule\?[^'"]+/.exec(dialog)?.[0].replaceAll('&amp;', '&');
  assert.ok(write, 'The "bad" dialog has no button to write a rule');
  const why = 'It does not say who has to act next.';
  note('The user pressed bad on pull request 38 and wrote', why);
  const written = await request('POST', new URL(write, server.origin).href, { _badWhy: why }, undefined, 300_000);
  assert.match(written, /_badRule/);
  await helper('bad-rule', input => input.startsWith('You review the output of another AI agent.'));

  begin('A new terminal gets a name');
  const docs = checkout('release-dashboard-docs');
  await request('POST', query('/api/terminals/new', { clonePath: docs }), {});
  const terminals = () => tmuxCommand(['list-sessions', '-F', '#{session_name}\t#{pane_id}\t#{@ghs_checkout}']).split('\n').map(line => line.split('\t'));
  const [, pane] = terminals().find(([, , path]) => path === docs);
  // Its own prompt names this machine and its user: gone from the screen and from the lines above it.
  tmuxCommand(['send-keys', '-t', pane, "PS1='$ '; clear", 'Enter']);
  await until(() => tmuxCommand(['capture-pane', '-p', '-t', pane]) === '$', 'the new shell');
  tmuxCommand(['clear-history', '-t', pane]);
  const typed = 'git --no-pager diff --stat; grep -n TODO README.md';
  tmuxCommand(['send-keys', '-t', pane, typed, 'Enter']);
  await until(() => /TODO: say how[^]*\n\$$/.test(tmuxCommand(['capture-pane', '-p', '-t', pane])), 'the output of the new terminal');
  note('The user opened a terminal and typed', typed);
  await request('GET', query('/api/terminals', { clonePath: docs }), undefined, undefined, 60_000);
  await helper('terminal-name', input => input.includes('\n# Its name now\n'));
  note('The terminal is now called', terminals().find(([, , path]) => path === docs)[0]);

  // Every row is judged by now. What was answered once is not asked again.
  begin('The page is opened again, refreshed, and the dashboard restarted');
  // As a browser scrolled to the end: each row drawn without a verdict asks for its own.
  const openPage = async () => {
    const html = await request('GET', `${server.origin}/`);
    for (const [, row] of html.matchAll(/@get\('(\/api\/ai-row\?[^']+)'\)/g)) await request('GET', server.origin + row.replaceAll('&amp;', '&'), undefined, undefined, 60_000);
  };
  for (const [what, act] of [
    ['opened the page again', openPage],
    ['pressed Refresh', () => request('POST', query('/api/refresh', {}), {}, undefined, 60_000)],
    ['restarted the dashboard and opened the page', async () => { await server.restart(); await openPage(); }],
  ]) {
    assert.deepEqual(await asking(act), [], `The user ${what}, and the dashboard asked its models again`);
    note(`The user ${what}`, 'No model is asked.');
  }

  begin('A prompt is saved while the models do not answer');
  const editor = await request('GET', query('/api/prompt-editor', { id: 'prCorrespondence', key }));
  const text = JSON.parse(/"_prompt":\{"prCorrespondence":("(?:[^"\\]|\\.)*")/.exec(editor)[1]);
  const down = join(root, 'models-down');
  writeFileSync(down, '');
  // Only the rows this prompt writes are asked about: pull request 38. One that failed is asked about on every page view.
  const asksOnce = async (what, act) => {
    const asked = await asking(act);
    assert.deepEqual(asked.map(about(mentioned, 'Mentioned in this PR')), [true], `The user ${what}: ${asked.length} questions`);
  };
  await asksOnce('saved the prompt', () => request('POST', query('/api/prompt', { id: 'prCorrespondence' }), { _prompt: { prCorrespondence: `${text}\n\nName who has to act next.` } }));
  await asksOnce('opened the page', openPage);
  note('The user added a line to the prompt of mentioned pull requests, and opened the page', 'Each time the one pull request it is about is asked about. Neither question gets an answer.');
  rmSync(down);
  await asksOnce('opened the page, with the models back', openPage);
  await helper('pull-request-mentioning-me-again', about(mentioned, 'Mentioned in this PR'));
  assert.deepEqual(await asking(openPage), [], 'A row answered after its failure is asked about again');
}
