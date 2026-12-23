// The `gh` of the prompt snapshots: answers the dashboard's own GitHub calls from the scenario's github.json,
// in GitHub's shapes, and fails on any other. A pull request or issue says which searches list it (`lists`).
import { readFileSync } from 'node:fs';

const [file, ...args] = process.argv.slice(2);
const { prs, issues, teams } = JSON.parse(readFileSync(file, 'utf8'));
const me = 'alex';
const command = args.join(' ');
const field = name => new RegExp(`${name}\\(number:(\\d+)\\)`).exec(command)?.[1];
const numbered = (list, number) => list.find(item => item.number === Number(number));
const json = value => process.stdout.write(JSON.stringify(value) + '\n');
const listed = item => ({
  title: item.title, html_url: item.url, repository_url: `https://api.github.com/repos/${item.repo}`, number: item.number,
  updated_at: item.updatedAt, state: 'open', user: { login: item.author },
});

if (args[0] === '--version') console.log('gh version 2.75.0');
else if (command.startsWith('api user/teams')) process.stdout.write(teams.map(team => `${team}\n`).join(''));
else if (command.startsWith('api user ')) console.log(me);
else if (command.startsWith('api search/issues?q=')) {
  const [, who, type] = /q=([\w-]+):@me\+type:(pr|issue)/.exec(command);
  json({ items: (type === 'pr' ? prs : issues).filter(item => item.lists.includes(who)).map(listed) });
} else if (/^api repos\/\S+\/stacks\?/.test(command)) json([]);
else if (/^api repos\/\S+\/branches\//.test(command)) {
  const pr = prs.find(each => command.includes(`/branches/${each.view.headRefName} `));
  if (!pr) fail('gh: Branch not found (HTTP 404)');
  console.log(pr.view.headRefOid);
} else if (command.startsWith('api graphql') && command.includes('viewer {')) json({ data: { viewer: { login: me }, search: { nodes: [] } } });
else if (command.startsWith('api graphql') && field('pullRequest')) json({ data: { repository: { pullRequest: numbered(prs, field('pullRequest')).threads } } });
else if (command.startsWith('api graphql') && field('issue')) json({ data: { repository: { issue: numbered(issues, field('issue')).view } } });
else if (command.startsWith('pr list')) {
  json(prs.filter(pr => pr.view.headRefName === args[args.indexOf('--head') + 1])
    .map(pr => ({ number: pr.number, title: pr.title, url: pr.url, state: 'OPEN', headRefName: pr.view.headRefName, updatedAt: pr.updatedAt })));
} else if (command.startsWith('pr view')) json(numbered(prs, args[2]).view);
else if (command.startsWith('pr diff')) process.stdout.write(numbered(prs, args[2]).diff);
else fail(`Unexpected external GitHub call: ${command}`);

function fail(message) {
  console.error(message);
  process.exit(1);
}
