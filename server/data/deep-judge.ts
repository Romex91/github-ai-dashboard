// The in-depth judge: claude opus, run INSIDE a checkout of a PR's branch.
//
// The haiku judge (ai-status.ts) sees a digest of the PR. This one also sees
// the code — every file of the checkout, on this machine or on an ssh host —
// and answers two things: where the PR really stands, and three concrete
// options for what to do next (the tray's TODO panel).
//
// Two fences, both in the command line and neither in the prompt:
// - READ-ONLY: `--restricted --tools Read,Grep,Glob`. There is no tool that
//   edits a file or runs a command, so no wording in a prompt can make it act.
// - CAGED IN A JSON API: `--json-schema`. The CLI validates the reply against
//   ANSWER and hands it back as `structured_output`. The prompt texts are
//   editable (Settings tab) and say nothing about format, so an edit can change
//   what the answer SAYS and never what shape it has.
import { createHash } from 'node:crypto';
import { runIn, shq, ssh } from '../lib/helpers.ts';
import { claudeEnv } from './ai-status.ts';
import { readCacheEntry, writeCacheEntry } from './ai-cache.ts';
import { prompts } from './prompts.ts';
import { terminalLogs } from './tmux.ts';
import { parseCloneAddr, type AiVerdict, type Clone, type DashItem, type NextStep } from '../../shared/types.ts';

/** An opus run that reads a repository takes minutes, not seconds. */
const DEEP_TIMEOUT = 10 * 60 * 1000;
const STEPS = 3;

const ANSWER = {
  type: 'object',
  additionalProperties: false,
  required: ['statusText', 'statusClass', 'nextSteps'],
  properties: {
    statusText: { type: 'string' },
    statusClass: { type: 'string', enum: ['good', 'warning', 'bad'] },
    nextSteps: {
      type: 'array',
      minItems: STEPS,
      maxItems: STEPS,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'detail'],
        properties: { title: { type: 'string' }, detail: { type: 'string' } },
      },
    },
  },
};

const CLAUDE_ARGS = [
  '-p', '--model', 'opus',
  '--restricted', '--tools', 'Read,Grep,Glob',
  '--no-session-persistence',
  '--output-format', 'json', '--json-schema', JSON.stringify(ANSWER),
];

/** What the in-depth judge said about one PR. */
export interface DeepVerdict {
  statusText: string;
  statusClass: string;
  nextSteps: NextStep[];
}

/**
 * What an answer depends on. The same key is the same question, so it is not
 * asked twice: the PR's head, its last comment and its checks, the checkout's
 * own head and whether it has uncommitted work, and the two prompt texts.
 *
 * NOT the row's age and not which files are dirty — both change with nothing
 * to re-judge, and every miss here is minutes of opus. NOT the terminals
 * either, for the same reason twice over: a terminal someone is working in
 * changes every second. They are read when a judgement runs, and what makes
 * one run is still the PR or the checkout moving.
 */
export function deepKey(item: DashItem, ai: AiVerdict, clone: Clone): string {
  return createHash('md5').update(JSON.stringify([
    'deep', item.html_url, ai.headRefOid, ai.lastCommentAt, ai.ci,
    clone.path, clone.localHead, clone.dirty,
    prompts.text('deepJudge'), prompts.text('nextSteps'),
  ])).digest('hex');
}

function buildPrompt(ai: AiVerdict, clone: Clone, username: string, terminals: string): string {
  const { host, path } = parseCloneAddr(clone.path);
  return `You are inside a checkout of this pull request's branch${host ? ` on the machine ${host}` : ''}: ${path}
You can read any file in it. You cannot change anything and cannot run commands.

# What to judge

${prompts.fill('deepJudge', { username })}

# Next steps

${prompts.fill('nextSteps', { username })}

Give exactly ${STEPS} options.

# The checkout

Branch: ${clone.currentBranch}
Local HEAD: ${clone.localHead}
PR head on GitHub: ${ai.headRefOid}${clone.localHead === ai.headRefOid ? ' (the same commit)' : ' (DIFFERENT from the local HEAD)'}
Uncommitted changes: ${clone.dirty ? clone.changedFiles.join(', ') : 'none'}

# Terminals open in the checkout

What the tmux terminals of this checkout show right now, newest lines last. It is
what I and my agents have been doing here: a test that fails, a build still
running, a question an agent is waiting on. Weigh it like the uncommitted changes.

${terminals || '(none)'}

# The pull request

${ai.chatContext}
`;
}

/** Ask opus, from inside `clone`. Answers from the cache when this exact question was asked before. */
export async function deepJudge(key: string, ai: AiVerdict, clone: Clone, username: string): Promise<DeepVerdict> {
  const cached = readCacheEntry(key);
  if (cached?.nextSteps) return { statusText: cached.statusText, statusClass: cached.statusClass, nextSteps: cached.nextSteps };
  const prompt = buildPrompt(ai, clone, username, await terminalLogs(clone.path));
  const { host, path } = parseCloneAddr(clone.path);
  const options = { stdin: prompt, timeout: DEEP_TIMEOUT, reason: `in-depth judgement in ${clone.path}` };
  const raw = host
    // A login shell: the remote user's PATH is where their claude is, and a bare ssh command line does not load it.
    ? await ssh(host, `exec "$SHELL" -lc ${shq(`cd ${shq(path)} && DISABLE_AUTOUPDATER=1 ${['claude', ...CLAUDE_ARGS].map(shq).join(' ')}`)}`, options)
    : await runIn(clone.path, 'claude', CLAUDE_ARGS, { ...options, env: claudeEnv() });
  const reply = JSON.parse(raw);
  const answer = reply.structured_output as DeepVerdict | undefined;
  // The CLI validates against ANSWER. This is for the reply that has no answer at all.
  if (reply.is_error || !answer || answer.nextSteps?.length !== STEPS) {
    throw new Error(`in-depth judge gave no usable answer in ${clone.path}: ${String(reply.result ?? raw).slice(0, 500)}`);
  }
  const verdict: DeepVerdict = { statusText: answer.statusText, statusClass: answer.statusClass, nextSteps: answer.nextSteps };
  writeCacheEntry(key, { ...verdict, timestamp: new Date().toISOString() });
  return verdict;
}
