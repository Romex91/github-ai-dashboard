// instructions.ts — the hook on SessionStart and SubagentStart: gives the agent SKILL.md, in a terminal the dashboard
// opened and nowhere else (the user, 2026-12-25: every other terminal is plain claude). An import in ~/.claude/CLAUDE.md
// did it before, for every session on the machine. SessionStart comes again after a compaction, and so does the text.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { terminalOf, type HookInput } from './context.ts';

/** Claude Code passes on a hook's text up to this many characters; a longer one only as a file's name. */
const CAP = 10_000;
/** Claude Code's own agents that read no CLAUDE.md either. */
const PLAIN_AGENTS = ['Explore', 'Plan', 'web-fetch'];

/** The skills beside this one. Claude Code lists none of them (disable-model-invocation), so no other claude picks one up: the agents here are told of them. */
const OTHER_SKILLS = ['github-ai-dashboard-explain-diff', 'github-ai-dashboard-suggest-improvements'];

const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput & { hook_event_name: string; agent_type?: string };
const subagent = input.hook_event_name === 'SubagentStart';
if (!process.env.GHD_STOP_HOOK && !(subagent && PLAIN_AGENTS.includes(input.agent_type ?? '')) && terminalOf(input)) {
  const file = join(import.meta.dirname, '../../SKILL.md');
  const others = OTHER_SKILLS.map((name) => {
    const path = join(import.meta.dirname, '../../..', name, 'SKILL.md');
    return `- ${path}: ${/^description: (.*)$/m.exec(readFileSync(path, 'utf8'))![1]}`;
  });
  const text = `Instructions of the user's, for every session in this terminal (${file}):\n\n${readFileSync(file, 'utf8')}\n\nMore skills: read the file when its description fits.\n${others.join('\n')}`;
  const additionalContext = text.length <= CAP ? text : `Before doing any work, read ${file} in full and follow it. This is mandatory.`;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext } }));
}
