import { spawn } from 'node:child_process';
import { runCmd } from './helpers.ts';
import { writeFileSync, mkdirSync, readdirSync, unlinkSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { platform } from 'node:os';

const PROMPTS_DIR = new URL('../../data/chat-prompts/', import.meta.url).pathname;
mkdirSync(PROMPTS_DIR, { recursive: true });

export function cleanChatPrompts(maxAgeDays = 1) {
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const file of readdirSync(PROMPTS_DIR)) {
    const filePath = join(PROMPTS_DIR, file);
    if (!existsSync(filePath)) continue;
    const fileStat = statSync(filePath);
    if (fileStat.mtimeMs < cutoff) {
      unlinkSync(filePath);
      removed++;
    }
  }
  if (removed > 0) console.log(`Cleaned ${removed} stale chat prompt(s)`);
}

// Opens a new terminal window running `claude`, with the PR/issue context handed
// to it as a file under data/chat-prompts/.
export interface LaunchChatOptions {
  prompt: string;
  url: string;
  repo: string;
  number: number;
  title: string;
  isIssue?: boolean;
  branch?: string | null;
  aiStatus?: string;
  /** Every action needs `clonePath`; checkout and clone also need `branch`. */
  action?: 'checkout' | 'pull' | 'clone' | 'chat-here';
  clonePath?: string;
}

export async function launchChat({ prompt, url, repo, number, title, isIssue, branch, aiStatus, action = 'chat-here', clonePath }: LaunchChatOptions) {
  const itemType = isIssue ? 'issue' : 'PR';
  const repoShort = repo.split('/').pop();

  if (clonePath && action === 'checkout' && branch) {
    await runCmd('git', ['checkout', branch], { cwd: clonePath });
  } else if (clonePath && action === 'pull') {
    await runCmd('git', ['pull'], { cwd: clonePath });
  } else if (action === 'clone' && clonePath && branch) {
    await runCmd('gh', ['repo', 'clone', repo, clonePath]);
    await runCmd('git', ['checkout', branch], { cwd: clonePath });
  }

  const promptFile = join(PROMPTS_DIR, `${repoShort}-${number}-${Date.now()}.md`);
  const promptContent = `# Context: ${itemType} #${number} — ${title}

- Repo: ${repo}
- URL: ${url}
- Type: ${itemType}
${branch ? `- Branch: ${branch}` : ''}
${aiStatus ? `- AI Status: ${aiStatus}` : ''}

## Instructions

You are helping me with ${itemType} #${number} in ${repo}.
The full context (diff, comments, timeline, CI status) is below.
Start by giving a brief summary of the current state, then help with the code.

## Full Context

${prompt}
`;
  writeFileSync(promptFile, promptContent);

  if (!clonePath) {
    throw new Error('No local clone path provided — cannot launch chat without a repo checkout.');
  }
  const workDir = clonePath;

  const claudeCmd = `claude --append-system-prompt-file ${JSON.stringify(promptFile)} "In short sentence, summarize the context"`;

  if (platform() === 'win32') {
    const script = `@echo off\r\ncd /d ${JSON.stringify(workDir)}\r\n${claudeCmd}\r\n`;
    const scriptPath = join(PROMPTS_DIR, `launch-${Date.now()}.cmd`);
    writeFileSync(scriptPath, script);
    spawn('cmd', ['/c', 'start', 'cmd', '/k', scriptPath], { stdio: 'ignore', detached: true }).unref();
  } else {
    if (platform() === 'darwin') {
      const cmd = `cd ${JSON.stringify(workDir)} && ${claudeCmd}`;
      spawn('osascript', ['-e', `tell application "Terminal" to do script ${JSON.stringify(cmd)}`], { stdio: 'ignore', detached: true }).unref();
    } else {
      const scriptPath = join(PROMPTS_DIR, `launch-${Date.now()}.sh`);
      writeFileSync(scriptPath, `#!/bin/bash\ncd ${JSON.stringify(workDir)}\n${claudeCmd}\n`, { mode: 0o755 });
      const terminals = [
        ['gnome-terminal', ['--', 'bash', scriptPath]],
        ['konsole', ['-e', 'bash', scriptPath]],
        ['xfce4-terminal', ['-e', `bash ${scriptPath}`]],
        ['xterm', ['-e', 'bash', scriptPath]],
      ];
      let launched = false;
      for (const [bin, args] of terminals as [string, string[]][]) {
        const found = await runCmd('which', [bin]).then(() => true, () => false);
        if (found) {
          spawn(bin, args, { stdio: 'ignore', detached: true }).unref();
          launched = true;
          break;
        }
      }
      if (!launched) {
        throw new Error('No supported terminal emulator found. Tried: ' + terminals.map(term => term[0]).join(', '));
      }
    }
  }
}
