// Every prompt text a person can edit, with its history.
//
// What is editable is the INSTRUCTIONS of each agent — what to look for, how to
// weigh it, what to suggest. What is not editable is everything around them:
// the data an agent is shown and the shape of its answer are put there by the
// code that calls it (ai-status.ts, deep-judge.ts, launch-chat.ts), so no edit
// can break the parsing of a reply.
//
// History works like a document's version history: a save ADDS a version and
// nothing is ever overwritten or deleted. Restoring version 3 saves its text
// again as the newest version. Version 0 is the text built into this file.
//
// One store for the whole server, not one per data directory: a row has ONE
// verdict (GithubService.rows), so the prompt behind it cannot differ by page.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROMPT_IDS, type PromptDoc, type PromptId, type PromptVersion } from '../../shared/types.ts';

interface Definition {
  title: string;
  usedBy: string;
  placeholders: string[];
  builtIn: string;
}

const CORRESPONDENCE_USED_BY = 'haiku — judges every row of the Correspondence tab that is';

const DEFINITIONS: Record<PromptId, Definition> = {
  prStatus: {
    title: 'Pull request status',
    usedBy: 'haiku — judges every PR I opened or was asked to review',
    placeholders: [],
    builtIn: `- statusText should contain the most important details about the PR: ongoing discussions, unfixed issues, pending tasks, or if it's time to ping reviewers. Pick details that are most important for me.
- ALWAYS prefix usernames with @ in statusText (e.g. @alice, @bob). Never write bare usernames.
- Check approval requirements: reviewDecision "APPROVED" means all branch protection requirements are met. "REVIEW_REQUIRED" means approvals are still needed — mention pending reviewers by name.
- good: Approved + CI green/no CI = ready to merge
- warning: Awaiting review with CI passing/no CI, or approved with CI failures, or CI still running. Some questions or concerns are left unanswered. Mention who still needs to review.
- bad: CI failures without approval, or stale 50+ days
- For review-requested PRs: focus on what the reviewer needs to know`,
  },
  prCorrespondence: {
    title: 'Pull request correspondence',
    usedBy: `${CORRESPONDENCE_USED_BY} a PR I was mentioned in or commented on`,
    placeholders: ['username'],
    builtIn: `- correspondence: Your primary focus. Return a "correspondence" array of ALL relevant conversation starting from the first time {username} appears, in chronological order. Very important to extract ALL citations so outside readers understand what happened without opening the PR.
- statusText: if there was a response, or conversation is just hanging waiting somebody. What is the current state of the discussion involving {username}?
- Consider emoji reactions as implicit response (e.g. thumbs-up on a comment means acknowledgment). Mention reactions in statusText.
- Consider appropriate code change as implicit response. Mention in statusText
- good: discussion resolved, my points addressed, or PR state makes it moot
- warning: discussion ongoing, may need my input
- bad: {username} was asked something and haven't responded, or my comment was ignored
- autoArchive: set to true if {username}'s involvement is trivial and not worth tracking. Examples: only approved with "LGTM", only left emoji reactions, only short acknowledgments like "thanks" or "looks good". If there is any meaningful conversation, code review feedback, or unresolved questions involving {username}, set to false.`,
  },
  issueStatus: {
    title: 'Issue status',
    usedBy: 'haiku — judges every issue assigned to me or created by me',
    placeholders: ['username'],
    builtIn: `- ALWAYS start statusText with "Waiting on @username:" or "Action needed by @username:" identifying who must act next based on the comment thread
- If no comments exist, use the assignee(s). If no assignee, use the issue author.
- bad: I ({username}) need to take action and haven't yet
- warning: Issue is active, may need my attention soon, or I should check in
- good: No action needed from me right now (waiting on others, stale/low-priority, or I already responded)
- Be specific about what action is needed if any`,
  },
  issueCorrespondence: {
    title: 'Issue correspondence',
    usedBy: `${CORRESPONDENCE_USED_BY} an issue I was mentioned in or commented on`,
    placeholders: ['username'],
    builtIn: `- correspondence: Your primary focus. Return a "correspondence" array of ALL relevant conversation starting from the first time {username} appears, in chronological order. Very important to extract ALL citations so outside readers understand what happened without opening the issue.
- statusText: if there was a response, or conversation is just hanging waiting somebody. What is the current state of the discussion involving {username}?
- Consider emoji reactions as implicit response (e.g. thumbs-up on a comment means acknowledgment). Mention reactions in statusText.
- If no response yet but issue is closed, note that it's resolved
- good: discussion resolved, my points addressed, or issue closed
- warning: discussion ongoing, may need my input
- bad: {username} was asked something and haven't responded, or my comment was ignored
- autoArchive: set to true if {username}'s involvement is trivial and not worth tracking. Examples: only left emoji reactions, only short acknowledgments like "thanks" or "looks good". If there is any meaningful conversation or unresolved questions involving {username}, set to false.`,
  },
  deepJudge: {
    title: 'In-depth judgement of a checked-out PR',
    usedBy: 'opus — runs read-only inside a checkout (local or ssh) of a PR\'s branch and writes that row\'s status',
    placeholders: ['username'],
    builtIn: `Judge where this pull request really stands. I am @{username}.

- Do not trust the description or the comments: open the files the diff touches and the code around them, and check the claims against the code.
- For every unresolved review comment, find the lines it is about and decide whether the current code already answers it.
- For a failing check, find what in this branch most likely breaks it.
- Notice what the checkout says that GitHub does not: uncommitted changes, commits not pushed, a branch behind its remote.
- statusText: one or two sentences on the real state and what blocks it. Prefix usernames with @.
- good: nothing is needed from me, or it is ready to merge
- warning: it moves, but something needs my attention soon
- bad: it is blocked on me, broken, or going stale`,
  },
  nextSteps: {
    title: 'Next steps for the TODO panel',
    usedBy: 'opus — the same run as the in-depth judgement; its three suggestions fill the tray\'s TODO panel',
    placeholders: ['username'],
    builtIn: `Suggest what @{username} could do next on this pull request.

- Each option must be something I can start on right now: name the file and function to change, the person to ask and what to ask them, or the check to rerun.
- The options are alternatives of different size, not a sequence: the smallest thing that unblocks the PR, the thorough fix, and one option that is not code (ask, split the PR, close it).
- Put the option you would pick first.
- Never suggest "review the code" or "investigate": you have just done that, say what you found.`,
  },
  terminalName: {
    title: 'Name of a tmux terminal',
    usedBy: 'haiku — names a terminal opened from a row\'s tmux button, from what is on its screen',
    placeholders: [],
    builtIn: `Name this terminal session after what is being done in it, so I can tell it from its neighbours at a glance.

- Say the task, not the tool: "fix-flaky-login-spec", not "running-rspec".
- If an AI agent is working in it, name what the agent was asked to do.
- If nothing has happened yet, call it "idle-shell".`,
  },
};

