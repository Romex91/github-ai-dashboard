import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { frames } from './fixtures/dashboard-ai-http.mjs';
import { bashTerminal, scenario } from './fixtures/dashboard-ai-harness.mjs';

await scenario({
  url: import.meta.url,
  name: 'dashboard-ai',
  title: 'Dashboard prompt trace',
  intro: 'Content delivered to the scripted main agent and prompts supplied by the dashboard to live models. Paths, IDs, and times are normalized.',
  smoke: 'dashboard routes terminal input through tmux and the installed tool hook',
  live: 'record the live dashboard conversation and helper-model calls',
  session,
  check({ events, calls }) {
    const reportAsks = new Set(events.filter(event => event.source === 'report-ask').map(event => event.id));
    assert.equal(calls.filter(call => reportAsks.has(call.operation)).length, 2, 'One verdict for each of the two reports: revising one in the same session must reuse it');
  },
});

async function session({ smoke, work, server, query, terminalId, checkoutId, checkoutPath, readme, scripts, secrets, artifactOrder, bashPane,
  begin, record, event, assistant, stop, toolUse, bash, report, prepare, readUpdates, rememberArtifacts, coopFrom, run, request, prompt }) {
  const checkoutQuery = { clonePath: work };
  const questions = new Map();
  const decisions = new Map();

  // The simulated browser discovers artifact IDs from the server-rendered
  // terminal bar. It reads the decision key next to the report as the page does.
  async function terminalBar(match) {
    const url = query('/api/terminals/row', checkoutQuery);
    const observed = record('dashboard', { name: 'Terminal bar stream', stream: true, request: { method: 'GET', url } });
    const response = await frames(url, (_event, data) => {
      if (!data.includes(`id="term-arts-${terminalId.replace(/\W/g, '')}"`)) return;
      const questionLinks = [...data.matchAll(/\/api\/question\?checkout=[^'&]+(?:&amp;|&)id=([\w-]+)/g)];
      const reportLinks = [...data.matchAll(/href="([^"]+\/dir\/report\.html)"/g)];
      const visible = { questions: [], decisions: [] };
      for (const [, id] of questionLinks) {
        questions.set(id, query('/api/question', { checkout: checkoutId, id }));
        visible.questions.push(id);
      }
      for (const [, link] of reportLinks) {
        const page = new URL(link.replace(/&amp;/g, '&'), server.origin);
        const id = page.pathname.split('/')[2];
        decisions.set(id, page.href);
        visible.decisions.push(id);
      }
      if (match(visible, data)) return { ...visible, patch: data };
    });
    observed.response = response.patch;
    return response;
  }

  async function decisionState(id, choice, note) {
    const link = decisions.get(id);
    assert.ok(link, 'The rendered terminal bar did not expose a decision link');
    const keyResponse = await fetch(new URL('key', link), { headers: { Connection: 'close' }, signal: AbortSignal.timeout(5000) });
    assert.equal(keyResponse.status, 200);
    const key = (await keyResponse.text()).trim();
    assert.match(key, /^[a-f0-9]{48}$/);
    if (!secrets.some(([secret]) => secret === key)) secrets.push([key, '[report key]']);
    const params = { checkout: checkoutPath, id, key };
    if (choice !== undefined) {
      if (choice) await request('POST', `${server.origin}/api/pick`, JSON.stringify({ ...params, pick: choice, note }), 'text/plain');
      else await request('POST', query('/api/report-chat', params), { _chatWords: note });
    }
    const url = query('/api/pick-state', params);
    const observed = record('dashboard', { name: 'Decision state', stream: true, request: { method: 'GET', url } });
    observed.response = await frames(url, (_event, data) => data ? JSON.parse(data) : undefined);
    return observed.response;
  }

  begin('A question in the terminal');
  assert.match(event('SessionStart').map(result => result.hookSpecificOutput.additionalContext).join(''), /# GitHub AI Dashboard superpowers/);
  const firstQuestion = 'ChatGBT, do saved report links still open?';
  const start = await prompt(firstQuestion, !smoke);
  if (smoke) {
    const result = toolUse('AskUserQuestion', { questions: [{ question: 'Which link?' }] },
      () => assert.fail('A denied tool must not run'));
    assert.equal(result?.hookSpecificOutput.permissionDecision, 'deny');
    return;
  }
  assert.match(start.map(result => result.hookSpecificOutput?.additionalContext ?? '').join(''), /Q: ChatGBT, do saved report links still open\?/);
  toolUse('Read', { file_path: readme }, () => {
    coopFrom(bashPane, bashTerminal, 'Shortened the footer text.');
    return readFileSync(readme, 'utf8');
  });
  const coop = bash('sh scripts/coop new', () => run('sh', [join(scripts, 'coop'), 'new']));
  assert.match(coop, new RegExp(`\\[${bashTerminal}\\] Shortened the footer text`), 'The cooperation log did not show the other terminal’s entry');

  begin('The dashboard requires the question verbatim');
  const wrong = stop('Q: ChatGPT, do saved report links still open?\nA: Yes.');
  assert.match(wrong[0]?.reason, /Q: ChatGBT, do saved report links still open\?/);
  assert.equal((await terminalBar(() => true)).questions.length, 0);
  assistant(`Q: ${firstQuestion}\nA: Yes. A saved link opens the attached report.`);
  toolUse('Read', { file_path: readme }, () => {
    rememberArtifacts();
    assert.equal(artifactOrder.size, 1, 'The dashboard published the answer before the next tool ran');
    return readFileSync(readme, 'utf8');
  });
  const answered = await terminalBar(({ questions }) => questions.length === 1);
  const questionId = answered.questions[0];
  assert.match(await request('GET', questions.get(questionId)), /A saved link opens the attached report/);
  stop('I finished checking the saved links.', true);

  begin('The agent asks for a decision');
  assistant('I’ll open a dashboard decision about when to run the smoke tests.');
  prepare('smoke', 'When should smoke tests run?');
  const asked = report('ask', 'smoke', [], [0, 1]);
  if (asked.includes('NOT asked')) {
    assert.match(asked, /Retry: report ask/);
    assert.match(report('ask', 'smoke'), /^asked /);
  } else assert.match(asked, /^asked /);
  const decision = await terminalBar(({ decisions }) => decisions.length === 1);
  const askedId = decision.decisions[0];
  assert.equal((await decisionState(askedId)).state, 'pending');

  begin('Another question arrives while the decision is pending');
  const pendingQuestion = 'How long does the smoke check take?';
  assert.match((await prompt(pendingQuestion)).map(result => result.hookSpecificOutput?.additionalContext ?? '').join('\n'), /still hasn't decided/);
  const denied = toolUse('AskUserQuestion', {
    questions: [{
      header: 'Smoke check', question: 'Which smoke check do you want timed?', multiSelect: false,
      options: [
        { label: 'Startup check', description: 'Time the dashboard startup check.' },
        { label: 'Browser check', description: 'Time the browser smoke test.' },
      ],
    }],
  }, () => assert.fail('A denied tool must not run'));
  assert.equal(denied?.hookSpecificOutput.permissionDecision, 'deny');
  prepare('second', 'Which smoke check should we open first?');
  assert.match(report('ask', 'second'), /^queued /);
  assert.equal((await terminalBar(() => true)).decisions.length, 1, 'Only the first decision of a chain is shown');
  report('withdraw', 'second');
  stop(`Q: ${pendingQuestion}\nA: About eight seconds.\n\n${decisions.get(askedId)}`);
  assert.ok((await terminalBar(({ questions }) => questions.length === 2)).questions.includes(questionId));

  begin('The user picks an option and replies in Questions');
  const picked = await readUpdates(async () => assert.equal((await decisionState(askedId, 'B', '')).state, 'answered'));
  assert.match(picked.text, /^My answer on ".*": B: Review during smoke tests$/);
  assert.doesNotMatch(picked.told, /B: Review during smoke tests/, 'The words are the user\'s message alone');
  assert.match(picked.told, /`show-next-decision`/);
  assert.doesNotMatch(picked.told, /^Q:/m);
  const answerWith = (...args) => bash(`node scripts/report ${args.map(arg => /\s/.test(arg) ? `"${arg}"` : arg).join(' ')}`, () => run(process.execPath, [join(scripts, 'report'), ...args]));
  assert.match(answerWith('show-next-decision'), /is closed/);
  const followup = 'Shoud I reopen\nthe same report link?';
  const url = new URL(questions.get(questionId));
  url.pathname = '/api/question-reply';
  const update = await readUpdates(async () => {
    assert.match(await request('POST', url.href, { _qReply: followup }), /waiting for the agent/);
  });
  assert.ok(update.text.endsWith(`: ${followup}`));
  assert.ok(update.told.includes(`Q: ${followup}`));
  stop(`Q: ${followup}\nA: Yes, reopen the same link.`);
  await terminalBar((_visible, patch) => patch.includes('Yes, reopen the same link.'));
  const thread = await request('GET', questions.get(questionId));
  assert.match(thread, /Yes, reopen the same link/);
  assert.doesNotMatch(thread, /waiting for the agent/);

  begin('The user asks a question in decision chat');
  report('set', 'smoke', ['--summary', 'The baseline smoke check takes eight seconds.']);
  assert.match(report('ask', 'smoke'), /^asked /);
  const revision = await terminalBar(({ decisions }) => decisions.some(id => id !== askedId));
  const revisedId = revision.decisions.find(id => id !== askedId);
  const chat = 'Can the full suite run later?';
  const chatResult = await readUpdates(async () => assert.equal((await decisionState(revisedId, '', chat)).questionPending, true));
  assert.match(chatResult.text, /Can the full suite run later\?$/);
  assert.match(chatResult.told, /`answer-question "<your answer>"`/);
  assert.match(stop('The full suite can wait.')[0]?.reason, /answer-question/, 'The turn cannot end while the user waits');
  assert.match(answerWith('answer-question', 'Yes. The full suite can run after the smoke check.'), /with your answer/);
  const again = (await terminalBar(({ questions, decisions }) => questions.length === 3 && !decisions.includes(revisedId))).decisions[0];
  assert.equal((await decisionState(again)).state, 'pending', 'The decision takes a pick again');
  stop(`I answered in the report's chat.\n\n${decisions.get(again)}`);
}
