// What happened on a row, each with the time GitHub gives it: the stuff the
// notifications are read from (notifications.ts). Built from what judgeItem
// fetched for the row anyway — its timeline, commits, checks and description —
// so it costs no GitHub call of its own.
//
// Only what someone else did, and only what is about me: a review request of me
// or a team of mine, an assignment of me, a mention of me. Comments are not
// here: the verdict keeps them as CommentStamps, and notifications.ts reads
// those the same way.
import type { TimelineItem } from './github-api.ts';
import type { Happening, HappeningKind } from '../../shared/types.ts';

/** Who I am: my login, and my teams as `org/slug`. */
export interface Me { login: string; teams: string[] }

/** What the details of a row give for this. Absent fields are absent on an issue. */
export interface DatedDetails {
  createdAt: string;
  author: { login: string } | null;
  body?: string | null;
  timeline: TimelineItem[];
  commits?: { date: string; author?: string }[];
  statusCheckRollup?: Check[];
}

/** A check as `gh pr view --json statusCheckRollup` gives it: a CheckRun, or a StatusContext. */
interface Check {
  __typename?: string;
  name?: string;
  workflowName?: string;
  context?: string;
  conclusion?: string;
  state?: string;
  status?: string;
  startedAt?: string;
  completedAt?: string;
}

/** Every end of a check that is not a pass; neutral and skipped ones pass. */
export const FAILED = ['FAILURE', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED', 'CANCELLED', 'STALE'];
/** `checks` without the runs cancelled for a later run of the same check (cancel-in-progress): the later one says how it stands. */
export const standing = (checks: Check[]): Check[] => checks.filter((check) => check.conclusion?.toUpperCase() !== 'CANCELLED'
  || !checks.some((later) => later.name === check.name && later.workflowName === check.workflowName && (later.startedAt ?? '') > (check.startedAt ?? '')));
const OF_TYPE: Record<string, HappeningKind> = {
  MergedEvent: 'merged', ClosedEvent: 'closed', ReopenedEvent: 'reopened',
  ReadyForReviewEvent: 'ready', ConvertToDraftEvent: 'draft', HeadRefForcePushedEvent: 'force-pushed',
};
/** Commits pushed this close before a force push by the same person are that push. */
const SAME_PUSH_MS = 10 * 60 * 1000;

/** Whether `body` names me or a team of mine: `@me`, but not `@me-too` or `@me/team`. */
export function namesMe(body: string, me: Me): boolean {
  const text = body.toLowerCase();
  return [me.login, ...me.teams].map((name) => `@${name.toLowerCase()}`).some((name) => {
    for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) if (!/[\w/-]/.test(text[at + name.length] ?? '')) return true;
    return false;
  });
}

/** Everything dated on the row that someone other than me did, oldest first. */
export function happeningsOf(d: DatedDetails, me: Me, mine: boolean): Happening[] {
  const found: Happening[] = [];
  const add = (what: HappeningKind, at: string | undefined, by: string | null, detail = ''): void => {
    if (at && by !== me.login) found.push({ what, at, by, detail });
  };
  const author = d.author?.login ?? null;
  if (d.body && namesMe(d.body, me)) add('mentioned', d.createdAt, author);

  const myTeams = new Set(me.teams.map((team) => team.toLowerCase()));
  const pushes = d.timeline.filter((item) => item.__typename === 'HeadRefForcePushedEvent');
  for (const item of d.timeline) {
    const by = item.actor?.login ?? null;
    if (item.__typename === 'ReviewRequestedEvent') {
      const reviewer = item.requestedReviewer;
      if (reviewer?.login === me.login) add('review-requested', item.createdAt, by);
      else if (reviewer?.combinedSlug && myTeams.has(reviewer.combinedSlug.toLowerCase())) add('review-requested', item.createdAt, by, reviewer.combinedSlug);
    } else if (item.__typename === 'AssignedEvent') {
      if (item.assignee?.login === me.login) add('assigned', item.createdAt, by);
    } else if (OF_TYPE[item.__typename]) add(OF_TYPE[item.__typename]!, item.createdAt, by);
  }

  // Commits in a row by one person are one push of theirs.
  const commits = d.commits ?? [];
  for (let start = 0; start < commits.length;) {
    let end = start;
    while (end + 1 < commits.length && commits[end + 1]!.author === commits[start]!.author) end++;
    const by = commits[start]!.author ?? null;
    const at = commits[end]!.date;
    const forced = pushes.some((push) => push.actor?.login === by && Date.parse(push.createdAt) - Date.parse(at) >= 0 && Date.parse(push.createdAt) - Date.parse(at) < SAME_PUSH_MS);
    if (!forced) add('commits', at, by, String(end - start + 1));
    start = end + 1;
  }

  // The checks of my PR's head commit, as they finished: failed when the first failed, passed when the last of all-green did.
  const checks = standing(d.statusCheckRollup ?? []);
  if (mine && checks.length) {
    const done = (check: Check): string | undefined => check.completedAt || check.startedAt;
    const failing = checks.filter((check) => FAILED.includes((check.conclusion || check.state || check.status || '').toUpperCase()));
    const running = checks.some((check) => (check.__typename === 'StatusContext'
      ? ['PENDING', 'EXPECTED'].includes((check.state || '').toUpperCase())
      : (check.status || '').toUpperCase() !== 'COMPLETED'));
    if (failing.length) add('ci-failed', failing.map(done).filter(Boolean).sort()[0], null, failing.map((check) => check.name || check.context || '').filter(Boolean).join(', '));
    else if (!running) add('ci-passed', checks.map(done).filter(Boolean).sort().at(-1), null);
  }
  return found.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}