export class PromptStore {
  private readonly dir: string;
  /** Saved versions by prompt, as last read or written. One process owns the directory, so this cannot go stale. */
  private saved = new Map<PromptId, PromptVersion[]>();

  constructor(dir: string) { this.dir = dir; }

  /** Every version of one prompt, oldest first, starting with the built-in. */
  versions(id: PromptId): PromptVersion[] {
    let saved = this.saved.get(id);
    if (!saved) {
      const file = join(this.dir, `${id}.json`);
      saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as PromptVersion[] : [];
      this.saved.set(id, saved);
    }
    return [{ n: 0, at: null, text: DEFINITIONS[id].builtIn, restoredFrom: null }, ...saved];
  }

  /** The files changed underneath (settings-sync.ts pulled a newer history): read them again on next use. */
  forget(): void {
    this.saved.clear();
  }

  /** The text in use: the newest version. */
  text(id: PromptId): string {
    return this.versions(id).at(-1)!.text;
  }

  /** The text in use, with each `{name}` it may use replaced. A `{word}` that is not one of them stays as written. */
  fill(id: PromptId, values: Record<string, string | number>): string {
    return this.text(id).replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
  }

  /**
   * Save `text` as the newest version and return it. Text equal to the one in
   * use is not a new version, and the current one is returned. Text that is
   * word for word an older version is that version, restored.
   */
  save(id: PromptId, text: string): PromptVersion {
    if (!text.trim()) throw new Error('A prompt cannot be empty. To go back to the built-in text, pick "Built-in" in its history and save.');
    const versions = this.versions(id);
    const current = versions.at(-1)!;
    if (current.text === text) return current;
    const restored = versions.findLast((entry) => entry.text === text);
    const version: PromptVersion = { n: current.n + 1, at: Date.now(), text, restoredFrom: restored?.n ?? null };
    const saved = [...versions.slice(1), version];
    mkdirSync(this.dir, { recursive: true });
    const file = join(this.dir, `${id}.json`);
    // Whole file, renamed into place: half a history is worse than a failed save.
    writeFileSync(`${file}.tmp`, JSON.stringify(saved, null, 1));
    renameSync(`${file}.tmp`, file);
    this.saved.set(id, saved);
    return version;
  }

  doc(id: PromptId): PromptDoc {
    const { title, usedBy, placeholders } = DEFINITIONS[id];
    return { id, title, usedBy, placeholders, versions: this.versions(id) };
  }

  docs(): PromptDoc[] {
    return PROMPT_IDS.map((id) => this.doc(id));
  }
}

/** A URL or a signal named a prompt: make sure it is one. */
export function promptId(name: string): PromptId {
  if (!(PROMPT_IDS as readonly string[]).includes(name)) throw new Error(`Unknown prompt: ${name}`);
  return name as PromptId;
}

export const prompts = new PromptStore(new URL('../../data/prompts/', import.meta.url).pathname);
