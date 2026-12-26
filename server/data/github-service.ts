// The model. Everything that shells out — gh, git, claude, the terminal, the
// VS Code — lives behind this class and the modules under server/data/, and what
// comes out is plain data: DashItem rows, verdicts on them, scans, sync results.
// No request ever waits on a CLI call unless the process has only just started.
//
// One pass every REFRESH_MS: the list queries (github-api.ts), the clone walk and the
// update check, then a sweep that judges every row that is new, moved on,
// whose verdict is older than verdictTtl(), or mine with checks still running.
// A page rendered after that carries every verdict in its HTML; a row the sweep
// has not reached yet asks for its own.
//
// A restart costs GitHub nothing (CLAUDE.md, "GitHub calls"): the last lists
// and every verdict are saved under data/ and taken back, and the next pass
// comes when the saved one is due, not because the process started.

import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { homedir, hostname } from 'node:os';
import { normalize } from 'node:path/posix';
import { coalesce, gh, daysSince, notReached, retryUnreachable, runCmd, runIn, shOn } from '../lib/helpers.ts';
import { forgetReach, onReach, reachOf } from '../lib/ssh-reach.ts';
import { machineName, setMachineName, thisMachineName } from './machine-name.ts';
import { clonePaths, unread, ignoreCheckouts, rereadClones, rereadHostClones, buildCloneIndex, scanForClones, walkHost, checkDivergence, cloneRepo, DEFAULT_BRANCHES, isLocalOnly, type HostWalk } from './repo-scan.ts';
import { watchHome } from './home-watch.ts';
import { TodoProgress } from './todo-progress.ts';
import { watchHost, type HostWatch } from './host-watch.ts';
import { watchLocalLoad } from './host-load.ts';
import { assertHostName, SshHosts } from './ssh-hosts.ts';
import { judgeItem, promptIdFor } from './ai-status.ts';
import { askJson, claudeVersion } from './claude.ts';
import { Plugins, pluginPromptId, type HeldTab } from './plugins.ts';
import { checkForUpdates, installUpdates } from './self-update.ts';
import { deepData, deepJudge, deepKey, defaultChecklist, stallCheck, type DeepVerdict, type Progress, type StallVerdict } from './deep-judge.ts';
import { promptDoc } from './prompt-docs.ts';
import { isPluginPrompt, prompts } from './prompts.ts';
import { sentPrompt, writeRule, type BadOutput } from './bad-output.ts';
import { Outbox } from './outbox.ts';
import { keepUnsentFiles, unsentFiles } from './unsent-files.ts';
import { LateList, type LateWords } from './late-words.ts';
import { sentFor, sentSubject } from './sent-prompts.ts';
import { fetchStacks, prStacks, type RemoteStacks } from './stacks.ts';
import { models } from './models.ts';
import { backgroundWork, createSession, installCommand, killAll, newLines, renameAutoNamed, reopenAs, screenOf, screens, sessions as terminalsOf, withSessions, type Present } from './tmux.ts';
import { NEW_LINES_SHOWN, sessionStates, takeTodoChanges, writeTodoList, type AskedChange, type SessionState } from './checkout-status.ts';
import { PortForwards, type DisplayPort } from './port-forwards.ts';
import type { MainPort } from './peer.ts';
import { SAMPLE_MS, TerminalActivity } from './terminal-activity.ts';
import { cameBack, forget as forgetCooperation, held as heldCooperation, leftTheRoom, logLines, named as namedAgents, userEntered, type Agent } from './cooperation.ts';
import { clearArtifacts, clearWork } from './checkout-dir.ts';
import { cleanAiCache, touchCacheEntry } from './ai-cache.ts';
import { dataOf, Notifications } from './notifications.ts';
import { SkillInstaller } from './skill-install.ts';
import { AgentSetup } from './agent-setup.ts';
import { Focus } from './focus.ts';
import { answer as answerArtifact, claudeSession, moveTerminal, releaseHeld, showQueued, count as countArtifacts, file as artifactFile, replies as artifactReplies, reply as replyArtifact, keepFile, followWriting, hide as hideArtifactFile, clearAll as clearArtifactFiles, overview as artifactOverview } from './artifacts.ts';
import { SkillSync } from './skill-sync.ts';
import type { SystemEvent } from '../../shared/plugin.ts';
import { bringVsCodeForward, desktopEnv, hasVsCode, vscodeArgs, vscodeEnv } from '../lib/vscode.ts';
import { declineTabTitle, setTabTitle, settingsMistake, tabTitleOffer } from './vscode-settings.ts';
import { loadRepoColors, updateRepoColors, type RepoColorMap } from '../lib/repo-colors.ts';
import { loadRepoNicknames, updateRepoNicknames, type RepoNicknames } from './repo-nicknames.ts';
import { Voice } from './voice.ts';
import { readJson, writeJson } from '../lib/json-file.ts';
import { type ActionRow, type Attention,
  CHAT_PICTURE, checkoutId, CLEAN_MAIN, cloneAddr, DASH_EVENT_KINDS, isCheckPrompt, MANUAL_REVIEW, parseCheckoutId, parseCloneAddr, rowKey, shownPath, type AiJob, type AiVerdict, type ArtifactRow, type Writing, type ChatFile, type LateChat, type UnsentAnswer, type QuestionThread, type CommentStamp, type BranchChoice, type CheckoutBranches, type CheckoutLoss, type Clone, type CloneIndex, type DashEvent, type DashEventKind, type DashItem, type DashboardModel, type GithubItem, type NextStep, type Notice, type ReadMark,
  type ModelPick, type PeriodValue, type PortForward, type PromptDoc, type PromptId, type AnyPromptId, type RowClone, type Scan, type ScannedClone, type Section, type HostLoad, type HostSkills, type MachineLoad, type SkillDecision, type SshHost, type SshState, type StackPlace, type StatusClass, type PickState, type ReportChat, type NextAsk, type OtherAsk, type Artifact, type BranchLeave, type StretchOfWork, type TerminalActivities, type TerminalArtifacts, type TerminalList, type Todo, type TodoChange, type TodoGroup, type UpdateInfo,
  type AgentSetupView,
  type SetupChoice,
  type SetupPart,
} from '../../shared/types.ts';
import {
  fetchMyPRs, fetchReviewPRs, fetchReviewedPRs, fetchAssignedIssues, fetchMentionedIssues, fetchCreatedIssues, HISTORY, PAGE,
} from './github-api.ts';

const REFRESH_MS = 15 * 60 * 1000;
/** Lists younger than this are not searched again when a page is opened: a pass is 8 of the 30 searches GitHub gives a minute. */
const RELOAD_SEARCH_MS = 30 * 1000;
/** How long a host whose walk failed waits before it is walked again (walkAgainLater). */
const UNREACHABLE_WALK_MS = 30 * 1000;
/**
 * The last search pass. GitHub allows 30 searches a minute and a
 * pass is 8, so a few restarts in a row used to 403 the page; now a restart
 * takes the saved pass back, whatever its age, and searches nothing.
 */
const SAVED_LISTS = join(import.meta.dirname, '../../data/github-lists.json');
/** The stall verdicts of checkouts whose agents all ended their turns, by clone address: kept, or a restart judged every idle agent again (137 of 214 checks on 2026-12-15). */
const SAVED_TURN_STALLS = join(import.meta.dirname, '../../data/turn-stalls.json');
/** A kept stall verdict older than this is of a turn long gone. */
const TURN_STALL_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** How long after a stall check failed it is made again. */
const STALL_RETRY_MS = 5 * 60 * 1000;
interface FoundLists { at: number; lists: Lists }
/**
 * Every row's verdict, by rowKey. A verdict is three to five GitHub calls (the
 * PR, its diff, its review threads; for a checkout also the PR on its branch
 * and that branch's tip), and after a restart every row used to be fetched
 * again. Taken back as a row is first seen: a listed row drops it as usual if
 * it moved on (dropStaleVerdict); a checkout takes it only while it is on the
 * branch it was judged on, with the PR found for that branch.
 */
const SAVED_VERDICTS = join(import.meta.dirname, '../../data/verdicts.json');
/**
 * What a checkout row learned about itself when it was judged: the PR on its
 * branch (discoverPr in ai-status.ts). Kept for one with no PR as well: its
 * `updated_at` is when it was first seen, and the verdict is checked against it.
 */
const DISCOVERED = ['title', 'html_url', 'number', 'state', 'updated_at', 'days', '_checkoutPRDiscovered'] as const;
interface SavedVerdict { format: number; ai: AiVerdict; branch?: string | null; pr?: Partial<DashItem> }
/**
 * The shape of AiVerdict the saved ones have. Raised when it changes: a verdict
 * saved in another shape is not taken back, so its row is fetched again, once.
 */
const VERDICT_FORMAT = 2;
/** A saved verdict nobody listed for this long is let go. */
const VERDICT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** Where this machine's home directory cannot be watched (home-watch.ts), what is attached is read again this often. */
const ARTIFACTS_MS = 60 * 1000;
/** A finished step stays on the TODO panel, crossed out, for this long — and at most this many per TODO. */
const DONE_SHOWN_MS = 12 * 60 * 60 * 1000;
/** How long `code` is given to hand a folder to VS Code and exit, before the button stops waiting for it. */
const VS_CODE_WAIT_MS = 15 * 1000;
/** Creating a worktree writes every file of a big repository, and deleting one takes its node_modules: minutes. Stopped halfway, it is no checkout to delete again. */
const WORKTREE_MS = 10 * 60 * 1000;
/** Terminals at work that I have not looked at for this long: the TODO asks whether that work is stuck. Until then it is going on, and nothing of mine to do. */
const UNSEEN_MS = 60 * 60 * 1000;
const DONE_SHOWN = 3;
/**
 * How long a verdict stands while nothing on its row moved — CI can move
 * without updated_at moving. A row worked on lately is asked about every
 * RECENT_TTL_MS, an older one once a day. A row that moved is asked about at
 * the next pass (dropStaleVerdict), and a PR of mine with checks still running
 * does not wait at all — see sweep().
 */
const RECENT_MS = 3 * 24 * 60 * 60 * 1000;
// Under a pass: a verdict is given a while after its pass began, and at the next one was not yet old enough, so every second pass skipped it.
const RECENT_TTL_MS = REFRESH_MS * 0.8;
const OLD_TTL_MS = 24 * 60 * 60 * 1000;
const verdictTtl = (row: DashItem): number => (Date.now() - Date.parse(row.updated_at) < RECENT_MS ? RECENT_TTL_MS : OLD_TTL_MS);
/** The host proxy caps claude at 16 across both A/B sides regardless, so this cannot run away. */
const SWEEP_WORKERS = 8;
const DEEP_FAILURE_RETRY_MS = 5 * 60 * 1000;
/**
 * The in-depth judge runs `claude` inside the checkout. Under twin-servers
 * claude is not in the container at all — it is proxied to the HOST, where the
 * container's checkout does not exist — so there it cannot run, and the host
 * proxy refuses a claude with tools besides.
 */
// Off in the A/B containers, unless the experiment side was started with TWIN_DEEP_JUDGE=true (twin-servers/docker-compose.yml).
const DEEP_JUDGE = process.env.TWIN_SERVERS !== 'true' || process.env.TWIN_DEEP_JUDGE === 'true';
/**
 * The artifacts skill is installed on real machines only. An A/B container's
 * "ssh host" is a stand-in with no node, and its own home is a test fixture.
 */
const INSTALL_SKILL = process.env.TWIN_SERVERS !== 'true';
/** Nor is a process left running on a host for one: an A/B container's host is a folder in the same container. */
const WATCH_HOSTS = process.env.TWIN_SERVERS !== 'true';
/** A twin speaks nowhere: its container has no one to hear it. */
const SPEAKS = process.env.TWIN_SERVERS !== 'true';
/** Opus runs at once. Each reads a repository for minutes; the rest wait their turn. */
const DEEP_LANES = 2;

/**
 * What one in-depth judgement is about, and what it is kept under: a PR's url —
 * its own row and its checkout's row are the same question — or, for a checkout
 * whose branch has no PR, that checkout.
 */
function deepSubject(row: DashItem): string {
  if (row.html_url) return row.html_url;
  return row.section === 'checkout' && row._checkoutPath ? `checkout:${row._checkoutPath}` : '';
}

/** The in-depth judgement of one subject (deepSubject): the question last asked, and the last answer there was. */
interface Deep {
  /** deepKey() of the question in flight or answered. A row whose key differs is asking something else. */
  key: string;
  clone: string;
  repo: string;
  number: number;
  title: string;
  /** The PR's page, or '' for a branch that has none. */
  url: string;
  /** When the PR last changed on GitHub: the TODO panel starts from the freshest. '' without a PR. */
  updatedAt: string;
  state: Todo['state'];
  /** The newest answer. Kept while a newer question runs, so the TODO panel is not emptied by every push. */
  verdict: DeepVerdict | null;
  /** When that answer arrived: a page that is open asks for the statuses newer than the ones it shows. */
  landedAt: number;
  /** The checklist item the answer's detail is about: once that one is ticked, the detail is stale and not shown. */
  detailFor: string;
}

interface Lists {
  myPRs: GithubItem[];
  /** The ones that ask for my review. */
  reviewPRs: GithubItem[];
  /** The ones I reviewed that are still blocked. */
  reviewedPRs: GithubItem[];
  mentionedPRs: GithubItem[];
  assignedIssues: GithubItem[];
  mentionedIssues: GithubItem[];
  createdIssues: GithubItem[];
  commentedPRs: GithubItem[];
  commentedIssues: GithubItem[];
  /** All I opened, each with whether another person wrote there (`answered`). */
  myAnsweredPRs: GithubItem[];
  myAnsweredIssues: GithubItem[];
  username: string;
  /** Which of HISTORY's lists were read to their end once. */
  whole: string[];
  /** `org/slug` of every team I am in. */
  teams: string[];
  /** The stacks of myPRs and reviewPRs on GitHub. Absent in lists saved before stacks were read. */
  stacks?: RemoteStacks;
}

/**
 * What a page shows of the lists: the correspondence of its period, and of the PRs I already reviewed those that moved in it
 * (a review left months ago on a PR nobody touched is not waiting on anyone). The rest is what is open, whatever its age.
 * A filter and nothing else (the user, 2026-12-26: "the range should be view-only. Service should fetch all data").
 */
function inPeriod(lists: Lists, period: PeriodValue): Lists {
  const days = { '7d': 7, '30d': 30, '90d': 90, all: Infinity }[period];
  const since = days === Infinity ? '' : new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const recent = (items: GithubItem[]) => items.filter((item) => item.updated_at.slice(0, 10) > since);
  return {
    ...lists,
    reviewPRs: [...new Map([...lists.reviewPRs, ...recent(lists.reviewedPRs)].map((pr) => [pr.html_url, pr])).values()],
    mentionedPRs: recent(lists.mentionedPRs),
    mentionedIssues: recent(lists.mentionedIssues),
    commentedPRs: recent(lists.commentedPRs),
    commentedIssues: recent(lists.commentedIssues),
    // Absent in lists saved before they were read.
    myAnsweredPRs: recent(lists.myAnsweredPRs ?? []),
    myAnsweredIssues: recent(lists.myAnsweredIssues ?? []),
  };
}

/** Pages of older rows a pass reads beyond the newest ones, over all of HISTORY: two passes in a minute stay under GitHub's 30 searches. */
const OLDER_PAGES = 6;

const joined = (rows: GithubItem[], more: GithubItem[]): GithubItem[] => [...new Map([...more, ...rows].map((row) => [row.html_url, row])).values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at));

/**
 * All I was ever in. A pass reads the newest page of each list, and what `held` has beyond it is kept: a row that moves comes
 * back to the top. Until a list was once read to its end (`whole`), every pass goes some pages further back.
 */
async function fetchHistory(held: Lists | null): Promise<Pick<Lists, keyof typeof HISTORY | 'whole'>> {
  const names = Object.keys(HISTORY) as (keyof typeof HISTORY)[];
  const newest = await Promise.all(names.map((name) => HISTORY[name]()));
  const out = { mentionedPRs: [], commentedPRs: [], commentedIssues: [], myAnsweredPRs: [], myAnsweredIssues: [], whole: [] } as Pick<Lists, keyof typeof HISTORY | 'whole'>;
  // The first page of all waits for this pass: only the newest rows, the older ones come with the next.
  let left = held ? OLDER_PAGES : 0;
  for (const [n, name] of names.entries()) {
    let rows = newest[n]!;
    let end = rows.length < PAGE;
    const oldest = (): string => rows.at(-1)!.updated_at;
    const older = async (): Promise<void> => {
      const found = await HISTORY[name](oldest());
      left--;
      end = found.length < PAGE;
      rows = joined(rows, found);
    };
    const had = held?.[name] ?? [];
    // Away for long: back to the newest row it had. Not reached in this pass, the older ones are read anew, or a gap would stay.
    while (!end && left && had.length && oldest() > had[0]!.updated_at) await older();
    if (!end && had.length && oldest() <= had[0]!.updated_at) {
      const from = oldest();
      rows = joined(rows, had.filter((row) => row.updated_at < from));
      end = held!.whole.includes(name);
    }
    while (!end && left) await older();
    out[name] = rows;
    if (end) out.whole.push(name);
  }
  return out;
}

async function fetchLists(held: Lists | null): Promise<Lists> {
  const [
    myPRs, reviewPRs, reviewedPRs, history, username,
    assignedIssues, mentionedIssues, createdIssues, teams,
  ] = await Promise.all([
    fetchMyPRs(),
    fetchReviewPRs(),
    fetchReviewedPRs(),
    fetchHistory(held),
    gh(['api', 'user', '--jq', '.login'], { reason: 'get GitHub username' }).then((l) => l.trim()),
    fetchAssignedIssues(),
    fetchMentionedIssues(),
    fetchCreatedIssues(),
    // Every team I am in: a review asked of one of them is asked of me (ai-status.ts, myTeams).
    gh(['api', 'user/teams', '--paginate', '--jq', '.[] | "\\(.organization.login)/\\(.slug)"'], { reason: 'get my GitHub teams' }).then((out) => out.split('\n').filter(Boolean)),
  ]);
  // After the PR lists: only their repos are asked, one call each.
  const stacks = await fetchStacks([...myPRs, ...reviewPRs, ...reviewedPRs]);
  return {
    ...history, teams, myPRs, reviewPRs, reviewedPRs, username,
    assignedIssues, mentionedIssues, createdIssues, stacks,
  };
}

/**
 * Drop the overlaps inside each tab: a review of my own PR, an issue both assigned to me and created by me. Correspondence lists
 * every thread I am in, whatever another tab holds (the user, 2026-12-26: "correspondence tab should list all correspondence": a
 * talk in a PR where I had requested changes was nowhere in it), what others wrote on my own included, and names one I was mentioned in and commented on once.
 */
function dedupe(lists: Lists) {
  const urls = (items: GithubItem[]) => new Set(items.map((item) => item.html_url));
  const assigned = urls(lists.assignedIssues), mentionedPRs = urls(lists.mentionedPRs), mentionedIssues = urls(lists.mentionedIssues);
  return {
    ...lists,
    createdIssues: lists.createdIssues.filter((i) => !assigned.has(i.html_url)),
    commentedPRs: joined(lists.myAnsweredPRs.filter((pr) => pr.answered), lists.commentedPRs).filter((pr) => !mentionedPRs.has(pr.html_url)),
    commentedIssues: joined(lists.myAnsweredIssues.filter((i) => i.answered), lists.commentedIssues).filter((i) => !mentionedIssues.has(i.html_url)),
  };
}

function toSections(deduped: ReturnType<typeof dedupe>) {
  const tag = (items: GithubItem[], section: Section, extra: Partial<DashItem> = {}): DashItem[] =>
    items.map((item) => ({ ...item, section, days: daysSince(item.updated_at), ...extra }));
  const issue = { isIssue: true };
  return {
    prs: [...tag(deduped.myPRs, 'mine'), ...tag(deduped.reviewPRs, 'review')],
    issues: [...tag(deduped.assignedIssues, 'assigned-issue', issue), ...tag(deduped.createdIssues, 'created-issue', issue)],
    correspondence: [
      ...tag(deduped.mentionedPRs, 'mentioned'),
      ...tag(deduped.commentedPRs, 'commented-pr'),
      ...tag(deduped.mentionedIssues, 'mentioned-issue', issue),
      ...tag(deduped.commentedIssues, 'commented-issue', issue),
    ],
  };
}

const idle = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The verdict answers the row as it was judged; a row that moved on is a different question. */
function dropStaleVerdict(row: DashItem): void {
  if (row.ai && (row.ai.updatedAt !== row.updated_at || row.ai.days !== row.days)) delete row.ai;
}

/** What a sync ended in: the picker stays up on a divergence; otherwise the clone as the walk now sees it. */
export interface SyncResult {
  diverged: boolean;
  /** The checkout was NOT done: this is what it would end in the clone, and the user has to agree first. */
  confirm?: StretchOfWork;
}

/** What the last walk of one ssh host found — or why it failed, in which case it holds no clones. */
interface Remote extends HostWalk {
  error: string | null;
}

/** A host with nothing found on it: before its first walk, or after one that failed with `error`. */
const emptyRemote = (host: string, error: string | null = null): Remote => ({ host, name: '', home: '', index: new Map(), error });

/** The in-depth judge's words replace the haiku judge's on a verdict, and the checklist items left are its steps; everything else on it stays. */
function applyDeep(ai: AiVerdict, deep: DeepVerdict, steps: NextStep[]): void {
  ai.statusText = deep.statusText;
  ai.statusClass = deep.statusClass;
  ai.statusAt = deep.at;
  ai.nextSteps = steps;
}

/** A checkout on main or master with no work of mine in it: nothing uncommitted, no commit origin lacks. Behind origin counts too. */
const cleanMain = (row: DashItem, clone: Clone): boolean =>
  !row.html_url && !clone.dirty && !clone.unpushed && ['main', 'master'].includes(clone.currentBranch ?? '');

/** When a checkout was last worked on, or undefined for none and for one with no commit. */
const editAt = (clone?: Clone): number | undefined => clone?.lastEditAt ?? undefined;

/** A clone a row can be used from directly: on the PR's branch and not behind it. Anything else needs the picker. */
const usable = (c: ScannedClone): boolean => c.onPRBranch && c.divergeStatus !== 'behind' && c.divergeStatus !== 'diverged';

/** The TODO list is the next few things to do, not every open thread: the groups fill it in their order, up to this many. */
const TODO_MAX = 10;
/** How long a checkout's news must be quiet before its judge is asked again — see hasNews. */
const NEWS_QUIET_MS = 30_000;
/** The longest news waits for its judge while more keeps coming. */
const NEWS_MAX_WAIT_MS = 5 * 60_000;
/** The step on a checkout whose judge failed or named nothing left. */
const MANUAL_NEXT = 'Decide the next step yourself';

/** A checkout's folder name, as the pages name where something is. */
function folderOf(addr: string): string {
  return parseCloneAddr(addr).path.split('/').filter(Boolean).pop() ?? '';
}

/** Words compared as the user meant them: case and spacing aside. */
const flat = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** How long the user waits after a pick without words for its agent to say what is next (the user, 2026-12-23). */
const HOLD_MS = 10_000;
/** One terminal's decisions in one checkout: a chain. */
const chainKey = (addr: string, { terminalId }: Artifact): string => `${addr}\n${terminalId}`;

/** A fetch from origin that fails is run this many times in all, this long apart. */
const FETCH_TRIES = 3;
const FETCH_RETRY_MS = 1000;

export class GithubService {
  /** What the last search pass found, for every period: a page's own is a filter over it (inPeriod). */
  lists: Lists | null = null;
  /** When a page last showed each period: only the rows some page shows are judged — see shownPeriods. */
  asked = new Map<PeriodValue, number>();
  loading = new Map<string, Promise<void>>();
  /** The search under way: a refresh and an opened page share one. */
  private searching = new Map<string, Promise<FoundLists>>();
  /** When a row last joined or left the lists a page shows: an open page draws them again. */
  private listsMoved = 0;
  clones: CloneIndex = new Map();
  /**
   * Every ssh host any data directory is connected to, by name, as its last
   * walk left it. The service walks them all; which of them a PAGE shows is
   * the page's data directory's business, so every read below names its hosts.
   */
  private remotes = new Map<string, Remote>();
  /** What the last pass found attached to the checkouts — see scanArtifacts. Their terminal's group is read when asked (grouped). */
  private artifacts: Omit<ArtifactRow, 'group' | 'terminated' | 'pending'>[] = [];
  /** The questions typed in the terminals that wait for an answer: drawn with the artifacts, and no artifact to anything else. */
  private unanswered: Omit<ArtifactRow, 'group' | 'terminated' | 'pending'>[] = [];
  /** The decisions queued behind another of their terminal, in their order, by chainKey: no page lists them (hooks/chain.ts of the skill). */
  private queues = new Map<string, { addr: string; artifacts: Artifact[] }>();
  /** By address and id: a decision picked without words while its agent was free, until its agent says what is next or HOLD_MS pass. */
  private holds = new Map<string, NodeJS.Timeout>();
  /** By clone address: when what is attached to it last read differently — see artifactsChangedSince. */
  private artifactsAt = new Map<string, number>();
  /**
   * The machines the last read of the artifacts covered (null: this one). What a read finds on a machine the read
   * before did not cover is not news: after a restart the first read ran before this machine's walk, and the next
   * one told the plugins and the judge that all its 700 reports were just attached, which froze the server for a minute.
   */
  private artifactsReadOn = new Set<string | null>();
  /** Settles once the artifacts were read on every machine: a report page open across a restart waits for it, rather than being told its decision is unknown. */
  private artifactsReadDone: () => void = () => {};
  private readonly firstArtifactsRead = new Promise<void>((resolve) => { this.artifactsReadDone = resolve; });
  /** This machine's home was walked: before that, a read of the artifacts finds none of its checkouts. */
  private clonesWalked = false;
  /** Something was attached while a read was under way: read once more after it. */
  private artifactsAgain = false;
  /** The checkouts seen with a terminal open. One leaving this set is a stretch of work ending — see noteTerminals. */
  private withTerminals = new Set<string>();
  /** Who was in each checkout's terminals at the last look — see notePresent. */
  private readonly present = new Map<string, Present[]>();
  /** By machine (null: this one): when its terminals were last looked at, in ms. A terminal is known to have ended only by a look after its artifact. */
  private readonly presentLooked = new Map<string | null, number>();
  /** Which checkouts' terminals are being worked in — see terminal-activity.ts and onActivity. */
  private activity = new TerminalActivity((addr) => this.onActivity(addr));
  /** Each machine's load as it last said it (host-load.ts), by ssh alias, null for this one. A host whose watch ended has none. */
  private loads = new Map<string | null, MachineLoad | null>();
  /** Each machine's terminals, as the last look at them found them (watchTerminals). */
  private terminalCounts = new Map<string | null, HostLoad['terminals']>();
  /** The plugins (plugins.ts), and when the user last typed in each checkout's terminals, in ms — a later keystroke is an `active` event. */
  private readonly plugins = new Plugins();
  private typedAt = new Map<string, number>();
  /** By clone address: the red status (by when it turned red) a keystroke already had judged again — see answers(). */
  private answered = new Map<string, number>();
  /** By clone address: when the user answered its red status — a status of its own, green, until a newer one comes. */
  private answeredAt = new Map<string, number>();
  /**
   * When I last looked at each checkout's terminals, by clone address: typed in
   * them, opened their dialog, or had one of them on a page that was not hidden.
   * `heldSids`: the terminals on a page now, by tmux client id, with their
   * checkout; `shownSids`: those of them on a page that is not hidden.
   * Nothing known (since this process started): its start.
   */
  private lookedAt = new Map<string, number>();
  /** When the user last touched each checkout: typed in its terminal, opened its terminals or an artifact, picked. What Next and the Decisions order go by. */
  private touchedAt = new Map<string, number>();
  /** Open decision pages, each told its decision's state whenever it changes (watchPickState). */
  private stateWatchers = new Set<{ checkout: string; id: string; key: string; sent: string; send: (state: PickState) => void }>();
  /** Decision pages that answered and wait for their checkout's next question (waitNextAsk). */
  /** How many answers `pick` took: a read of the artifacts that one overtook is thrown away. */
  private answersGiven = 0;
  private askWaiters = new Set<{ addr: string; fits: (each: Artifact) => boolean; send: (next: NextAsk) => void }>();
  private heldSids = new Map<string, string>();
  private shownSids = new Set<string>();
  private readonly startedAt = Date.now();
  /** The user's picks and replies until their agents have them (tellAgent). */
  readonly outbox = new Outbox();
  /** Words typed in a decision's chat while its machine was away. */
  private readonly late = new LateList();
  /** By clone address, then terminal key: where each agent's Claude Code session stands, as its hooks wrote it (turn-state.ts). */
  private sessions = new Map<string, Map<string, SessionState>>();
  /** By clone address: the stall check of a checkout whose agents all ended their turns, asked once per newest turn end (`for`). */
  private turnStalls = new Map<string, StallVerdict & { for: number }>(Object.entries(readJson<Record<string, StallVerdict & { for: number }>>(SAVED_TURN_STALLS, {})));
  /** By clone address: when this process first saw the checkout's newest status. A page that is open asks for the rows restated since its last look. */
  private restatedAt = new Map<string, number>();
  /** By clone address: the news waiting for its judge — see hasNews. */
  private newsDue = new Map<string, { timer: NodeJS.Timeout; since: number }>();
  /** When the newest pass landed. The footer reports this, not the render time. */
  fetchedAt: number | null = null;
  username = '';
  private teams: string[] = [];
  updateInfo: UpdateInfo | null = null;

  /** The update button: the dashboard and its plugins take the commits of their own branches, and the server restarts. */
  installUpdate(): Promise<void> {
    return installUpdates();
  }
  repoColors: RepoColorMap = loadRepoColors();
  repoNicknames: RepoNicknames = loadRepoNicknames();
  /** The ports each machine asks to show the user, held open here (port-forwards.ts). */
  private readonly forwards = new PortForwards();
  /** Says a checkout that turns red out loud, when unmuted. */
  readonly voice = new Voice();
  /** The projects I am told about (focus.ts). */
  private readonly focus = new Focus();
  /** Whether nothing needed me when last looked (attentionMoved): no checkout required action and no PR was offered. Null before the first look, so a start says nothing. */
  private quiet: boolean | null = null;
  /** The PR the heading last offered to check out (attention), for attentionMoved: what it offers depends on the page's TODO list. */
  private offered: Todo | null = null;
  private attentionDue = false;
  /** The nickname call in flight: one at a time, so two passes never ask for the same set twice. */
  private nicknaming: Promise<void> = Promise.resolve();
  /** The verdicts saved by an earlier run of the server, and by this one — see SAVED_VERDICTS. */
  private savedVerdicts: Record<string, SavedVerdict> = Object.fromEntries(Object.entries(readJson<Record<string, SavedVerdict>>(SAVED_VERDICTS, {}))
    .filter(([, saved]) => saved.format === VERDICT_FORMAT));
  private verdictsDue: NodeJS.Timeout | null = null;
  /** When each row's verdict last landed, by rowKey — see judgedSince. */
  private judgedAt = new Map<string, number>();
  /** THE rows, by rowKey. Every read hands out these same objects — see DashItem. */
  rows = new Map<string, DashItem>();
  judging = new Map<string, Promise<AiVerdict>>();
  /** What was finished on the TODO panel, and when I last asked — see todo-progress.ts. */
  private progress = new TodoProgress(join(import.meta.dirname, '../../data/todo-progress.json'));
  /** In-depth judgements, by PR url — see deepen(). */
  private deeps = new Map<string, Deep>();
  private deepLanes: Promise<void>[] = Array.from({ length: DEEP_LANES }, () => Promise.resolve());
  private deepTurn = 0;
  /** What the user agreed to have installed (agent-setup.ts), and the installer that keeps each machine at it. A host that is not connected keeps nothing. */
  private agentSetup = new AgentSetup(join(import.meta.dirname, '../../data/'), new SshHosts(join(import.meta.dirname, '../../data/')).connected());
  private skills = new SkillInstaller((host) => this.agentSetup.wantedOn(host, this.remotes.has(host ?? '')), (host, on) => this.agentSetup.placed(host, on));
  /** Whether this machine's home directory is watched (home-watch.ts): then its skills and checkouts are not looked for again on a timer or a click. */
  private watchingHome = false;
  /** The watch kept on each connected ssh host (host-watch.ts). While one is connected, that host is not walked on a click either. */
  private hostWatches = new Map<string, HostWatch>();
  /** This machine's skills have been listed once: after that, the watch keeps them current. */
  private scannedSkills = false;
  /** Which skills differ between the machines — see skill-sync.ts. */
  private skillSync = new SkillSync(join(import.meta.dirname, '../../data/'));
  /** What happened on the rows lately — see notifications.ts. Saved next to the other data files. */
  private notifications = new Notifications(join(import.meta.dirname, '../../data/notifications.json'));
  /** Live row requests in flight. The sweep stands down while a page is waiting on rows. */
  live = 0;
  /** VS Code is installed here: the rows get an open-in-VS Code button. */
  vscode = false;
  /** The dashboard on a watched host answered differently (host-watch.ts `peer`): the controller hands it to peer.ts. */
  onPeer: (host: string, json: string | null) => void = () => undefined;
  /** This machine's name, as every dashboard names it (machine-name.ts). Known once init() is done. */
  machine = '';
  private ghVersion = 'unknown';
  private claudeVersion = 'unknown';
  private scanQueue: Promise<unknown> = Promise.resolve();

  /** What a failure quotes, so a stack trace says which tools produced it. */
  get versions(): string {
    return `[gh ${this.ghVersion}, claude ${this.claudeVersion}]`;
  }

  /** What the host has. Awaited before the port opens; the versions arrive when they arrive. */
  async init(): Promise<void> {
    this.machine = await thisMachineName();
    setMachineName(this.machine);
    this.listenToReach();
    // This machine's load, for the dialogs that show a host; not in an A/B run, where it would differ between the two sides.
    if (WATCH_HOSTS) watchLocalLoad((load) => this.loads.set(null, load));
    this.vscode = await hasVsCode();
    console.log(`VS Code ${this.vscode ? 'found' : 'not found'}`);
  }

  /**
   * Begin. The returned promise settles with the first pass — but the caller
   * must NOT gate the port on it, or a broken `gh` becomes a dead port instead
   * of a rendered error. See the bottom of server.ts.
   */
  async start(period: PeriodValue, hosts: string[], ignored: readonly string[]): Promise<void> {
    // Before the first walk, here and on the hosts: an ignored checkout is never read, not even once.
    ignoreCheckouts(ignored);
    // Only the main host runs gh and claude, so only it asks their versions. Not awaited: a broken gh must render as an error on the page, not refuse the port.
    void runCmd('gh', ['--version']).then((v) => { this.ghVersion = v.match(/\d+\.\d+\.\d+/)?.[0] || v.trim(); });
    void claudeVersion().then((version) => { this.claudeVersion = version; });
    const tick = () => this.refresh().then(() => this.sweep()).catch(reportFailure);
    void this.plugins.load({
      context: async (checkout) => ({ log: await logLines(checkout) }),
      askJson,
      run: (bin, args, options = {}) => runCmd(bin, args, options),
    // A chip is in the status cell: a checkout restated now is drawn again on every open page.
    }, (checkout) => { this.restatedAt.set(checkout, Date.now()); });
    setInterval(() => void this.watchTerminals(), SAMPLE_MS).unref();
    this.outbox.resume();
    this.asked.set(period, Date.now());
    // Named before the first pass, so that pass walks them with everything else.
    this.knowHosts(hosts);
    for (const host of hosts) this.watchRemote(host);
    this.installSkill(null, ...hosts);
    // From here on an edit to the skill in this checkout reaches every machine as it is saved.
    if (INSTALL_SKILL) this.skills.watchSource(() => this.skillsEdited());
    // And from here on this machine's skills and checkouts are followed as they
    // change, where the system can watch a home directory (see home-watch.ts) —
    // which leaves out the A/B containers: they are Linux.
    this.watchingHome = watchHome(
      () => void this.skillSync.scan(['']),
      (dirs) => void this.rereadLocal(dirs).then(() => this.scanArtifacts()).catch(reportFailure),
      () => this.rescanArtifacts(),
      (path) => [...this.clones.values()].flat().map((clone) => clone.path).filter((at) => at === path || at.startsWith(`${path}/`)),
    );
    // No home watch (Linux): look for itself. Not for the hosts: one that is connected is watched, and one that is away cannot be read.
    if (!this.watchingHome) setInterval(() => this.rescanArtifacts(), ARTIFACTS_MS).unref();
    await this.refresh(true);
    // The next pass is due REFRESH_MS after the one the lists came from — at
    // once, if the server was down longer than that. A restart itself asks
    // GitHub nothing.
    setTimeout(() => {
      void tick();
      setInterval(tick, REFRESH_MS).unref();
    }, Math.max(0, (this.fetchedAt ?? 0) + REFRESH_MS - Date.now())).unref();
    void this.sweep().catch(reportFailure);
  }

  /**
   * Coalesced: two pages wanting the lists share one pass.
   * `reuseSaved`: the first look after a restart takes the saved
   * lists, whatever their age — the timer's next pass is set by that age (see
   * start()). The timer's passes always search.
   */
  refresh(reuseSaved = false): Promise<void> {
    return coalesce(this.loading, 'lists', async () => {
      const saved = reuseSaved ? readJson<Partial<FoundLists>>(SAVED_LISTS, {}) : {};
      const [found, clones, , , updateInfo] = await Promise.all([
        saved.lists && saved.at ? { lists: saved.lists, at: saved.at } : this.search(),
        buildCloneIndex(),
        this.walkRemotes(),
        // A machine that is watched has its skills scanned as they change; the others here.
        this.skillSync.scan([...(this.watchingHome && this.scannedSkills ? [] : ['']), ...this.allHosts.filter((host) => !this.watchedHosts.includes(host))]).then(() => { this.scannedSkills = true; }),
        // The one failure the dashboard deliberately survives instead of
        // reporting: a `git fetch` that blinks must not cost the whole page.
        checkForUpdates().catch((err: Error) => { console.error('update check failed:', err.message); return null; }),
      ]);
      this.takeClones(clones);
      // BEFORE the lists are published, and nothing awaited after them: model()
      // takes lists that are there as loaded, so a page asking in the middle
      // of this wait found lists with no fetchedAt and answered 500.
      await this.scanArtifacts();
      await this.scanTerminals();
      this.updateInfo = updateInfo;
      this.takeLists(found);
      const repos = [...new Set([...this.rows.values()].map((row) => row.repo.split('/').pop()!))];
      this.repoColors = updateRepoColors(repos);
      // Not awaited: the lists are published without waiting for an AI. A tab shows the repo's name until it answers.
      this.nicknaming = this.nicknaming.then(() => updateRepoNicknames(repos)).then((nicknames) => { this.repoNicknames = nicknames; }, reportFailure);
    });
  }

  /** One search pass, its answer with the time it came. */
  private search(): Promise<FoundLists> {
    return coalesce(this.searching, 'lists', async () => {
      const found = { lists: await fetchLists(this.lists), at: Date.now() };
      writeJson(SAVED_LISTS, found);
      return found;
    });
  }

  /** `found` are the lists from here on, unless a later search is already in. */
  private takeLists({ at, lists }: FoundLists): void {
    const listed = (): string => this.listedRows().map((row) => [rowKey(row), row.title, row.state, row.draft, row.days].join('\t')).sort().join('\n');
    if (at < (this.fetchedAt ?? 0)) return;
    const before = listed();
    this.lists = lists;
    this.username = lists.username;
    this.teams = lists.teams;
    this.fetchedAt = at;
    if (listed() !== before) this.listsMoved = Date.now();
    this.prune();
    this.fillClones();
    // After a restart an open dialog's row is known from here on.
    this.wakePickers();
  }

  /**
   * The user opened or reloaded the dashboard: GitHub is searched now, and the
   * rows that are due are judged. The page does not wait for it: what joined or
   * left the lists reaches it over its stream (listsMovedSince). The machines
   * and their checkouts are not walked: they are watched.
   */
  async searchAgain(): Promise<void> {
    if (Date.now() - (this.fetchedAt ?? 0) < RELOAD_SEARCH_MS || this.searching.size) return;
    await this.search().then((found) => { this.takeLists(found); return this.sweep(); }).catch(reportFailure);
  }

  /** Whether a row joined or left the lists after `since`, or reads differently there. */
  listsMovedSince(since: number): boolean {
    return this.listsMoved > since;
  }

  /**
   * The user's refresh: the lists searched again, then every row judged again,
   * the most recently updated first. An open page gets each verdict as it
   * lands (judgedSince), so nothing is drawn whole. One at a time: a second
   * click while one runs joins it.
   */
  refreshNow(): Promise<void> {
    return coalesce(this.loading, 'refresh-now', async () => {
      await this.refresh();
      await this.sweep(true);
    });
  }

  /**
   * The rows of a page — `period`'s lists and the checkouts of `hosts` — whose
   * verdict landed after `since`: what an open page still shows the old cells for.
   */
  judgedSince(since: number, period: PeriodValue, hosts: string[]): DashItem[] {
    return this.focused([...this.listedRows([period]), ...this.checkoutRows(hosts)]).filter((row) => (this.judgedAt.get(rowKey(row)) ?? 0) > since);
  }

  /** The checkouts of `hosts` the dashboard's page lists: those of the projects I focus on. */
  focusedCheckoutRows(hosts: string[]): DashItem[] {
    return this.focused(this.checkoutRows(hosts));
  }

  /** `rows` without the ones of a project I unchecked in "focus on projects". */
  private focused(rows: DashItem[]): DashItem[] {
    return rows.filter((row) => this.focus.watches(row.repo));
  }

  /**
   * Each stacked PR's place in its stack, by its html_url: the tray says it
   * after the title, where no stack group is drawn around the row. The same
   * stacks the PRs tab groups by; empty until the lists are read.
   */
  stackPlaces(period: PeriodValue): Record<string, StackPlace> {
    const { lists } = this;
    if (!lists) return {};
    const prs = this.sections(period).prs.filter((row) => row.section === 'mine' || row.section === 'review');
    return Object.fromEntries(prStacks(prs, lists.stacks ?? {}, this.clones).flatMap((stack) =>
      stack.prs.map((url, n) => [url, { position: n + 1, size: stack.prs.length, number: stack.number }] as const)));
  }

  /** No CLI calls and no waiting, unless the lists were never read. */
  async model(period: PeriodValue): Promise<DashboardModel> {
    this.asked.set(period, Date.now());
    if (!this.lists) await this.refresh(true);
    const { lists } = this;
    if (!lists || this.fetchedAt === null) {
      throw new Error(`github-service: no lists; the refresh did not complete`);
    }
    const all = this.sections(period);
    // The page lists only the projects I focus on.
    const sections = { prs: this.focused(all.prs), issues: this.focused(all.issues), correspondence: this.focused(all.correspondence) };
    // GitHub's stacks came with the lists; this machine's are read now, from its checkouts' files.
    const stacks = prStacks(sections.prs.filter((row) => row.section === 'mine' || row.section === 'review'), lists.stacks ?? {}, this.clones);
    return { username: lists.username, fetchedAt: this.fetchedAt, ...sections, stacks };
  }

  private sections(period: PeriodValue) {
    const fresh = toSections(dedupe(inPeriod(this.lists!, period)));
    return {
      prs: fresh.prs.map((row) => this.canon(row)),
      issues: fresh.issues.map((row) => this.canon(row)),
      correspondence: fresh.correspondence.map((row) => this.canon(row)),
    };
  }

  /**
   * The periods some page showed in the last two passes, and the one shown last, which is what the next visit will most likely
   * want. Every row of them is judged; an older one is listed and waits, so "All time" costs no verdicts until someone picks it.
   */
  private shownPeriods(): PeriodValue[] {
    const newest = Math.max(...this.asked.values());
    return [...this.asked].filter(([, at]) => at === newest || Date.now() - at < 2 * REFRESH_MS).map(([period]) => period);
  }

  /** Every GitHub row of `periods` — the checkouts are not among them. None before the lists are read. */
  private listedRows(periods: PeriodValue[] = this.shownPeriods()): DashItem[] {
    if (!this.lists) return [];
    return periods.flatMap((period) => Object.values(this.sections(period)).flat());
  }

  /** The row's one object. GitHub's side of it moves with every pass; what was learned about it stays. */
  private canon(fresh: DashItem): DashItem {
    const key = rowKey(fresh);
    const row = this.rows.get(key);
    if (!row) {
      const saved = this.savedVerdicts[key];
      if (saved) { fresh.ai = saved.ai; dropStaleVerdict(fresh); }
      this.rows.set(key, fresh);
      return fresh;
    }
    Object.assign(row, fresh);
    dropStaleVerdict(row);
    // A pull request checked out somewhere: its Days follow the work in that checkout too. Known once the row is judged — the branch is the verdict's.
    if (row.ai?.branch) row._lastEditAt = editAt(this.cloneOn(row.repo, row.ai.branch));
    return row;
  }

  /** The notifications — see notifications.ts. */
  private notificationsOf(kinds: DashEventKind[]): DashEvent[] {
    return this.notifications.list(this.rows.values(), { login: this.username, teams: this.teams }).filter((event) => kinds.includes(event.kind));
  }

  /**
   * The notifications of `kinds`, newest first, one notice each, in three
   * lists: the ones still to look at, the ones marked as read, and the comments
   * the AI judged not worth telling me. A row is drawn on the first notice about
   * it only, in that order of the lists: the page may hold it once.
   */
  notices(kinds: DashEventKind[]): { fresh: Notice[]; old: Notice[]; unimportant: Notice[] } {
    const drawn = new Set<DashItem>();
    const notice = (event: DashEvent): Notice => {
      const row = this.rowOfEvent(event)!;
      const first = !drawn.has(row);
      drawn.add(row);
      return { event, row, drawn: first };
    };
    const events = this.notificationsOf(kinds);
    const important = events.filter((event) => event.judged?.important !== false);
    const fresh = important.filter((event) => !event.read).map(notice);
    const old = important.filter((event) => event.read).map(notice);
    return { fresh, old, unimportant: events.filter((event) => event.judged?.important === false).map(notice) };
  }

  /** One notification by its key: the one a gear or a `bad` sat next to. */
  event(key: string): DashEvent {
    const event = this.notificationsOf([...DASH_EVENT_KINDS]).find((entry) => entry.key === key);
    if (!event) throw new Error('That notification is no longer listed. Reload the page.');
    return event;
  }

  /** I have seen these: they move to the read ones. */
  markRead(mark: ReadMark): void {
    this.notifications.markRead(mark, this.notificationsOf([...DASH_EVENT_KINDS]));
  }

  /** What the desktop pops up: the unread notifications of `kinds` that happened after `since`, oldest first. A comment the AI judged unimportant pops up nothing. */
  popups(since: number, kinds: DashEventKind[]): DashEvent[] {
    return this.notificationsOf(kinds).filter((event) => event.at > since && !event.read && event.judged?.important !== false).reverse();
  }

  /** Forget rows no list mentions any more. */
  private prune(): void {
    const keep = new Set([...this.listedRows(), ...this.checkoutRows(this.allHosts)].map(rowKey));
    for (const key of this.rows.keys()) if (!keep.has(key)) this.rows.delete(key);
    const subjects = new Set([...this.rows.values()].map(deepSubject));
    for (const subject of this.deeps.keys()) if (!subjects.has(subject)) this.deeps.delete(subject);
    // My ticks and items of a checkout go when it is gone, not while its machine sleeps, git cannot read it, or before the first
    // walk: every list edited by hand went at a restart (2026-12-25).
    if (this.clonesWalked && !unread.size && this.allHosts.every((host) => this.walked.has(host) && !this.remotes.get(host)?.error)) this.progress.keep(subjects);
  }

  /**
   * Walk one ssh host, coalesced. A host that cannot be reached is NOT a
   * failed pass: it is recorded on the host — the Checkouts tab says so in red
   * — and its clones leave the page until a walk succeeds again. A laptop off
   * the VPN must still get its dashboard.
   *
   * `retry`: when ssh fails to reach it, ask again a few times first
   * (retryUnreachable) — right after a wake or a VPN reconnect the name or the
   * route is often missing for seconds. Only where nobody is kept waiting by
   * it, or where the user asked for exactly that (Reconnect): a page load or a
   * click waits for its walk, and one flaky host would hold it up for the
   * retries too. A walk that fails is walked again anyway (walkAgainLater).
   */
  private walkRemote(host: string, { retry = false } = {}): Promise<void> {
    const walk = retry ? () => retryUnreachable(host, 'the walk', () => walkHost(host)) : () => walkHost(host);
    return coalesce(this.loading, `ssh:${host}`, () => { this.walking.add(host); this.noteCheckouts(); return walk().then(
      (found) => {
        this.walked.add(host);
        if (!this.remotes.has(host)) return;
        // A checkout is named by its machine (checkoutId): two machines of one name would be one. Refused, and said.
        const twin = found.name === this.machine ? `${this.machine}, the dashboard's machine` : [...this.remotes.values()].find((other) => other.host !== host && other.name === found.name)?.host;
        this.remotes.set(host, twin
          ? emptyRemote(host, `${host} is named "${found.name}", the same as ${twin}. Rename one (System Settings › General › Sharing on a Mac, hostnamectl elsewhere).`)
          : { ...found, error: null });
      },
      (err: Error) => {
        console.error(`ssh host ${host}: walk failed —`, err.message);
        // The machine is still the one it was: its name stays, so it is still counted as connected while ssh reaches it (connectedNames).
        const was = this.remotes.get(host);
        if (was) this.remotes.set(host, { ...emptyRemote(host, err.message), name: was.name });
        this.walkAgainLater(host);
      },
    ).finally(() => this.walking.delete(host)).then(() => this.noteCheckouts()); });
  }

  /** Hosts being walked now, and hosts walked well at least once: what hostState() tells apart. */
  private walking = new Set<string>();
  private walked = new Set<string>();

  /**
   * Every ssh to a host reports whether it got there (ssh-reach.ts), whichever
   * part of the server ran it. A connected host whose walk had failed and that
   * answered something else since — a terminal, its watch — is walked now, not
   * at its next try; either way open pages are told (noteCheckouts).
   */
  private listenToReach(): void {
    onReach((host, now) => {
      if (!this.remotes.has(host)) return;
      if (now.ok && this.remotes.get(host)!.error) void this.walkRemote(host).then(() => this.scanArtifacts()).catch(reportFailure);
      if (now.ok && this.late.on(host).length) this.rescanArtifacts();
      if (!now.ok && this.late.tried(host)) this.tellStateWatchers();
      this.noteCheckouts();
    });
  }

  /** A connected host's state (SshHost.state): its walk, and the last word of any ssh to it. */
  private hostState(host: string): SshState {
    const failing = !!this.remotes.get(host)?.error || reachOf(host)?.ok === false;
    if (this.walking.has(host) && (failing || !this.walked.has(host))) return 'connecting';
    return failing ? 'unreachable' : 'ok';
  }

  /**
   * A host whose walk failed is walked again every UNREACHABLE_WALK_MS until
   * one succeeds, so nobody has to press Reconnect. Its watch, while away, is
   * left to bring it back: it walks the host the moment it connects. The net
   * under a watch that is up while the walk failed, which nothing else redoes
   * before the next pass.
   */
  private walkAgain = new Map<string, NodeJS.Timeout>();
  private walkAgainLater(host: string): void {
    clearTimeout(this.walkAgain.get(host));
    this.walkAgain.set(host, setTimeout(() => {
      this.walkAgain.delete(host);
      const watch = this.hostWatches.get(host);
      if (!this.remotes.get(host)?.error || (watch && !watch.connected)) return;
      void this.walkRemote(host, { retry: true }).then(() => this.scanArtifacts()).catch(reportFailure);
    }, UNREACHABLE_WALK_MS).unref());
  }

  /**
   * Read these checkouts of `host` again (paths on the host), and nothing else
   * there — what its watch said changed. A host that is not walked yet, or
   * whose quick read fails, is walked whole.
   */
  private rereadRemote(host: string, dirs: string[]): Promise<void> {
    const remote = this.remotes.get(host);
    if (!remote || remote.error) return this.walkRemote(host);
    return rereadHostClones(remote, dirs).then(() => this.noteCheckouts(), (err: Error) => {
      console.error(`ssh host ${host}: could not re-read ${dirs.length} checkout(s) —`, err.message);
      return this.walkRemote(host);
    });
  }

  /** Read these checkouts of this machine again — what the home watch saw change, or one repo's clones — and nothing else. */
  private async rereadLocal(dirs: string[]): Promise<void> {
    await rereadClones(this.clones, dirs);
    this.noteCheckouts();
  }

  /**
   * One checkout, here or on a host, read again: after something here changed
   * its branch, created it or deleted it. Then what is attached to the
   * checkouts, which a new branch has just cleared.
   */
  private async rereadCheckout(addr: string): Promise<void> {
    const { host, path } = parseCloneAddr(addr);
    await (host ? this.rereadRemote(host, [path]) : this.rereadLocal([path]));
    await this.scanArtifacts();
  }

  /**
   * What the Checkouts table is drawn from, as one string: which checkouts
   * exist where, their branch and what is changed in them. When it differs
   * from the last one, open pages are sent the table again (/api/live).
   */
  private checkoutsSeen = '';
  private checkoutsAt = 0;
  /** This machine's checkouts, from a walk of its home. */
  private takeClones(clones: CloneIndex): void {
    this.clones = clones;
    this.clonesWalked = true;
    this.noteCheckouts();
  }

  private noteCheckouts(): void {
    this.fillClones();
    this.wakePickers();
    const places = [this.clones, ...[...this.remotes.values()].map((remote) => remote.index)];
    const seen = JSON.stringify([
      [...this.remotes.values()].map((remote) => remote.error),
      [...this.remotes.keys()].map((host) => this.hostState(host)),
      places.flatMap((index) => [...index.values()].flat().map((clone) =>
        [clone.path, clone.currentBranch, clone.changedFiles.length, clone.localHead, clone.trackingHead, clone.lastEditAt])),
    ]);
    if (seen === this.checkoutsSeen) return;
    this.checkoutsSeen = seen;
    this.checkoutsAt = Date.now();
    this.followCleanMains();
    // A push moved a PR's head: its checks are the new commit's now, and the old failures go with the next verdict.
    for (const row of new Set([...this.checkoutRows(this.allHosts), ...this.listedRows()])) {
      // A row that failed waits for the sweep's retry, not for every change of a checkout.
      if (!row.aiFailed && this.pushDue(row)) this.judge(row).catch((err: Error) => console.error(`judging ${row.repo}#${row.number} after a push failed:`, err.message));
    }
  }

  /** A checkout whose work came or went since its status was written (or since a restart, for a saved one): only a clean main reads CLEAN_MAIN. */
  private followCleanMains(): void {
    for (const row of this.checkoutRows(this.allHosts)) {
      const clone = row.ai && this.cloneFor(row, row.ai);
      if (!row.ai || !clone) continue;
      const clean = cleanMain(row, clone);
      if (clean === (row.ai.statusText === CLEAN_MAIN)) continue;
      if (clean) this.deeps.delete(deepSubject(row));
      else { row.ai.statusText = ''; this.hasNews(clone.path); }
      this.restateAt(clone.path);
    }
  }

  /** What the row's checkouts have pushed of its PR's branch (`origin/<branch>`), sorted and joined — see AiVerdict.pushed. */
  private pushedOf(row: DashItem, ai: AiVerdict): string {
    if (row.isIssue || !ai.branch) return '';
    const indexes = [this.clones, ...this.walks(this.allHosts).map((walk) => walk.index)];
    const clones = indexes.flatMap((index) => index.get(row.repo.toLowerCase()) ?? [])
      .filter((clone) => (row.section === 'checkout' ? clone.path === row._checkoutPath : clone.currentBranch === ai.branch));
    return [...new Set(clones.map((clone) => clone.trackingHead).filter(Boolean))].sort().join(',');
  }

  /** A checkout pushed a commit of the row's PR that its verdict has not seen: judge it again, once per push. */
  private pushDue(row: DashItem): boolean {
    if (!row.ai?.headRefOid) return false;
    const pushed = this.pushedOf(row, row.ai);
    return pushed !== (row.ai.pushed ?? '') && pushed.split(',').some((head) => head && head !== row.ai!.headRefOid);
  }

  /** Whether the checkouts changed after `since` — see noteCheckouts. */
  checkoutsChangedSince(since: number): boolean {
    return this.checkoutsAt > since;
  }

  /** Start following `host`'s skills and checkouts as they change. Once per host. */
  private watchRemote(host: string): void {
    if (!WATCH_HOSTS || this.hostWatches.has(host)) return;
    this.hostWatches.set(host, watchHost(
      host,
      () => void this.skillSync.scan([host]),
      // The checkouts the host said changed, or — on a new connection — all of them.
      (dirs) => void (dirs.length ? this.rereadRemote(host, dirs) : this.walkRemote(host, { retry: true })).then(() => this.scanArtifacts()).catch(reportFailure),
      () => this.rescanArtifacts(),
      (json) => this.onPeer(host, json),
      (load) => this.loads.set(host, load),
    ));
  }

  /** The hosts whose watch is running right now: what is known about them is current. */
  private get watchedHosts(): string[] {
    return this.allHosts.filter((host) => this.hostWatches.get(host)?.connected);
  }

  /**
   * The picker's look at the hosts. A watched host's walk already lists every
   * checkout, so only the clones of `repo` there are read again; a host with
   * no watch at all — and one whose quick read fails — is walked whole.
   *
   * A host whose watch is NOT running is away: asleep, or off the network. It
   * is left alone here. Asking it costs the click seconds of waiting for a
   * machine that will not answer, and the watch keeps trying it by itself and
   * walks it the moment it is back.
   */
  private async refreshRemotes(repo: string): Promise<void> {
    await Promise.all(this.allHosts.map((host) => {
      const watch = this.hostWatches.get(host);
      const remote = this.remotes.get(host)!;
      if (watch && !watch.connected) return undefined;
      if (!watch || remote.error) return this.walkRemote(host);
      return this.rereadRemote(host, clonePaths(remote.index, repo).map((addr) => parseCloneAddr(addr).path));
    }));
  }

  private async walkRemotes(): Promise<void> {
    await Promise.all([...this.remotes.keys()].map((host) => this.walkRemote(host, { retry: true })));
  }

  private get allHosts(): string[] {
    return [...this.remotes.keys()];
  }

  /** Make sure every one of `hosts` has been walked at least once: a page about to show them waits for this. */
  async attach(hosts: string[]): Promise<void> {
    const fresh = hosts.filter((host) => !this.remotes.has(host));
    for (const host of fresh) {
      assertHostName(host);
      this.remotes.set(host, emptyRemote(host));
    }
    await Promise.all(fresh.map((host) => this.walkRemote(host)));
    await this.skillSync.scan(fresh);
    for (const host of fresh) this.watchRemote(host);
    this.installSkill(...fresh);
  }

  /**
   * What is installed changed — a file under skills/, the artifacts prompt — or what the user wants
   * installed did: this machine and every connected host get it now, a host that is away when
   * it connects again.
   */
  private skillsEdited(): void {
    if (INSTALL_SKILL) for (const host of [null, ...this.allHosts]) this.skills.outdated(host, host === null || this.watchedHosts.includes(host));
  }

  /** Nothing starts before the user pressed Start on the setup page. A dashboard that installs nothing (the twin servers) asks nobody. */
  setupNeeded(): boolean {
    return INSTALL_SKILL && !this.agentSetup.choice();
  }

  /** The user pressed Start, with these ticks. The caller starts the work, which installs them. */
  agreeToSetup(choice: SetupChoice): void {
    this.agentSetup.agree(choice);
  }

  /** One of the three ticks in Settings: every machine gets it, or loses it. */
  setAgentSetup(part: SetupPart, on: boolean): void {
    this.agentSetup.set(part, on);
    this.skillsEdited();
  }

  /** The three ticks, and what each machine has. */
  agentSetupView(): AgentSetupView {
    const machine = (host: string | null, name: string): AgentSetupView['machines'][number] => {
      const state = this.skills.state(host);
      return { machine: name, state: state === 'done' ? null : state, has: this.agentSetup.wantedOn(host, true) ?? { skills: false, vscode: false }, error: this.skills.error(host) };
    };
    return { choice: this.agentSetup.choice(), machines: [machine(null, this.machine), ...this.watchedHosts.map((host) => machine(host, host))] };
  }

  /** The agent setup's failures since `since` (ms): each open page shows each one once, in its error popup. */
  agentSetupFailedSince(since: number): string[] {
    return this.skills.failedSince(since);
  }

  /**
   * Bring these machines (null is this one) to what the user wants installed, in the
   * background: it is a download, and nothing on a page waits for it.
   */
  private installSkill(...hosts: (string | null)[]): void {
    if (INSTALL_SKILL) for (const host of hosts) void this.skills.ensure(host);
  }

  /**
   * Connect to an ssh host: walk it now, and throw if that fails — a host
   * that cannot be reached at the moment the user asks for it is an answer to
   * give them, not a state to save.
   */
  async connectHost(host: string): Promise<void> {
    assertHostName(host);
    const was = this.remotes.has(host);
    if (!was) this.remotes.set(host, emptyRemote(host));
    await this.walkRemote(host);
    const error = this.remotes.get(host)!.error;
    if (!error) {
      // Its artifacts too, now: otherwise the host's clones are listed at once
      // and what is attached to them only after the next pass, 15 minutes on.
      await Promise.all([this.skillSync.scan([host]), this.scanArtifacts()]);
      this.watchRemote(host);
      this.installSkill(host);
      return;
    }
    if (!was) this.remotes.delete(host);
    throw new Error(`Cannot connect to ${host}:\n${error}`);
  }

  /**
   * A connected host marked unreachable, tried again now instead of at its
   * watch's next try: the watch, and the walk that lists its checkouts. It
   * stays connected either way; still away, it throws what ssh said.
   */
  async reconnectHost(host: string): Promise<void> {
    if (!this.remotes.has(host)) throw new Error(`Not connected to ssh host ${host}. Reload the page.`);
    this.hostWatches.get(host)?.retryNow();
    await this.walkRemote(host, { retry: true });
    const error = this.remotes.get(host)?.error;
    if (error) throw new Error(`Still cannot reach ${host}:\n${error}`);
    await Promise.all([this.skillSync.scan([host]), this.scanArtifacts()]);
    this.installSkill(host);
  }

  /**
   * The machines as the Checkouts tab lists them: this one first (it runs the
   * dashboard), then the connected ssh hosts, then the rest this machine knows.
   * `viewer` is the machine whose screen the page is for: this one, or a
   * display (peer-link.ts) — marked where it is listed, and listed on its own
   * when it is not an ssh host here.
   */
  sshHosts(connected: string[], configured: string[], viewer: string): SshHost[] {
    const count = (index: CloneIndex): number => [...index.values()].reduce((n, clones) => n + clones.length, 0);
    const hosts: SshHost[] = [...new Set([...connected, ...configured])].map((host) => {
      const remote = connected.includes(host) ? this.remotes.get(host) : undefined;
      const reach = reachOf(host);
      return {
        host,
        machine: remote?.name ?? '',
        kind: 'ssh',
        viewer: !!remote?.name && remote.name === viewer,
        connected: connected.includes(host),
        clones: remote ? count(remote.index) : 0,
        // What ssh said last time it could not get there is newer than a walk's failure.
        error: remote ? (reach?.ok === false ? reach.error : null) ?? remote.error : null,
        skillError: remote ? this.skills.error(host) : null,
        state: remote ? this.hostState(host) : null,
      };
    });
    const here: SshHost = { host: this.machine, machine: this.machine, kind: 'dashboard', viewer: viewer === this.machine, connected: true, clones: count(this.clones), error: null, skillError: this.skills.error(null), state: 'ok' };
    const screen: SshHost[] = viewer === this.machine || hosts.some((entry) => entry.viewer) ? []
      : [{ host: viewer, machine: viewer, kind: 'screen', viewer: true, connected: true, clones: 0, error: null, skillError: null, state: 'ok' }];
    return [here, ...screen, ...hosts];
  }

  /** Per connected host that has any: the skills that are not the same there and on this machine. No command runs. */
  skillDifferences(hosts: string[]): HostSkills[] {
    return hosts.map((host) => ({ host, here: this.machine, skills: this.skillSync.differences(host) })).filter((entry) => entry.skills.length > 0);
  }

  /** One host's, looked at again right now and with the diff of every file. */
  async hostSkills(host: string): Promise<HostSkills> {
    this.requireConnected(`ssh://${host}/`);
    return { host, here: this.machine, skills: await this.skillSync.detail(host) };
  }

  /** One host's as the last scan left them, worked out already: null when there is nothing ready. No command runs. */
  readyHostSkills(host: string): HostSkills | null {
    this.requireConnected(`ssh://${host}/`);
    const skills = this.skillSync.ready(host);
    return skills && { host, here: this.machine, skills };
  }

  /** One host's looked at again (hostSkills), or null when they are what `shown` already says. */
  async changedHostSkills(host: string, shown: HostSkills | null): Promise<HostSkills | null> {
    const found = await this.hostSkills(host);
    return shown && this.skillSync.same(shown.skills, found.skills) ? null : found;
  }

  /** Carry out the user's decisions about the skills that differ between this machine and `host`. */
  resolveSkills(host: string, decisions: SkillDecision[]): Promise<void> {
    this.requireConnected(`ssh://${host}/`);
    return this.skillSync.apply(host, decisions);
  }

  /**
   * The user changed which checkouts are ignored (IgnoredCheckouts). Every
   * checkout is looked for again under the new rule: this machine's walk, and
   * each host's watch started over — its script carries the rule, and a new
   * connection walks the host whole. A host with no watch is walked here.
   */
  ignoreCheckoutsNow(pieces: readonly string[]): Promise<void> {
    ignoreCheckouts(pieces);
    for (const host of [...this.hostWatches.keys()]) {
      this.hostWatches.get(host)!.stop();
      this.hostWatches.delete(host);
      this.watchRemote(host);
    }
    return Promise.all([buildCloneIndex(), WATCH_HOSTS ? undefined : this.walkRemotes()])
      .then(([clones]) => { this.takeClones(clones); return this.scanArtifacts().then(() => this.scanTerminals()); });
  }

  /** Stop walking `host`, forget what was found there, and take out what the dashboard installed on it. */
  disconnectHost(host: string): void {
    this.hostWatches.get(host)?.stop();
    this.hostWatches.delete(host);
    this.remotes.delete(host);
    forgetReach(host);
    this.skillSync.forget(host);
    this.installSkill(host);
    for (const row of this.rows.values()) {
      if (row.clones) row.clones = row.clones.filter((clone) => parseCloneAddr(clone.path).host !== host);
    }
  }

  /** The successful walks among `hosts`. */
  private walks(hosts: string[]): Remote[] {
    return hosts.map((host) => this.remotes.get(host)).filter((remote): remote is Remote => !!remote && !remote.error);
  }

  /**
   * The ssh hosts the user connected, known by name before any walk: the server answers while it still looks
   * around at startup, and an open terminals page of a checkout there reconnects at once instead of being
   * refused (requireConnected) until the service starts.
   */
  knowHosts(hosts: string[]): void {
    for (const host of hosts) if (!this.remotes.has(host)) this.remotes.set(host, emptyRemote(host));
  }

  /** A command is about to run at `addr`: refuse a host nobody connected to, whatever a URL says. */
  private requireConnected(addr: string): void {
    const { host } = parseCloneAddr(addr);
    if (host && !this.remotes.has(host)) throw new Error(`Not connected to ssh host ${host}. Reload the page.`);
  }

  /**
   * Read what is attached to every checkout the walks found: one command on
   * this machine and one per connected host. A host that cannot answer is
   * reported and shows none, the same as a host whose walk failed.
   *
   * Never called but by scanArtifacts: two reads at once could end in the
   * wrong order — one host's slow answer holds a read back — and the older
   * list would replace the newer, hiding what was attached in between.
   */
  private async readArtifacts(): Promise<void> {
    const answers = this.answersGiven;
    const places = [{ host: null as string | null, index: this.clones }, ...this.walks(this.allHosts)];
    // A machine counts once it was walked (before that it lists no checkout); a host whose read fails, not at all.
    const covered = new Set(places.map(({ host }) => host).filter((host) => (host === null ? this.clonesWalked : this.walked.has(host))));
    const found = await Promise.all(places.map(({ host, index }) => {
      const paths = [...index.values()].flat().map((clone) => parseCloneAddr(clone.path).path);
      return artifactOverview(host, paths).catch((err: Error) => {
        console.error(`artifacts${host ? ` on ${host}` : ''}: could not be read —`, err.message);
        covered.delete(host);
        return this.artifactsOn(host);
      });
    }));
    // A machine that is away was not asked: its decisions stay known, and take the user's words (say).
    found.push(...this.allHosts.filter((host) => this.remotes.get(host)?.error).map((host) => this.artifactsOn(host)));
    // The user answered a decision meanwhile: this read may show it unanswered. The answer asked for another read (pick).
    if (this.answersGiven !== answers) return;
    this.queues = new Map();
    for (const { addr, artifact } of found.flat().filter((row) => row.artifact.queued).sort((a, b) => a.artifact.queued - b.artifact.queued)) {
      const key = chainKey(addr, artifact);
      this.queues.set(key, { addr, artifacts: [...this.queues.get(key)?.artifacts ?? [], artifact] });
    }
    const read = found.flat().filter((row) => !row.artifact.queued).map((row) => ({ ...row, checkout: this.checkoutId(row.addr) })).sort((a, b) => b.artifact.id.localeCompare(a.artifact.id));
    const now = read.filter((row) => !row.artifact.unanswered);
    const unanswered = read.filter((row) => row.artifact.unanswered);
    // What each checkout's cell is drawn from: which artifacts, and which of them are fresh.
    const drawn = (rows: Omit<ArtifactRow, 'group' | 'terminated' | 'pending'>[]): Map<string, string> => {
      const by = new Map<string, string>();
      // An asked decision that got its answer, or that its agent stopped waiting on, reads differently too.
      for (const { addr, artifact, fresh } of rows) by.set(addr, `${by.get(addr) ?? ''}${artifact.id}${fresh ? '+' : '-'}${artifact.ask ? (artifact.answer ? 'a' : artifact.waiting ? '?' : 's') : ''}${artifact.replied ? 'r' : ''}${artifact.task === undefined ? '' : `${artifact.question}: ${artifact.task}`} `);
      return by;
    };
    const was = drawn([...this.artifacts, ...this.unanswered]);
    const is = drawn([...now, ...unanswered]);
    for (const addr of new Set([...was.keys(), ...is.keys()])) if (was.get(addr) !== is.get(addr)) this.artifactsAt.set(addr, Date.now());
    // A newly attached artifact is news for the TODO — not on a machine first read now, where it finds every artifact there was.
    const known = new Set(this.artifacts.map(({ addr, artifact }) => `${addr} ${artifact.id}`));
    const attached = now.filter(({ addr, artifact }) => this.artifactsReadOn.has(parseCloneAddr(addr).host) && !known.has(`${addr} ${artifact.id}`));
    for (const addr of new Set(attached.map(({ addr }) => addr))) this.hasNews(addr);
    for (const { addr, artifact } of attached) this.happened(addr, { kind: 'attached', artifact: { id: artifact.id, title: artifact.title }, terminal: artifact.terminal });
    this.artifactsReadOn = covered;
    this.artifacts = now;
    this.unanswered = unanswered;
    this.holdChains();
    // Ready only once every machine was walked: a read before that misses their decisions, and a report page asking
    // then was told its decision was unknown (its pick refused for the first ~40 s after every restart).
    if (this.clonesWalked && this.allHosts.every((host) => this.walked.has(host) || this.remotes.get(host)!.error)) this.artifactsReadDone();
    // A decision asked or answered changes the status line of a checkout with terminals.
    // The decision pages are told once, below: once per checkout froze the server for half a minute after a restart.
    for (const addr of new Set([...was.keys(), ...is.keys()])) if (was.get(addr) !== is.get(addr) && this.withTerminals.has(addr)) this.restateRowsAt(addr);
    this.tellAskWaiters();
    this.tellStateWatchers();
    // Its decisions are known as they stand there now: what was typed on them while it was away goes out.
    for (const host of covered) if (host !== null) void coalesce(this.loading, `late ${host}`, () => this.sayLate(host)).catch(reportFailure);
  }

  /** What the last read found on `host`, queued decisions included. */
  private artifactsOn(host: string | null): Pick<ArtifactRow, 'addr' | 'artifact' | 'fresh'>[] {
    const queued = [...this.queues.values()].flatMap(({ addr, artifacts }) => artifacts.map((artifact) => ({ addr, artifact, fresh: false })));
    return [...this.artifacts, ...this.unanswered, ...queued].filter(({ addr }) => parseCloneAddr(addr).host === host);
  }

  /**
   * After a read: an answered decision's page waits for its agent to say what is next. After a pick without words,
   * HOLD_MS at most; words may be a question, and wait (the user, 2026-12-23). An agent that was busy has no limit.
   */
  private holdChains(): void {
    const held = this.artifacts.filter((row) => this.isHeld(row));
    const limited = new Map(held.filter(({ artifact }) => !artifact.chatQuestion && !artifact.busy).map((row) => [`${row.addr}\n${row.artifact.id}`, row]));
    for (const [key, timer] of this.holds) if (!limited.has(key)) { clearTimeout(timer); this.holds.delete(key); }
    for (const [key, { addr, artifact }] of limited) if (!this.holds.has(key)) this.holds.set(key, setTimeout(() => {
      const queue = this.queues.get(chainKey(addr, artifact))?.artifacts ?? [];
      void releaseHeld(addr, artifact.id, queue.map(({ id }) => id)).then(() => this.scanArtifacts()).catch(reportFailure);
    }, HOLD_MS));
    // No home watch (Linux) tells of the agent's answer, and the user is waiting for it.
    if (!this.watchingHome && held.length) setTimeout(() => this.rescanArtifacts(), 1000);
  }

  /** Whether the page of an answered decision waits for its agent (hooks/chain.ts of the skill). */
  private isHeld({ addr, artifact }: { addr: string; artifact: Artifact }): boolean {
    return artifact.held && artifact.version === artifact.versions && !this.grouped({ addr, artifact } as ArtifactRow).terminated && !this.chainShown(chainKey(addr, artifact));
  }

  /** The decision a chain shows the user, if any. */
  private chainShown(key: string): Artifact | undefined {
    return this.artifacts.find(({ addr, artifact }) => artifact.waiting && artifact.version === artifact.versions && chainKey(addr, artifact) === key)?.artifact;
  }

  /** Read the artifacts again. One read at a time; a call during one is read after it, and its promise ends with that read. */
  private scanArtifacts(): Promise<void> {
    this.artifactsAgain = true;
    return coalesce(this.loading, 'artifacts', async () => {
      while (this.artifactsAgain) {
        this.artifactsAgain = false;
        await this.readArtifacts();
      }
    });
  }

  /** scanArtifacts, for a watch that only says something changed. */
  private rescanArtifacts(): void {
    void this.scanArtifacts().catch(reportFailure);
  }

  /** The checkouts here and on `hosts` whose artifacts read differently since `since`: what an open page draws again. */
  artifactsChangedSince(since: number, hosts: string[]): string[] {
    return [...this.artifactsAt].filter(([addr, at]) => {
      const { host } = parseCloneAddr(addr);
      return at > since && (host === null || hosts.includes(host));
    }).map(([addr]) => addr);
  }

  /**
   * A checkout has terminals, or has none. The moment its LAST one closes is
   * the end of a stretch of work, and the cooperation log of that work goes. A
   * checkout never seen with a terminal keeps its log: agents can work in one
   * without tmux.
   */
  private async noteTerminals(addr: string, any: boolean): Promise<void> {
    if (any) this.withTerminals.add(addr);
    else if (this.withTerminals.delete(addr)) {
      // The last terminal closed: the in-depth judge takes the checkout back, and proposes its next action.
      await forgetCooperation(addr);
      this.hasNews(addr);
    }
  }

  /** Which checkouts have a terminal right now — one command per machine — so a session that ended by itself is noticed too. */
  private async scanTerminals(): Promise<void> {
    const places = [{ host: null as string | null, index: this.clones }, ...this.walks(this.allHosts)];
    await Promise.all(places.map(async ({ host, index }) => {
      const paths = [...index.values()].flat().map((clone) => parseCloneAddr(clone.path).path);
      const live = await withSessions(host, paths).catch((err: Error) => {
        console.error(`terminals${host ? ` on ${host}` : ''}: could not be listed —`, err.message);
        return null;
      });
      if (live) for (const path of paths) await this.noteTerminals(cloneAddr(host, path), live.includes(path));
    }));
  }

  /**
   * One look at what every checkout's terminals show, a machine at a time, for
   * the activity tracker. A machine that cannot be asked this round is skipped:
   * its checkouts keep the state they had, and the next round asks again.
   */
  private watchTerminals(): Promise<void> {
    return coalesce(this.loading, 'terminal-activity', async () => {
      const places = [{ host: null as string | null, index: this.clones }, ...this.walks(this.allHosts)];
      await Promise.all(places.map(async ({ host, index }) => {
        const paths = [...index.values()].flat().map((clone) => parseCloneAddr(clone.path).path);
        // No checkout known there: nothing to ask, and for an ssh host no connection to open.
        if (!paths.length) return;
        const looked = await screens(host, paths).catch((err: Error) => {
          console.error(`terminals${host ? ` on ${host}` : ''}: could not be watched —`, err.message);
          return null;
        });
        if (looked) {
          // Artifacts attached since the look before: this look settles whether their terminal still runs, so their cells are drawn again.
          const since = this.presentLooked.get(host) ?? 0;
          // Who is there is noted before the machine counts as looked at: a decision told in between read that its terminal
          // had ended, and an open page takes that as final (after every restart, 2026-12-25).
          const noted = paths.map((path) => this.notePresent(cloneAddr(host, path), looked.present.get(path) ?? []));
          this.presentLooked.set(host, Date.now());
          for (const { addr, artifact } of this.artifacts) if (parseCloneAddr(addr).host === host && Date.parse(artifact.created) >= since) this.artifactsAt.set(addr, Date.now());
          this.activity.sample(
            (addr) => parseCloneAddr(addr).host === host,
            new Map([...looked.shown].map(([path, screen]) => [cloneAddr(host, path), screen])),
            Date.now(),
          );
          this.retell(Date.now());
          this.terminalCounts.set(host, this.countTerminals(host, looked.present));
          await Promise.all(noted);
          await this.outbox.look(host, (addr, terminalId) => !!this.present.get(addr)?.some(({ key }) => key === terminalId));
          // A red checkout whose terminal just opened joins the "require action" list.
          this.attentionMoved();
          for (const [repo, clones] of index) for (const clone of clones) {
            const { path } = parseCloneAddr(clone.path);
            this.noteTyped(host, repo, clone, looked.typed.get(path) ?? 0, looked.line.get(path) ?? '', looked.screen.get(path) ?? '');
          }
        }
        // And where each agent's session stands, as its hooks wrote it: an ended turn gets its stall check.
        const states = await sessionStates(host, paths).catch((err: Error) => {
          console.error(`agent sessions${host ? ` on ${host}` : ''}: could not be read —`, err.message);
          return null;
        });
        if (states) {
          for (const path of paths) {
            const addr = cloneAddr(host, path);
            const now = states.get(path);
            if (now?.size) this.sessions.set(addr, now); else this.sessions.delete(addr);
          }
          this.checkEndedTurns(Date.now());
          this.retell(Date.now());
        }
        // And the changes they asked for to their TODO lists.
        this.takeAsked(host, await takeTodoChanges(host, paths).catch((err: Error) => {
          console.error(`TODO changes${host ? ` on ${host}` : ''}: could not be read —`, err.message);
          return new Map<string, AskedChange[]>();
        }));
        // And the ports the machine asks to show the user: held open here while asked for.
        await this.forwards.refresh(host).catch((err: Error) => console.error(`ports${host ? ` on ${host}` : ''}: could not be read —`, err.message));
      }));
    });
  }

  /**
   * Who is in the checkout's terminals now. A terminal there at the last look
   * and gone at this one is an agent that left: the agents still at work read
   * that in the cooperation log. The first look at a checkout only learns.
   */
  private async notePresent(addr: string, now: Present[]): Promise<void> {
    const was = this.present.get(addr);
    if (now.length) this.present.set(addr, now); else this.present.delete(addr);
    // The Artifacts column heads each group with its terminal's name, or says it ended: drawn again when either changes.
    const heads = (terminals: Present[] | undefined): string => (terminals ?? []).map((terminal) => `${terminal.key}=${terminal.session}`).join('\n');
    if (heads(was) !== heads(now)) this.artifactsAt.set(addr, Date.now());
    const gone = (was ?? []).filter((terminal) => !now.some((still) => still.id === terminal.id));
    // An agent is called what its terminal is: a terminal renamed, or not seen named before, renames its agent's lines.
    const renamed = now.filter((terminal) => was?.find((before) => before.key === terminal.key)?.session !== terminal.session);
    await namedAgents(addr, renamed.map((terminal) => ({ key: terminal.key, name: terminal.session })));
    if (gone.length) await leftTheRoom(addr, gone.map((terminal) => ({ key: terminal.key, name: terminal.session })));
    for (const terminal of gone) this.happened(addr, { kind: 'terminal-ended', terminal: terminal.session });
  }

  /**
   * When the user last typed in a checkout's terminals, as this look saw it. A
   * later keystroke than the last look's is an `active` event for the plugins.
   * The first look at a checkout only learns: a keystroke from before the
   * dashboard started is not news.
   */
  private noteTyped(host: string | null, repo: string, clone: Clone, at: number, line: string, screen: string): void {
    const was = this.typedAt.get(clone.path);
    this.typedAt.set(clone.path, at);
    if (at > (this.lookedAt.get(clone.path) ?? 0)) this.lookedAt.set(clone.path, at);
    if (was !== undefined && at > was) this.plugins.active({ kind: 'typing', checkout: clone.path, host, repo, branch: clone.currentBranch, at, ...(line ? { line } : {}), ...(screen.trim() ? { screen } : {}) });
    if (was !== undefined && at > was) this.noteAnswer(clone.path, at);
  }

  /**
   * Enter pressed in the terminal `terminal` of the checkout at `addr` on the
   * dashboard's page, sending `line` (empty: nothing shown on it). It answers a
   * red row now, not at the next look; and the agents read the line in the
   * cooperation log, Claude or no Claude in that terminal.
   */
  entered(addr: string, terminal: Agent, line: string): void {
    this.noteAnswer(addr, Date.now());
    this.touchedAt.set(addr, Date.now());
    if (line) void userEntered(addr, terminal, line).catch(reportFailure);
  }

  /**
   * The user typed in the checkout at `addr` at `at`: the first time since its
   * status turned red, that is the answer to what it asked. Green at once, its
   * words kept until the judge, which looks again, writes new ones.
   */
  private noteAnswer(addr: string, at: number): void {
    if (!this.answers(addr, at)) return;
    this.answeredAt.set(addr, at);
    this.restatedAt.set(addr, Date.now());
    for (const row of this.rows.values()) if (row.ai && this.cloneFor(row, row.ai)?.path === addr) this.restate(row);
    this.hasNews(addr);
  }

  /** A keystroke at `at` is the first in the checkout at `addr` since its status turned red. */
  private answers(addr: string, at: number): boolean {
    const red = [...this.rows.values()].find((row) => row.ai?.statusClass === 'bad' && this.cloneFor(row, row.ai)?.path === addr);
    if (!red) return false;
    const since = red.ai!.statusAt ?? red.ai!.at;
    if (at <= since || this.answered.get(addr) === since) return false;
    this.answered.set(addr, since);
    return true;
  }

  /**
   * The user opened a checkout's terminals dialog, or opened one of its
   * artifacts: an `active` event for the plugins, now.
   * A checkout the walks do not know (it went away meanwhile) is no event.
   */
  noteActive(checkout: string, kind: 'terminals' | 'artifact', artifactId?: string): void {
    this.touchedAt.set(checkout, Date.now());
    const place = this.whereIs(checkout);
    if (!place) return;
    const { host, repo, clone } = place;
    const found = artifactId === undefined ? undefined : this.artifacts.find((row) => row.addr === checkout && row.artifact.id === artifactId);
    if (artifactId !== undefined && !found) throw new Error(`No artifact ${artifactId} in ${checkout}. Reload the page.`);
    if (kind === 'terminals') this.lookedAt.set(checkout, Date.now());
    this.plugins.active({
      kind, checkout, host, repo, branch: clone.currentBranch, at: Date.now(),
      ...(found && { artifact: { id: found.artifact.id, title: found.artifact.title } }),
    });
  }

  /** The checkout at `addr` as the walks know it: its machine, repo and clone. Undefined for one they do not (it went away meanwhile). */
  private whereIs(addr: string): { host: string | null; repo: string; clone: Clone } | undefined {
    const { host } = parseCloneAddr(addr);
    const index = host ? this.remotes.get(host)?.index : this.clones;
    const [repo, clone] = [...(index ?? new Map<string, Clone[]>())].flatMap(([name, clones]) => clones.map((each) => [name, each] as const))
      .find(([, each]) => each.path === addr) ?? [];
    return repo && clone ? { host, repo, clone } : undefined;
  }

  /** Something happened in the checkout at `addr` without the user: told to the plugins. A checkout the walks do not know is no event. */
  private happened(addr: string, what: Pick<SystemEvent, 'kind' | 'artifact' | 'terminal'>): void {
    const place = this.whereIs(addr);
    if (place) this.plugins.happened({ ...what, checkout: addr, host: place.host, repo: place.repo, branch: place.clone.currentBranch, at: Date.now() });
  }

  /**
   * What a judged row says of its checkout: with terminals open, the line code
   * works out (restateWorking); green once the user answered, until a newer
   * judgement lands.
   */
  private restate(row: DashItem): void {
    this.attentionMoved();
    const ai = row.ai!;
    const clone = this.cloneFor(row, ai);
    const addr = clone?.path;
    if (clone && cleanMain(row, clone)) { ai.nextSteps = null; ai.judging = false; }
    if (addr && this.withTerminals.has(addr)) { this.restateWorking(ai, addr); return; }
    if (clone && cleanMain(row, clone)) {
      if (ai.statusText !== CLEAN_MAIN) ai.statusAt = Date.now();
      ai.statusText = CLEAN_MAIN;
      ai.statusClass = 'good';
      return;
    }
    // The answer's own time, not when it landed here: one read back from the cache after a restart is as old as it was.
    const judgedAt = this.deeps.get(deepSubject(row))?.verdict?.at ?? 0;
    const answeredAt = addr ? this.answeredAt.get(addr) ?? 0 : 0;
    if (answeredAt <= judgedAt) return;
    ai.statusClass = 'good';
    ai.statusAt = answeredAt;
  }

  /**
   * The line of a checkout with terminals, worked out by code (docs/overhaul-spec.md, part 1):
   * - a decision pending in any terminal: that decision, red, even while an agent works;
   * - its agents, one line each, as their hooks tell (agentsLine): "Working...", or a turn over and what its
   *   stall check found — "Stalled... Proposed next step: …", red, and so in the Decisions queue;
   * - no agent's session there, on a main or master with no work in it: CLEAN_MAIN;
   * - no agent's session there (a shell, a script): nothing is told of the terminals. Their screens are not read for it (2026-12-15, the user: "stop tracking the
   *   changes in output").
   */
  private restateWorking(ai: AiVerdict, addr: string): void {
    const { text, cls, at } = this.workingLine(addr, Date.now());
    if (ai.statusText !== text || ai.statusClass !== cls) ai.statusAt = at;
    ai.statusText = text;
    ai.statusClass = cls;
  }

  /** What restateWorking() puts on the rows of the checkout at `addr`, and since when. */
  private workingLine(addr: string, now: number): { text: string; cls: StatusClass; at: number } {
    const agents = this.agentsOf(addr);
    // A decision waiting in any terminal comes first, whoever else is at work (the user, 2026-12-25: "should go to red immediately").
    const decision = this.askedDecisions(addr)[0];
    if (decision) return { text: decision.title, cls: 'bad', at: Date.parse(decision.created) };
    if (agents.length) return this.agentsLine(addr, agents);
    const row = this.checkoutRow(addr);
    const clone = row?.ai && this.cloneFor(row, row.ai);
    if (row && clone && cleanMain(row, clone)) return { text: CLEAN_MAIN, cls: 'good', at: now };
    return { text: 'No agent running', cls: 'good', at: now };
  }

  /** The terminals of the checkout at `addr` that run a Claude Code session its hooks told of, with where it stands. */
  private agentsOf(addr: string): { name: string; id: string; key: string; state: SessionState }[] {
    const states = this.sessions.get(addr);
    return (this.present.get(addr) ?? []).flatMap((terminal) => {
      const state = states?.get(terminal.key);
      return state ? [{ name: terminal.session, id: terminal.id, key: terminal.key, state }] : [];
    });
  }

  /**
   * The checkout's agents, by their hooks, as one status for the checkout (the user, 2026-12-15: "the status
   * itself should be per checkout, not per terminal"): Working... while any agent is at work; once every turn
   * is over, the stall verdict on the whole checkout, red when stalled, so it is in the Decisions queue.
   */
  private agentsLine(addr: string, agents: { state: SessionState }[]): { text: string; cls: StatusClass; at: number } {
    const last = Math.max(...agents.map(({ state }) => state.at));
    if (agents.some(({ state }) => state.state === 'working')) return { text: 'Working...', cls: 'good', at: last };
    const stall = this.turnStalls.get(addr);
    if (stall?.for !== last || !stall.at) return { text: 'Turn ended', cls: 'good', at: last };
    return stall.stalled
      ? { text: stall.nextStep ? `Stalled... Proposed next step: ${stall.nextStep}` : `Stalled... ${stall.status}`, cls: 'bad', at: stall.at }
      : { text: stall.status, cls: 'good', at: stall.at };
  }


  /**
   * The stall verdict of a checkout whose agents have all ended their turns, by code where code can tell (the
   * user, 2026-12-15: "most of the statuses should be handled by code"; "the stall judge judges the entire
   * checkout with all the terminals"): no agent with a background shell left doing work (one waiting on the
   * user's reply does not count) is a stall. Only background work still running — a watcher, or a task that
   * hangs — goes to the AI, which alone can tell the two apart. `last`: the newest turn end, the one judged.
   */
  private async judgeCheckout(addr: string, row: DashItem, ai: AiVerdict, clone: Clone, agents: { name: string; id: string; key: string; state: SessionState }[], last: number, now: number): Promise<void> {
    const settle = (verdict: StallVerdict): void => {
      if (this.turnStalls.get(addr)?.for !== last) return;
      this.turnStalls.set(addr, { ...verdict, at: verdict.at || Date.now(), for: last });
      this.saveTurnStalls();
      this.restateAt(addr);
    };
    const busy: string[] = [];
    for (const agent of agents) if (await backgroundWork(addr, agent.id)) busy.push(agent.name);
    if (!busy.length) { settle({ stalled: true, status: 'Every turn ended, nothing running in the background', nextStep: '', at: Date.now() }); return; }
    const turns = agents.map((agent) => `"${agent.name}" ${Math.round((now - agent.state.at) / 60000)} min ago`).join(', ');
    const activity = `Every agent of this checkout ended its turn (${turns}), with no decision asked of me.`
      + ` Background work still runs in: ${busy.map((name) => `"${name}"`).join(', ')}. Judge the checkout's work.`;
    const subject = deepSubject(row);
    const lane = this.deepTurn++ % DEEP_LANES;
    this.setJudging(addr, true);
    // One lane's checks run one after the other; a failure is reported and the lane goes on.
    this.deepLanes[lane] = this.deepLanes[lane]!
      .then(() => stallCheck(subject, ai, clone, this.progressOf(subject), activity, last))
      .then((verdict) => { this.setJudging(addr, false); settle(verdict); },
        (err: Error) => { this.setJudging(addr, false); this.stallCheckFailed(addr, last, err); });
  }

  /** Said, and made again some minutes later, unless a newer turn ended since: a connection that dropped for a moment left a stalled checkout green for good. */
  private stallCheckFailed(addr: string, last: number, err: Error): void {
    console.error(`stall check failed in ${addr}:`, err.message);
    setTimeout(() => { if (this.turnStalls.get(addr)?.for === last) this.turnStalls.delete(addr); }, STALL_RETRY_MS).unref();
  }

  /**
   * After a look: a checkout whose agents have all ended their turns, since its last check, gets one stall
   * check, unless a decision of the checkout already waits on the user. One agent still at work: no check.
   */
  /** Kept across restarts: the verdicts of the last week's turn ends. */
  private saveTurnStalls(): void {
    const since = Date.now() - TURN_STALL_KEEP_MS;
    writeJson(SAVED_TURN_STALLS, Object.fromEntries([...this.turnStalls].filter(([, stall]) => stall.at > since)));
  }

  private checkEndedTurns(now: number): void {
    if (!DEEP_JUDGE) return;
    for (const [addr] of this.sessions) {
      if (this.askedDecisions(addr).length) continue;
      const row = this.checkoutRow(addr);
      const clone = row?.ai && this.cloneFor(row, row.ai);
      if (!row || !clone) continue;
      const agents = this.agentsOf(addr);
      // A checkout with one agent still at work has not stalled: judged only once every agent's turn is over.
      if (!agents.length || agents.some((agent) => agent.state.state === 'working')) continue;
      const last = Math.max(...agents.map((agent) => agent.state.at));
      if (this.turnStalls.get(addr)?.for === last) continue;
      // Once per newest turn end: `at: 0` until the verdict is in.
      this.turnStalls.set(addr, { stalled: false, status: '', nextStep: '', at: 0, for: last });
      // The row's verdict as it is now: the row is judged again meanwhile, and its `ai` may be gone by the time this runs.
      // The processes could not be read (a terminal just ended, or its machine is out of reach): reported, and tried again later.
      void this.judgeCheckout(addr, row, row.ai!, clone, agents, last, now).catch((err: Error) => this.stallCheckFailed(addr, last, err));
    }
  }


  /** After a look: a checkout with terminals whose line reads differently now (a minute more of quiet, a first look) says it again. */
  private retell(now: number): void {
    for (const [addr] of this.activity.states()) {
      if (!this.withTerminals.has(addr)) continue;
      const ai = this.checkoutRow(addr)?.ai;
      const { text, cls } = this.workingLine(addr, now);
      if (ai && (ai.statusText !== text || ai.statusClass !== cls)) this.restateAt(addr);
    }
  }

  /**
   * A status may have changed: once the change in hand has settled (one turn of
   * the event loop: a verdict restates several rows at once), the voice speaks
   * if, and only if, nothing needed me and now something does — a checkout
   * requires action, or a PR is offered to check out. Not again while it stays so.
   */
  private attentionMoved(): void {
    if (this.attentionDue || !SPEAKS) return;
    this.attentionDue = true;
    setImmediate(() => {
      this.attentionDue = false;
      const rows = this.needingAction(this.allHosts);
      const offered = rows.length ? null : this.offered;
      const was = this.quiet;
      this.quiet = !rows.length && !offered;
      if (was !== true || this.quiet) return;
      const name = (repo: string) => { const short = repo.split('/').pop()!; return this.repoNicknames[short.toLowerCase()] ?? short; };
      const text = rows.length ? `${[...new Set(rows.map(({ row }) => name(row.repo)))].join(', ')} ${rows.length === 1 ? 'needs' : 'need'} you` : `${name(offered!.repo)} pull request ${offered!.url.split('/').pop()} is ready to check out`;
      this.voice.say(text).catch(reportFailure);
    });
  }

  /**
   * The heading's corner: the checkouts that require action; when none does, a
   * pull request worth starting on a machine with no terminal open at all — the
   * first of `todos` (the TODO list, in its order) whose free clone is on such a
   * machine; and whether the voice is on.
   */
  attention(hosts: string[], todos: Todo[] | null): Attention {
    const rows = this.needingAction(hosts).map((action) => ({ ...action,
      asks: this.askedDecisions(action.row._checkoutPath!).map((artifact) => this.nextAsk(action.row._checkoutPath!, artifact)) }));
    const busy = new Set([...this.withTerminals].map((addr) => parseCloneAddr(addr).host));
    const idle = rows.length ? null : todos?.find((todo) => todo.checkoutTo && this.focus.watches(todo.repo) && !busy.has(parseCloneAddr(todo.checkoutTo.addr).host)) ?? null;
    if (!rows.length && idle?.subject !== this.offered?.subject) { this.offered = idle; this.attentionMoved(); }
    return { rows, idle, voice: this.voice.unmuted, focus: this.focusOn(hosts) };
  }

  /** Every project with a checkout on `hosts`, by name, with how many checkouts and whether I am told about it. */
  focusOn(hosts: string[]): Attention['focus'] {
    const counts = new Map<string, number>();
    for (const row of this.checkoutRows(hosts)) counts.set(row.repo, (counts.get(row.repo) ?? 0) + 1);
    const projects = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([repo, checkouts]) => ({ repo, checkouts, watched: this.focus.watches(repo) }));
    return { projects, all: this.focus.all };
  }

  /** I check or uncheck a project (null: all of them, "Watch all" or "Clear all"): Pending Decisions and the voice follow at once, the page's rows when it reloads. */
  setFocus(repo: string | null, on: boolean, hosts: string[]): void {
    if (repo !== null) this.focus.set(repo, on);
    else if (on) this.focus.watchAll();
    else this.focus.ignoreAll(this.focusOn(hosts).projects.map((project) => project.repo));
    this.attentionMoved();
    this.tellStateWatchers();
  }

  /** The checkouts with a terminal open whose status is red: the ones I touched last first (docs/overhaul-spec.md, part 6), then the latest to turn red. */
  needingAction(hosts: string[]): Omit<ActionRow, 'asks'>[] {
    const touched = (row: DashItem) => this.touchedAt.get(row._checkoutPath!) ?? 0;
    return this.checkoutRows(hosts).filter((row) => row.ai?.statusClass === 'bad' && this.withTerminals.has(row._checkoutPath!) && this.focus.watches(row.repo))
      .map((row) => ({ row, since: row.ai!.statusAt ?? row.ai!.at })).sort((a, b) => touched(b.row) - touched(a.row) || b.since - a.since);
  }

  /** A terminal of the checkout at `addr` came onto a page, as tmux client `sid`: while that page is not hidden, I am looking at the checkout's terminals. */
  terminalShown(addr: string, sid: string): void {
    this.heldSids.set(sid, addr);
    this.shownSids.add(sid);
  }

  /** The ports of the machine `addr` is on, which every checkout there shows, and where each opens on `viewer`'s machine: this one, or a display. */
  portsOf(addr: string, viewer: string): PortForward[] {
    const ports = this.forwards.of(parseCloneAddr(addr).host);
    return viewer === this.machine ? ports : this.forwards.forDisplay(ports, viewer);
  }

  /** Every port this machine opens, as the URL it opens at here, and the machine it comes from: what its displays hold tunnels to. */
  portsOpenHere(): MainPort[] {
    return this.forwards.openHere((host) => this.nameOf(host));
  }

  /** The display `viewer` says where it holds each of this machine's ports. */
  displayPortsSaid(viewer: string, ports: DisplayPort[]): void {
    this.forwards.displaySaid(viewer, ports);
  }

  /** The user asked from a terminals page to show a port of the machine `addr` is on, or to stop. */
  changePort(addr: string, port: number, action: 'forward' | 'close'): Promise<void> {
    return this.forwards.change(parseCloneAddr(addr).host, port, action);
  }

  /** The page let go of the terminal `sid` (left, or hidden): I looked at its checkout until now. */
  terminalGone(sid: string): void {
    const addr = this.heldSids.get(sid);
    if (addr !== undefined && this.shownSids.delete(sid)) this.lookedAt.set(addr, Date.now());
    this.heldSids.delete(sid);
  }

  /** When I last looked at the terminals of the checkout at `addr`: now, while one is on a page that is not hidden. */
  private seenAt(addr: string, now: number): number {
    if ([...this.shownSids].some((sid) => this.heldSids.get(sid) === addr)) return now;
    return this.lookedAt.get(addr) ?? this.startedAt;
  }

  /**
   * Whether a TODO about the checkout at `addr` is mine to see: its terminals
   * stand still (or it has none) — the work there stopped, and waits on me —
   * or they are at work and I have not looked at them for UNSEEN_MS, which may
   * be a stuck script. Terminals at work that I looked at lately are work going on.
   */
  private waitsOnMe(addr: string, now: number): boolean {
    return this.activity.state(addr) !== 'active' || now - this.seenAt(addr, now) >= UNSEEN_MS;
  }

  /** What the in-depth judge is told about how long the checkout's terminals have been at work, and since when I have not looked. */
  private activityOf(addr: string): string {
    const now = Date.now();
    const minutes = (ms: number): string => `${Math.round(ms / 60000)} min`;
    const busy = this.activity.activeFor(addr, now);
    if (busy === null) return 'The terminals stand still now: nothing printed in the last minute.';
    return `The terminals have been printing for ${minutes(busy)} without a minute's pause. I last looked at them ${minutes(now - this.seenAt(addr, now))} ago.`;
  }

  /** The decisions asked in the checkout at `addr` with `report ask` that wait on the user, the oldest first. */
  private askedDecisions(addr: string): Artifact[] {
    if (!this.connected(addr)) return [];
    return this.artifacts.filter((row) => row.addr === addr && row.artifact.ask).map((row) => this.grouped(row))
      .filter((row) => this.askState(row.artifact, row.terminated) === 'pending')
      .map((row) => row.artifact).sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Whether the checkout at `addr` is on this machine or on a connected host: what artifactRows lists. */
  private connected(addr: string): boolean {
    const { host } = parseCloneAddr(addr);
    return host === null || this.allHosts.includes(host);
  }

  /** Whether a decision report takes a pick: only while its `report ask` waits. Answered, replaced, its terminal ended, or the agent stopped waiting: read-only. */
  private askState(artifact: Artifact, terminated: boolean): PickState['state'] {
    if (artifact.answer) return 'answered';
    if (artifact.version < artifact.versions) return 'replaced';
    if (terminated) return 'ended';
    if (!artifact.waiting) return 'stopped';
    return 'pending';
  }

  /** The decision report `id` of the checkout `checkout`, held to its key: a request without the report's key gets nothing. */
  private askedReport(checkout: string, id: string, key: string): { addr: string; artifact: Artifact; terminated: boolean } {
    const addr = this.cloneAddr(this.addrOf(checkout));
    const found = this.connected(addr) ? this.artifacts.find((each) => each.addr === addr && each.artifact.id === id) : undefined;
    const row = found && this.grouped(found);
    const ask = row?.artifact.ask;
    if (!row || !ask || ask.key.length < 16 || ask.key.length !== key.length || !timingSafeEqual(Buffer.from(ask.key), Buffer.from(key))) {
      throw new Error('No decision report with that key here. Reload the report.');
    }
    return { addr, artifact: row.artifact, terminated: row.terminated };
  }

  /** The project of the checkout at `addr` as a tab's title names it: its repo's nickname, its name until it has one, its folder while the checkout is not listed. */
  projectOf(addr: string): string {
    const repo = this.checkoutOf(addr)?.repo.split('/').pop();
    return repo ? this.repoNicknames[repo.toLowerCase()] ?? repo : folderOf(addr);
  }

  /** What a decision report's page shows: whether it takes a pick. */
  pickState(checkout: string, id: string, key: string): PickState {
    const { addr, artifact, terminated } = this.askedReport(checkout, id, key);
    const state = this.askState(artifact, terminated);
    return {
      decision: decisionOf(artifact),
      project: this.projectOf(addr),
      state,
      questionPending: artifact.chatQuestion ? !terminated && !this.artifacts.some(row =>
        row.addr === addr && row.artifact.terminalId === artifact.terminalId && row.artifact.questionId === `chat-${id}`) : undefined,
      held: this.answersSoon(addr, artifact),
      awaitsReply: this.awaitsReply(addr, artifact, terminated),
      reply: this.lastReply(addr, artifact),
      agentMessages: this.agentMessages(addr, artifact),
      pendingHere: this.askedDecisions(addr).length,
      others: this.otherAsks(addr, id),
      // The page's tab icon. A decision waiting for its pick is red, blocked by the user, also in a checkout
      // whose row has no verdict yet; once read-only, the checkout's own colour.
      status: state === 'pending' ? 'bad' : this.checkoutRow(addr)?.ai?.statusClass ?? '',
      answer: artifact.answer,
      newest: artifact.versions,
      late: this.late.of(addr, id).length,
      lateTries: this.late.of(addr, id)[0]?.tries ?? 0,
    };
  }

  /** Words sent wait for their reply, a busy agent's too; a pick without words waits only for an agent that was free. */
  private answersSoon(addr: string, artifact: Artifact): boolean {
    return (artifact.chatQuestion || !artifact.busy) && this.isHeld({ addr, artifact });
  }

  /** The agent's messages in this decision's chat, whichever version the user's words before them were typed on. */
  private agentMessages(addr: string, artifact: Artifact): number {
    const here = this.artifacts.filter((row) => row.addr === addr && row.artifact.terminalId === artifact.terminalId).map((row) => row.artifact);
    const versions = here.filter((each) => each.file === artifact.file && each.ask).map((each) => each.id);
    return here.filter((each) => each.question && versions.some((id) => each.questionId === `chat-${id}` || each.questionId.startsWith(`reply-${id}-`))).length;
  }

  /** What the agent said last to the words the user typed on this decision. */
  private lastReply(addr: string, artifact: Artifact): string {
    if (!artifact.answer) return '';
    const here = this.artifacts.filter((row) => row.addr === addr && row.artifact.terminalId === artifact.terminalId).map((row) => row.artifact)
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    const head = here.findLast((each) => each.questionId === `chat-${artifact.id}`)?.answerHead ?? '';
    // The listing holds a long one's first bytes only: never shown cut, it is whole in the report's chat.
    return Buffer.byteLength(head) < 500 ? head : 'The answer is long: reload this page to read it in the chat.';
  }

  /**
   * A decision report's "Chat about it", oldest first, from the report's first
   * version on: each version's answer (the user's), and each question the user
   * asked in its terminal meanwhile with the agent's reply, whole
   * (from the stop hook). `pending`: it still waits for a pick.
   */
  async reportChat(checkout: string, id: string, key: string): Promise<ReportChat> {
    const { addr, artifact, terminated } = this.askedReport(checkout, id, key);
    // This checkout's artifacts, picked out once: testing each one against every artifact made a page's state cost seconds.
    const here = this.artifacts.filter((row) => row.addr === addr).map((row) => row.artifact);
    const versions = here.filter((each) => each.terminalId === artifact.terminalId && each.file === artifact.file);
    // Where the chat starts: its first version, or where `report ask` started it over (chatSince: its earlier lines were about another decision).
    // chatSince in whole seconds, as `created` is: one written with milliseconds came after its own version (2026-12-16).
    const first = Math.max(Math.min(...versions.map((each) => Date.parse(each.created))), artifact.chatSince ? Math.floor(Date.parse(artifact.chatSince) / 1000) * 1000 : 0);
    // Every version's answer, this one's included.
    const answers = versions.filter((each) => each.version <= artifact.version && each.answer && Date.parse(each.created) >= first
      && (!artifact.ask?.thread || each.ask?.thread === artifact.ask.thread))
      .map((each) => ({
        who: 'user' as const, text: each.answer, at: Date.parse(each.created), id: each.id,
        // A new version of the decision answers them too.
        pending: !terminated && each.version === artifact.versions && each.chatQuestion && !here.some(answer => answer.terminalId === artifact.terminalId && answer.questionId === `chat-${each.id}`),
      }));
    // What the user added while the agent had not answered yet.
    const more = (await artifactReplies(addr, answers.map((each) => each.id))).map((post) => (
      { who: 'user' as const, text: post.text, at: post.at, id: post.id, pending: this.awaitsReply(addr, artifact, terminated) && post.id.startsWith(`reply-${artifact.id}-`) }));
    // Only the answers to words typed on THIS report: the terminal's answers to anything else since its first version
    // bled into its chat (2026-12-16: a note on one report showed on the next). The question is those words, or a part
    // of them (the stop hook lists each question in them, in the user's words).
    // Written after those words: a note may quote an older question, whose answer came before it.
    const typedHere = answers.map((said) => ({ text: flat(said.text), at: said.at }));
    const asked = here
      .filter((each) => each.question && each.terminalId === artifact.terminalId && Date.parse(each.created) >= first
        && (each.questionId ? (answers.some(post => each.questionId === `chat-${post.id}`) || more.some((post) => each.questionId === post.id))
          : typedHere.some((typed) => typed.text.includes(flat(each.question!)) && Date.parse(each.created) >= typed.at)))
      .sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
    const replies = (await Promise.all(asked.map(async (each, n) => {
      // An answer stands right after its question: the decision asked again with it can be of the same second.
      const said = answers.find((post) => each.questionId === `chat-${post.id}`);
      const added = more.find((post) => each.questionId === post.id);
      // One answer to all that was said until then stands after the last of it.
      const last = said && more.findLast((post) => post.id.startsWith(`reply-${said.id}-`) && post.at <= Date.parse(each.created));
      const at = added?.at ?? last?.at ?? said?.at ?? Date.parse(each.created);
      return [
        // Words typed on the page since the reply before are already there as that version's answer: the reply's
        // question repeats them, often in the agent's own spelling, so it is never compared word for word.
        ...(each.questionId || answers.some((said) => said.at <= at && (n === 0 || said.at > Date.parse(asked[n - 1]!.created)))
          ? [] : [{ who: 'user' as const, text: each.question, at }]),
        // The whole answer, as a question's dialog shows it: the listing carries only its first bytes (answerHead), which cut it mid-sentence here.
        { who: 'agent' as const, text: (await artifactFile(addr, each.id, each.open)).toString('utf8'), at, written: Date.parse(each.created) },
      ];
    }))).flat();
    return { decision: decisionOf(artifact), pending: this.askState(artifact, terminated) === 'pending', open: this.askState(artifact, terminated) === 'pending' || this.awaitsReply(addr, artifact, terminated), held: this.answersSoon(addr, artifact), posts: [...answers, ...more, ...replies].sort((a, b) => a.at - b.at) };
  }

  /**
   * A decision page that was answered waits for its checkout's next question:
   * `send` gets it once one is asked (at once, when one waits already). `own`:
   * only a new version of its own decision. The returned function stops the
   * wait (the page went away).
   */
  /**
   * A decision page's state, now and after every read of the artifacts that
   * changes it: the moment its agent stops waiting the page turns read-only.
   */
  /** Resolves once the artifacts were read since the start: before that, no decision report is known. */
  artifactsReady(): Promise<void> {
    return this.firstArtifactsRead;
  }

  watchPickState(checkout: string, id: string, key: string, send: (state: PickState) => void): () => void {
    const state = this.pickState(checkout, id, key);
    const watcher = { checkout, id, key, sent: JSON.stringify(state), send };
    send(state);
    this.stateWatchers.add(watcher);
    return () => this.stateWatchers.delete(watcher);
  }

  /** A decision in all its versions; any other artifact, itself. Only of the same question: one asked anew under its report's name is another decision. */
  private versionsOf(addr: string, artifact: Artifact): Artifact[] {
    return artifact.ask ? this.artifacts.filter((each) => each.addr === addr && each.artifact.ask && each.artifact.terminalId === artifact.terminalId
      && each.artifact.file === artifact.file && decisionOf(each.artifact) === decisionOf(artifact)).map((each) => each.artifact) : [artifact];
  }

  /** The newest version of the decision `id` is one of, or null when it is that one, or no decision. */
  newerVersion(addr: string, id: string): string | null {
    const old = this.artifacts.find((each) => each.addr === addr && each.artifact.id === id)?.artifact;
    const newest = old && this.versionsOf(addr, old).reduce((a, b) => (b.version > a.version ? b : a));
    return newest && newest.id !== id ? newest.id : null;
  }

  /** Where `path` of the artifact `id` is read from: its kept copy, once a newer version of the report lies in the folder it came from. */
  keptCopy(addr: string, id: string, path: string): string {
    const artifact = this.artifacts.find((each) => each.addr === addr && each.artifact.id === id)?.artifact;
    return artifact && artifact.version < artifact.versions && path === 'dir/report.html' ? `file/${artifact.file}` : path;
  }

  private tellStateWatchers(): void {
    for (const watcher of this.stateWatchers) {
      // Its report was deleted, or its machine is gone for now: the other pages are told all the same.
      const addr = this.addrIfHere(watcher.checkout);
      if (!addr || !this.artifacts.some((row) => row.addr === addr && row.artifact.id === watcher.id)) continue;
      const state = this.pickState(watcher.checkout, watcher.id, watcher.key);
      const json = JSON.stringify(state);
      if (json === watcher.sent) continue;
      watcher.sent = json;
      watcher.send(state);
    }
  }

  waitNextAsk(checkout: string, id: string, key: string, own: boolean, send: (next: NextAsk) => void): () => void {
    const { addr, artifact } = this.askedReport(checkout, id, key);
    const waiter = { addr, fits: (each: Artifact) => each.id !== id && (!own || decisionOf(each) === decisionOf(artifact)), send };
    const now = this.askedDecisions(addr).find(waiter.fits);
    if (now) { send(this.nextAsk(addr, now)); return () => {}; }
    this.askWaiters.add(waiter);
    return () => this.askWaiters.delete(waiter);
  }

  /** After a read of the artifacts: each waiting page whose checkout was asked something new gets it. */
  private tellAskWaiters(): void {
    for (const waiter of this.askWaiters) {
      const next = this.askedDecisions(waiter.addr).find(waiter.fits);
      if (!next) continue;
      this.askWaiters.delete(waiter);
      waiter.send(this.nextAsk(waiter.addr, next));
    }
  }

  private nextAsk(addr: string, artifact: Artifact): NextAsk {
    return { checkout: this.checkoutId(addr), id: artifact.id, open: artifact.open, question: artifact.ask?.question || artifact.title, where: folderOf(addr) };
  }

  /**
   * Next on a decision page: the oldest decision waiting in ANOTHER checkout,
   * the checkouts the user touched last first (docs/overhaul-spec.md, part 6). Null when none waits.
   */
  nextDecision(checkout: string, id: string, key: string): NextAsk | null {
    return this.nextDecisionFrom(this.askedReport(checkout, id, key).addr);
  }

  /** Its machine did not answer the last walk: a decision there cannot be opened. */
  private isAway(addr: string): boolean {
    return !!this.remotes.get(parseCloneAddr(addr).host ?? '')?.error;
  }

  /** The decisions that wait for a pick, but for `id` of the checkout at `addr`: its own checkout's, and those of the projects I am told about, as in Pending Decisions. */
  private otherAsks(addr: string, id: string): OtherAsk[] {
    const watched = (each: string): boolean => { const repo = this.checkoutOf(each)?.repo; return !repo || this.focus.watches(repo); };
    // What the artifact alone tells comes first: every open decision page asks this at every read, and there are thousands of artifacts.
    return this.artifacts.filter(({ addr: at, artifact }) => artifact.ask && this.askState(artifact, false) === 'pending' && !(at === addr && artifact.id === id)
      && this.connected(at) && (at === addr || (!this.isAway(at) && watched(at))))
      .map((row) => this.grouped(row)).filter((row) => row.pending)
      .map((row) => ({ ...this.nextAsk(row.addr, row.artifact), where: this.checkoutOf(row.addr)?._checkoutDisplayPath ?? folderOf(row.addr), terminal: row.group, problem: row.artifact.ask?.problem ?? '', here: row.addr === addr }))
      .sort((a, b) => Number(b.here) - Number(a.here) || a.id.localeCompare(b.id));
  }

  private nextDecisionFrom(addr: string): NextAsk | null {
    const others = [...new Set(this.artifacts.map((row) => row.addr))].filter((each) => each !== addr && !this.isAway(each))
      .sort((a, b) => (this.touchedAt.get(b) ?? 0) - (this.touchedAt.get(a) ?? 0));
    for (const other of others) {
      const first = this.askedDecisions(other)[0];
      if (first) return this.nextAsk(other, first);
    }
    return null;
  }

  /** Whether the agent of an answered decision still owes its user an answer to their words, or said only that it is on it. */
  private awaitsReply(addr: string, artifact: Artifact, terminated: boolean): boolean {
    return !!artifact.answer && artifact.chatQuestion && !terminated && artifact.version === artifact.versions
      && (this.lastReply(addr, artifact).startsWith('On it:') || !this.artifacts.some((row) => row.addr === addr && row.artifact.terminalId === artifact.terminalId && row.artifact.questionId === `chat-${artifact.id}`));
  }

  /** Words typed in a decision's chat: its answer while it waits for one, more words to its agent while that one has not answered. */
  async say(checkout: string, id: string, key: string, words: string, files: ChatFile[]): Promise<void> {
    const { addr, artifact } = this.askedReport(checkout, id, key);
    const late: LateWords = { addr, terminalId: artifact.terminalId, title: artifact.title, report: [checkout, id, key], words, files, at: Date.now(), tries: 1, refused: '' };
    // Earlier words still wait for the machine: these come after them.
    if (this.late.of(addr, id).length) { this.late.add(late); this.tellStateWatchers(); return; }
    await this.sayNow(late).catch((err: Error) => {
      if (parseCloneAddr(addr).host === null || !notReached(err)) throw err;
      this.late.add(late);
      this.tellStateWatchers();
    });
  }

  /** `host` was just read: what was typed for it while it was away, in the order it was typed. Away again: the rest waits on. */
  private async sayLate(host: string): Promise<void> {
    for (const late of this.late.on(host)) {
      if (!this.late.on(host).includes(late)) continue;
      const err = await this.sayNow(late, true).then(() => null, (failed: Error) => failed);
      if (err && notReached(err)) return;
      if (err) { console.error(`the words on "${late.title}" could not be sent to ${host}:`, err.message); this.late.refuse(late, err.message.split('\n')[0]!); } else this.late.said(late);
      this.tellStateWatchers();
    }
  }

  /** What the pages say was not sent: words whose machine is away, and answers their agent has not got. */
  unsent(): UnsentAnswer[] {
    return [...this.late.lines(), ...this.outbox.unsent()];
  }

  /** The user closed the line of an answer that was not sent. */
  dismissUnsent(id: string): void {
    this.late.dismiss(id);
    this.outbox.dismiss(id);
    this.tellStateWatchers();
  }

  /** The words on a decision that wait for its machine, and that machine. */
  lateWords(checkout: string, id: string, key: string): LateChat {
    const { addr } = this.askedReport(checkout, id, key);
    return { machine: parseCloneAddr(addr).host ?? '', tries: this.late.of(addr, id)[0]?.tries ?? 0, words: this.late.of(addr, id).map(({ words, files }) => ({ text: words, files: files.length })) };
  }

  /** What the user typed, then the path of each file put in with it, once those are kept on the agent's machine: Markdown, which the agent and the chat both read. */
  private async withFiles(addr: string, id: string, words: string, files: ChatFile[]): Promise<string> {
    const links = await Promise.all(files.map(async (file) => {
      const path = await keepFile(addr, id, file);
      return `${CHAT_PICTURE.test(path) ? '!' : ''}[${file.name.replace(/[[\]\\]/g, '\\$&').replace(/\s+/g, ' ')}](${/[\s()]/.test(path) ? `<${path}>` : path})`;
    }));
    return [words, ...links].filter((part) => part.trim()).join('\n\n');
  }

  /** The files put in a decision's chat and not sent yet. */
  unsentFiles(checkout: string, id: string, key: string): ChatFile[] {
    return unsentFiles(decisionOf(this.askedReport(checkout, id, key).artifact));
  }

  keepUnsentFiles(checkout: string, id: string, key: string, files: ChatFile[]): void {
    keepUnsentFiles(decisionOf(this.askedReport(checkout, id, key).artifact), files);
  }

  /** `again`: they were tried before. */
  private async sayNow(late: LateWords, again = false): Promise<void> {
    const { report: [checkout, id, key], at } = late;
    const { addr, artifact, terminated } = this.askedReport(checkout, id, key);
    // Once its machine has the files, the words name them there: tried again, they are the same words.
    late.words = await this.withFiles(addr, id, late.words, late.files);
    late.files = [];
    const { words } = late;
    // The machine took them just before it went away, and the dashboard did not hear so: only the agent is still to be told.
    if (again && artifact.answer === words) { this.tellAgent(addr, artifact, `My answer on "${artifact.title}": ${words}`, `${id}/answer.told`); return; }
    if (!this.awaitsReply(addr, artifact, terminated)) { await this.pick(checkout, id, key, '', words); return; }
    await replyArtifact(addr, id, words, at);
    this.tellAgent(addr, artifact, `My reply on "${artifact.title}": ${words}`, `${id}/followups/${at}-*.told`);
    this.noteAnswer(addr, Date.now());
    this.noteActive(addr, 'artifact', id);
  }

  /**
   * The user picked on a decision report's page: `pick` is an option's letter
   * (with an optional note), or '' for words instead of a pick. The answer goes
   * to the agent waiting in `report ask`; a decision nobody waits on takes none.
   */
  async pick(checkout: string, id: string, key: string, pick: string, note: string): Promise<void> {
    const { addr, artifact, terminated } = this.askedReport(checkout, id, key);
    const state = this.askState(artifact, terminated);
    if (state !== 'pending') throw new Error(`This decision takes no pick: ${state === 'replaced' ? `version ${artifact.versions} replaced it` : state === 'ended' ? 'its terminal ended' : state === 'stopped' ? 'the agent stopped waiting for it' : 'it is answered'}.`);
    const option = artifact.ask!.options.find((each) => each.key === pick);
    if (pick && !option) throw new Error(`No option ${pick} in this decision.`);
    const words = note.trim() ? note : '';
    if (!option && !words) throw new Error('Pick an option or write something.');
    const text = option ? `${option.key}: ${option.name}${words ? ` — ${words}` : ''}` : words;
    const busy = await answerArtifact(addr, id, text, words);
    this.tellAgent(addr, artifact, `My answer on "${artifact.title}": ${text}`, `${id}/answer.told`);
    this.noteAnswer(addr, Date.now());
    // A pick is a touch of the checkout, like opening its artifact (the Decisions order, part 6).
    this.noteActive(addr, 'artifact', id);
    // Said on every page now, not after a read of every machine: the decision waits on its agent, no more on the user.
    this.answersGiven++;
    // On the row listed now: a read of the artifacts may have replaced it while the answer was saved, and the page got stuck on "Its terminal ended" (2026-12-25).
    Object.assign(this.askedReport(checkout, id, key).artifact, { answer: text, held: true, busy, waiting: false, chatQuestion: !!words });
    this.artifactsAt.set(addr, Date.now());
    this.holdChains();
    this.restateAt(addr);
    this.rescanArtifacts();
  }

  /**
   * What the user wrote or picked on the dashboard, typed into the terminal of the agent it is for. The page does not
   * wait for it. Where that is not safe yet (typeToAgent), it waits in the outbox: the user's words reach an agent in no
   * other way. `told` is the file the skill's hook leaves once the message was sent (outbox.ts). `My answer on "` and `My reply on "` start it: prompt-questions.ts knows them.
   */
  private tellAgent(addr: string, { terminalId, title }: Artifact, words: string, told: string): void {
    this.outbox.add({ addr, terminalId, title, words, told });
  }

  /** The row of the checkout at `addr`, judged; undefined while it has none. */
  private checkoutRow(addr: string): DashItem | undefined {
    return [...this.rows.values()].find((row) => row.ai && this.cloneFor(row, row.ai)?.path === addr);
  }

  /** Every row of the checkout at `addr` says its status again, on the open pages too. */
  private restateAt(addr: string): void {
    this.restateRowsAt(addr);
    // A status that turns red or green: a decision page's tab icon follows it.
    this.tellStateWatchers();
  }

  /** restateAt without telling the decision pages: a caller that restates many checkouts tells them once, after. */
  private restateRowsAt(addr: string): void {
    this.restatedAt.set(addr, Date.now());
    for (const row of this.rows.values()) if (row.ai && this.cloneFor(row, row.ai)?.path === addr) this.restate(row);
  }

  /** A machine's terminals from one look: its tmux sessions, by the state of their checkout. */
  private countTerminals(host: string | null, present: Map<string, { session: string }[]>): HostLoad['terminals'] {
    const counts = { active: 0, frozen: 0, total: 0 };
    for (const [path, panes] of present) {
      const sessions = new Set(panes.map((pane) => pane.session)).size;
      counts.total += sessions;
      if (this.activity.state(cloneAddr(host, path)) === 'active') counts.active += sessions;
      else counts.frozen += sessions;
    }
    return counts;
  }

  /** This machine's and each of `hosts`' terminals and load, for the dialogs that show a host. No command runs. */
  hostLoads(hosts: string[]): HostLoad[] {
    return [null, ...hosts].map((host) => ({
      host,
      terminals: this.terminalCounts.get(host) ?? { active: 0, frozen: 0, total: 0 },
      load: this.loads.get(host) ?? null,
    }));
  }

  /** The checkouts here and on each of `hosts` that have a terminal, by what their terminals are doing — the icon next to a row's tmux button. */
  terminalActivity(hosts: string[]): TerminalActivities {
    const states = this.activity.states().filter(([addr]) => { const { host } = parseCloneAddr(addr); return host === null || hosts.includes(host); });
    const of = (wanted: string): string[] => states.filter(([, state]) => state === wanted).map(([addr]) => addr);
    return { active: of('active'), frozen: of('frozen') };
  }

  /**
   * The terminals of the checkout at `addr` went to work, fell still, or have
   * been at work for another five minutes (TerminalActivity's report): the
   * in-depth judge runs again — the one status writer, with the one prompt
   * the user edits.
   *
   * And only when there is something to look at: with no new line on any
   * terminal it does not run at all.
   */
  private onActivity(addr: string): void {
    this.restateAt(addr);
    if (!DEEP_JUDGE) return;
    void newLines(addr, NEW_LINES_SHOWN).then((lines) => {
      if (!lines) return;
      // The news may rename its terminals: the AI's names follow the work, and keep while they fit.
      void renameAutoNamed(addr).then(() => this.lookAgain(addr)).catch((err: Error) => console.error(`terminal names of ${addr}:`, err.message));
    }).catch((err: Error) => console.error(`terminal names of ${addr}:`, err.message));
  }

  /**
   * The rows of a page — `period`'s pull requests and the checkouts of `hosts`
   * — whose in-depth status arrived after `since`: what a page that has been
   * open since then still shows the old words for.
   */
  restatedSince(since: number, period: PeriodValue, hosts: string[]): DashItem[] {
    const listed = this.lists ? this.sections(period).prs : [];
    return this.focused([...listed, ...this.checkoutRows(hosts)]).filter((row) => {
      if (!row.ai) return false;
      const addr = this.cloneFor(row, row.ai)?.path;
      return (this.deeps.get(deepSubject(row))?.landedAt ?? 0) > since || (addr !== undefined && (this.restatedAt.get(addr) ?? 0) > since);
    });
  }

  /**
   * The terminals of a checkout, for its dialog. `start` is a click on the
   * row's button: a checkout with none gets its first one, so the dialog opens
   * on a terminal and not on a "+" to press.
   */
  async terminals(clonePath: string, start: boolean): Promise<TerminalList> {
    const addr = this.cloneAddr(clonePath);
    const install = await installCommand(addr);
    if (install) return { sessions: [], install: { command: install, dashboard: this.machine } };
    let sessions = await terminalsOf(addr);
    if (start && !sessions.length) {
      await createSession(addr);
      sessions = await terminalsOf(addr);
    }
    await this.noteTerminals(addr, sessions.length > 0);
    // The names the artifacts are grouped under, read now: the titles below are taken from the same place.
    await this.lookAgain(addr);
    const names = this.terminalNames(addr);
    return { sessions: sessions.map((session) => ({ ...session, name: names[session.id] ?? session.name })), install: null };
  }

  /**
   * Each terminal's name, by tmux session id, as the last look at the checkout
   * at `addr` saw it: the ONE source of a terminal's name, for its title and
   * for the group its artifacts are listed under, so the two never disagree.
   */
  terminalNames(addr: string): Record<string, string> {
    return Object.fromEntries((this.present.get(addr) ?? []).map((terminal) => [terminal.id, terminal.session]));
  }

  /** Who is in the terminals of the checkout at `addr`, looked at now rather than at the next round: after a rename. */
  private async lookAgain(addr: string): Promise<void> {
    const { host, path } = parseCloneAddr(addr);
    await this.notePresent(addr, (await screens(host, [path])).present.get(path) ?? []);
  }

  /** Every artifact here and on each of `hosts`, newest first — the Artifacts tab. */
  /**
   * The host name the terminals page of the checkout at `addr` is opened at:
   * `<machine>_<path in its home>.localhost` (`mac_3-popmenu_control.localhost`),
   * which reaches this machine like localhost. Each checkout its own, so its
   * tabs have their own six connections. Null for a checkout not listed.
   */
  terminalsHostOf(addr: string): string | null {
    const shown = this.checkoutOf(addr)?._checkoutDisplayPath;
    if (!shown) return null;
    const [machine = '', path = ''] = shown.split(/:(.*)/);
    const label = `${machine}_${path.replace(/^~?\//, '')}`.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 63);
    return label ? `${label}.localhost` : null;
  }

  /** The user's question an artifact of a checkout answers; '' for any other artifact, or one no longer listed. */
  /** A task on the list of a checkout's terminal, by its text and when it was asked: the list has no ids of its own. */
  taskOf(addr: string, terminal: string, task: string, asked: string): ArtifactRow {
    const row = this.unanswered.find((each) => each.addr === addr && each.artifact.terminalId === terminal && each.artifact.task !== undefined && each.artifact.question === task && each.artifact.created === asked);
    if (!row) throw new Error(`The task "${task}" is not on the list any more. Reload the page.`);
    return this.grouped(row);
  }

  /**
   * A question the user asked, as a thread: every answer its terminal gave it
   * (each a version, in Markdown) and the user's replies between them, oldest
   * first. The row is the newest answer's, the one a reply goes into; the
   * question's own, and no posts, while it waits for its first answer.
   */
  async threadOf(addr: string, id: string): Promise<QuestionThread> {
    const found = this.threadRow(addr, id);
    if (!found) throw new Error(`No question ${id} in ${addr}. Reload the page.`);
    const asked = found.artifact;
    if (asked.unanswered) return { row: this.grouped(found), posts: [] };
    const versions = this.answersTo(addr, asked);
    const answers = await Promise.all(versions.map(async (each) => ({ who: 'agent' as const, at: Date.parse(each.created), text: (await artifactFile(addr, each.id, each.open)).toString('utf8') })));
    const row = this.artifactOf(addr, versions.at(-1)!.id);
    const answered = new Set(versions.map(each => each.questionId));
    const replies = (await artifactReplies(addr, versions.map(each => each.id))).map(({ id, at, text, legacy }) => ({
      who: 'user' as const, at, text, id,
      pending: !row.terminated && !answered.has(id)
        && !(legacy && versions.some(each => !each.questionId && Date.parse(each.created) > at)),
    }));
    return { row, posts: [...answers, ...replies].sort((a, b) => a.at - b.at) };
  }

  /** The row of a thread, by an answer's id or by the question's own, which its page was opened with before there was an answer. */
  private threadRow(addr: string, id: string): Omit<ArtifactRow, 'group' | 'terminated' | 'pending'> | undefined {
    return this.artifacts.find((each) => each.addr === addr && !!each.artifact.question && (each.artifact.id === id || each.artifact.questionId === id))
      ?? this.unanswered.find((each) => each.addr === addr && each.artifact.id === id && each.artifact.task === undefined);
  }

  /** What the terminal that answers a thread writes, as it writes it, until the returned function is called. */
  followThread(addr: string, id: string, onText: (writing: Writing) => void): () => void {
    return followWriting(addr, this.threadRow(addr, id)!.artifact.terminalId, onText);
  }

  /** A thread with the answer its agent is writing right now, when it is one the thread waits for. */
  withWriting(thread: QuestionThread, writing: Writing | null): QuestionThread {
    const { artifact } = thread.row;
    return writing && ((artifact.unanswered && artifact.id === writing.question) || thread.posts.some((post) => post.pending && post.id === writing.question))
      ? { ...thread, posts: [...thread.posts, { who: 'agent', at: Date.now(), text: writing.text }] } : thread;
  }

  /** Every answer to the question that `asked` answers, oldest first. */
  private answersTo(addr: string, asked: Artifact): Artifact[] {
    return this.artifacts.filter((row) => row.addr === addr && row.artifact.question === asked.question && row.artifact.terminalId === asked.terminalId)
      .map((row) => row.artifact).sort((a, b) => a.created.localeCompare(b.created));
  }

  /** Changes when a thread has a new answer, or its terminal ended: what an open thread that waits is drawn again on. Null before its machine was read. */
  threadMark(addr: string, id: string): string | null {
    const row = this.threadRow(addr, id);
    return row ? `${this.answersTo(addr, row.artifact).map((each) => each.id).join(' ')} ${this.grouped(row).terminated}` : null;
  }

  /**
   * The user's reply in a question's thread, kept with its newest answer,
   * and typed to the agent that answered.
   */
  async replyTo(addr: string, id: string, typed: string, files: ChatFile[]): Promise<QuestionThread> {
    if (!typed.trim() && !files.length) throw new Error('An empty reply.');
    const { row } = await this.threadOf(addr, id);
    if (row.terminated) throw new Error('This question’s terminal has ended.');
    const at = Date.now();
    const text = await this.withFiles(addr, row.artifact.id, typed, files);
    await replyArtifact(addr, row.artifact.id, text, at);
    this.tellAgent(addr, row.artifact, `My reply on "${row.artifact.question}": ${text}`, `${row.artifact.id}/followups/${at}-*.told`);
    // Waiting on the agent from now: the Questions column says so on every page, before the next read lists the mark.
    this.artifacts = this.artifacts.map((each) => (each.addr === addr && each.artifact.id === row.artifact.id ? { ...each, artifact: { ...each.artifact, replied: true } } : each));
    this.artifactsAt.set(addr, Date.now());
    return this.threadOf(addr, row.artifact.id);
  }

  /** One artifact of a checkout, as the walks last read it. */
  artifactOf(addr: string, id: string): ArtifactRow {
    const row = this.artifacts.find((each) => each.addr === addr && each.artifact.id === id);
    if (!row) throw new Error(`No artifact ${id} in ${addr}. Reload the page.`);
    return this.grouped(row);
  }

  /**
   * An artifact with the terminal it came from, as the Artifacts column heads
   * its group: the session's name now — it may have been renamed since — or,
   * once a look at its machine made after the artifact was attached found it
   * no more, the name it had and "terminated". A terminal started since the
   * last look is not ended. A session is told by its key, not its name or id:
   * tmux reuses both.
   */
  private grouped(row: Omit<ArtifactRow, 'group' | 'terminated' | 'pending'>): ArtifactRow {
    const { group, terminated } = this.terminalOf(row);
    const pending = !!row.artifact.ask && this.askState(row.artifact, terminated) === 'pending';
    // A decision blocks its agent while it waits; made or abandoned, it is history: under "older".
    return { ...row, fresh: pending || (!row.artifact.ask && row.fresh), group, terminated, pending };
  }

  private terminalOf({ addr, artifact }: Omit<ArtifactRow, 'group' | 'terminated' | 'pending'>): { group: string; terminated: boolean } {
    if (!artifact.terminalId) return { group: 'outside tmux', terminated: false };
    const { host } = parseCloneAddr(addr);
    const live = [...this.present].filter(([one]) => parseCloneAddr(one).host === host).flatMap(([, terminals]) => terminals)
      .find((terminal) => terminal.key === artifact.terminalId);
    if (live) return { group: live.session, terminated: false };
    return { group: artifact.terminal, terminated: (this.presentLooked.get(host) ?? 0) > Date.parse(artifact.created) };
  }

  /** The user pressed the cross on an artifact: it leaves every page now, and stays out of every later read — an answer moves under "older questions" instead. */
  async hideArtifact(addr: string, id: string): Promise<void> {
    this.requireConnected(addr);
    const { artifact } = this.artifactOf(addr, id);
    const key = chainKey(addr, artifact);
    const next = this.chainShown(key)?.id === id ? this.queues.get(key)?.artifacts[0] : undefined;
    // A decision leaves with its earlier versions: listed once, the one before it would come back in its place.
    const ids = this.versionsOf(addr, artifact).map((each) => each.id);
    await hideArtifactFile(addr, ids);
    // Closed unanswered: no pick can have changed the decision queued behind it, so that one is shown.
    if (next) await showQueued(addr, next.id);
    // A hidden answer stays, under "older questions" (as the next read lists it); anything else leaves.
    this.artifacts = this.artifacts.flatMap((each) => (each.addr !== addr || !ids.includes(each.artifact.id) ? [each]
      : each.artifact.question ? [{ ...each, fresh: false, artifact: { ...each.artifact, hidden: true } }] : []));
    this.artifactsAt.set(addr, Date.now());
  }

  /** "clear all" on an ended terminal: every artifact it attached in the checkout at `addr`, answers and tasks included, is cleared away. */
  async hideTerminalArtifacts(addr: string, terminalId: string): Promise<void> {
    this.requireConnected(addr);
    const its = (each: { addr: string; artifact: Artifact }): boolean => each.addr === addr && each.artifact.terminalId === terminalId;
    const ids = new Set(this.artifacts.filter(its).map((each) => each.artifact.id));
    if (!ids.size && !this.unanswered.some(its)) throw new Error(`No artifacts of that terminal in ${addr}. Reload the page.`);
    // All of them in one command, then off the list in one step: nothing reads the list in between.
    await clearArtifactFiles(addr, terminalId, [...ids]);
    this.artifacts = this.artifacts.filter((each) => each.addr !== addr || !ids.has(each.artifact.id));
    this.unanswered = this.unanswered.filter((each) => !its(each));
    this.artifactsAt.set(addr, Date.now());
  }

  /** By clone address: why the terminal last resumed there came back without its Claude session, until its page has said so. */
  private resumeFailures = new Map<string, string>();

  /** That reason, once: for the terminals page opened after the resume. */
  takeResumeFailure(addr: string): string {
    const failure = this.resumeFailures.get(addr) ?? '';
    this.resumeFailures.delete(addr);
    return failure;
  }

  /**
   * An ended terminal of the checkout at `addr`, opened again: a new terminal with its name, on its Claude session, and everything
   * the old one left is the new one's (moveTerminal). Pressed twice, it is one terminal. A session that is not known, or whose
   * conversation is gone, is said on the page; the terminal comes back all the same, for its artifacts and questions (the user, 2026-12-26).
   * One agent may have ended several times, each time leaving another terminal of its name (conflict-check, 2026-12-26): they come
   * back together, but for one that ran another conversation.
   */
  resumeTerminal(addr: string, terminalId: string): Promise<void> {
    this.requireConnected(addr);
    return coalesce(this.loading, `resume ${addr} ${terminalId}`, async () => {
      const rows = [...this.artifacts, ...this.unanswered].filter((each) => each.addr === addr);
      const left = rows.find((each) => each.artifact.terminalId === terminalId);
      if (!left) throw new Error('Nothing of that terminal is left here. It may be resumed already: reload the page.');
      const { group, terminated } = this.terminalOf(left);
      if (!terminated) throw new Error(`Terminal ${group} is still open.`);
      const namesakes = [...new Set(rows.filter((each) => { const its = this.terminalOf(each); return its.terminated && its.group === group; }).map((each) => each.artifact.terminalId))].filter((id) => id !== terminalId);
      const sessions = await Promise.all([terminalId, ...namesakes].map(async (id) => ({ id, session: await claudeSession(addr, id) })));
      const claude = sessions.find(({ session }) => session)?.session ?? null;
      const name = claude?.name || group;
      const key = await createSession(addr);
      // Before Claude starts: its hooks find the terminal's own questions and decisions from the first one on.
      // The one pressed goes last: where only one of them can have its say, it is that one.
      for (const { id, session } of sessions.toReversed()) if (!session || session.id === claude!.id) await moveTerminal(addr, id, key);
      await reopenAs(addr, key, name, claude);
      if (!claude?.transcript) {
        this.resumeFailures.set(addr, `Could not resume the Claude session of ${name}: ${claude ? `its conversation ${claude.id} is no longer on ${this.nameOf(parseCloneAddr(addr).host)}` : 'which session it ran was never written down'}. `
          + 'The terminal is open again with its artifacts and questions. To pick the conversation yourself, run claude --resume in it.');
      }
      await this.noteTerminals(addr, true);
      await this.lookAgain(addr);
      await cameBack(addr, { key, name });
      await this.scanArtifacts();
      this.artifactsAt.set(addr, Date.now());
    });
  }

  /** The machines of these clone addresses, each once, in their order: ssh alias (null: this machine) and name. */
  machinesOf(addrs: string[]): { host: string | null; name: string }[] {
    return [...new Set(addrs.map((addr) => parseCloneAddr(addr).host))].map((host) => ({ host, name: this.nameOf(host) }));
  }

  /** The name of the machine an address's host is (null: this one). A host not walked yet goes by its alias. */
  nameOf(host: string | null): string {
    return host === null ? this.machine : this.remotes.get(host)?.name || host;
  }

  /** A clone address as every dashboard names it: `<machine>:<path>` (shared/types.ts checkoutId). */
  checkoutId(addr: string): string {
    return checkoutId(addr, (host) => this.nameOf(host));
  }

  /**
   * A connected machine this dashboard can run commands on: named by a walk,
   * and not failing to reach over ssh. A walk that failed while ssh still
   * answers (a find that timed out) does not count: a main whose display's
   * walk failed once would drop that display's link.
   */
  private runsOn(remote: Remote): boolean {
    return !!remote.name && reachOf(remote.host)?.ok !== false;
  }

  /** The names of the connected machines this dashboard can run commands on (runsOn). */
  connectedNames(): string[] {
    return [...this.remotes.values()].filter((remote) => this.runsOn(remote)).map((remote) => remote.name);
  }

  /** The ssh alias of the connected machine named `name`, or null. */
  aliasOfMachine(name: string): string | null {
    return [...this.remotes.values()].find((remote) => remote.name === name && this.runsOn(remote))?.host ?? null;
  }

  /** Where a clone address is, as every dashboard shows it: `<machine>:~/path`. */
  shownOf(addr: string): string {
    const { host, path } = parseCloneAddr(addr);
    return shownPath(this.nameOf(host), host === null ? homedir() : this.remotes.get(host)?.home ?? '', path);
  }

  /** The clone address on THIS dashboard of a checkout id another one may have made: through the host of that name. */
  addrOf(id: string): string {
    const addr = this.addrIfHere(id);
    if (!addr) throw new Error(`No connected ssh host is the machine "${parseCheckoutId(id).name}" (from ${id}). Connect it from the ssh button on the Checkouts tab.`);
    return addr;
  }

  /** addrOf, or null while no connected machine has that name. */
  private addrIfHere(id: string): string | null {
    const { name, path } = parseCheckoutId(id);
    if (name === this.machine) return path;
    const remote = [...this.remotes.values()].find((each) => each.name === name);
    return remote ? cloneAddr(remote.host, path) : null;
  }

  /** One checkout's row, as the Checkouts tab holds it. */
  checkoutOf(addr: string): DashItem | null {
    return [...this.rows.values()].find((row) => row.section === 'checkout' && row._checkoutPath === addr) ?? null;
  }

  /**
   * The artifacts of the checkout at `addr`, under the terminal each came from, by the same look the terminals' names come from.
   * `ended`: those of a terminal a look saw gone, and those attached outside tmux. One whose terminal no look has seen yet
   * (the first look after a restart is still to come) is in neither: the page gets it when that look lands.
   */
  terminalArtifacts(addr: string): TerminalArtifacts {
    const live = this.present.get(addr) ?? [];
    const byTerminal: Record<string, ArtifactRow[]> = Object.fromEntries(live.map((terminal) => [terminal.id, []]));
    const ended: ArtifactRow[] = [];
    for (const row of this.drawnRows().filter((each) => each.addr === addr)) {
      const terminal = live.find((each) => each.key === row.artifact.terminalId);
      if (terminal) byTerminal[terminal.id]!.push(row);
      else if (row.terminated || !row.artifact.terminalId) ended.push(row);
    }
    return { byTerminal, ended };
  }

  artifactRows(hosts: string[]): ArtifactRow[] {
    return this.drawnRows().filter(({ addr }) => { const { host } = parseCloneAddr(addr); return host === null || hosts.includes(host); });
  }

  /** What the pages draw: the questions and the tasks in one list by time, newest first; a question nobody answered leaves with its terminal, a task stays (the user, 2026-12-24); then every other artifact, a decision once, as it was asked last (the user, 2026-12-26: no versions of decisions). */
  private drawnRows(): ArtifactRow[] {
    const waiting = this.unanswered.map((row) => this.grouped(row)).filter((row) => row.group && (!row.terminated || row.artifact.task !== undefined));
    const decision = ({ addr, artifact }: Pick<ArtifactRow, 'addr' | 'artifact'>) => `${addr}\n${artifact.terminalId}\n${artifact.file}\n${decisionOf(artifact)}`;
    const last = new Map<string, number>();
    for (const row of this.artifacts) if (row.artifact.ask) last.set(decision(row), Math.max(row.artifact.version, last.get(decision(row)) ?? 0));
    const rows = this.artifacts.filter((row) => !row.artifact.ask || row.artifact.version === last.get(decision(row))).map((row) => this.grouped(row));
    return [...[...waiting, ...rows.filter((row) => row.artifact.question)].sort((a, b) => b.artifact.created.localeCompare(a.artifact.created)), ...rows.filter((row) => !row.artifact.question)];
  }

  /** The clones the walks found — here, and on each of `hosts` — as dashboard rows. */
  checkoutRows(hosts: string[]): DashItem[] {
    const rows: DashItem[] = [];
    for (const index of [this.clones, ...this.walks(hosts).map((walk) => walk.index)]) for (const [repo, clones] of index) {
      for (const clone of clones) {
        const fresh: DashItem = {
          repo,
          title: '',
          html_url: '',
          number: 0,
          updated_at: new Date().toISOString(),
          section: 'checkout',
          days: 0,
          isIssue: false,
          _checkoutPath: clone.path,
          // Every checkout under its machine's name, this one's too: two dashboards draw the same row the same way.
          _checkoutDisplayPath: clone.shown,
          _checkoutBranch: clone.currentBranch,
          _checkoutLinked: clone.linked,
          _checkoutDirty: clone.dirty,
          _checkoutChangedFiles: clone.changedFiles.length,
          // No PR to look for: a default branch, a detached HEAD, or no GitHub repo at all.
          _checkoutNoPrLookup: isLocalOnly(repo) || !clone.currentBranch || DEFAULT_BRANCHES.includes(clone.currentBranch),
          _checkoutDivergeStatus: !clone.trackingHead ? 'no-remote' : clone.localHead === clone.trackingHead ? 'synced' : null,
          _lastEditAt: editAt(clone),
          _pluginChips: this.plugins.chips(clone.path),
        };
        const key = rowKey(fresh);
        const row = this.rows.get(key);
        // A checkout that switched branch is another PR's row: start over.
        // Otherwise only the working tree moved, and the PR the AI pass
        // discovered for it — title, number, state — is still right.
        if (!row || row._checkoutBranch !== fresh._checkoutBranch) {
          const saved = this.savedVerdicts[key];
          if (saved && saved.branch === fresh._checkoutBranch) Object.assign(fresh, saved.pr, { ai: saved.ai });
          this.rows.set(key, fresh);
          rows.push(fresh);
          continue;
        }
        Object.assign(row, {
          _checkoutDirty: fresh._checkoutDirty,
          _checkoutChangedFiles: fresh._checkoutChangedFiles,
          _checkoutDivergeStatus: fresh._checkoutDivergeStatus,
          _lastEditAt: fresh._lastEditAt,
          _pluginChips: fresh._pluginChips,
        });
        if (row._checkoutPRDiscovered) row.days = daysSince(row.updated_at);
        dropStaleVerdict(row);
        rows.push(row);
      }
    }
    rows.sort((a, b) => a.repo.localeCompare(b.repo) || a._checkoutPath!.localeCompare(b._checkoutPath!));
    return rows;
  }

  /**
   * Walk the clones again, coalesced. Not an optimisation — it is what makes the
   * repo picker usable under load: the walk spawns one `git status` per clone,
   * every picker click asks for one, and an A/B suite opening the picker on both
   * sides at once turned 32 spawns into hundreds and the dialog into a timeout.
   */
  /** Every checkout, here and on the hosts, looked for again: where no watch says which of them changed. */
  private rescanClones(): Promise<void> {
    return coalesce(this.loading, 'clones', () => Promise.all([buildCloneIndex(), this.walkRemotes()]).then(([clones]) => { this.takeClones(clones); return this.scanArtifacts().then(() => this.scanTerminals()); }));
  }

  row(key: string): DashItem | undefined {
    return this.rows.get(key);
  }

  /** Judge a row, once at a time: a sweep and a page asking for the same row share the one computation. */
  judge(item: DashItem): Promise<AiVerdict> {
    // judgeItem() rewrites a checkout row's html_url when it finds the PR, so the key is taken before it runs.
    const key = rowKey(item);
    return coalesce(this.judging, key, () => judgeItem(item, { login: this.username, teams: this.teams }, (url) => this.listedPr(url)).then(
      (ai) => {
        item.ai = { ...ai, pushed: this.pushedOf(item, ai) }; delete item.aiFailed; delete item.aiError;
        this.judgedAt.set(key, Date.now());
        this.saveVerdicts();
        if (item.html_url && ai.branch && item.section !== 'checkout') item._lastEditAt = editAt(this.cloneOn(item.repo, ai.branch));
        this.fillClones();
        this.deepen(item, item.ai); this.restate(item); return item.ai;
      },
      (err: unknown) => { item.aiFailed = true; item.aiError = err instanceof Error ? err.message : String(err); throw err; },
    ));
  }

  /** The row a PR has among my own PRs or the ones my review was asked for. */
  private listedPr(url: string): DashItem | undefined {
    return [...this.rows.values()].find((row) => row.html_url === url && (row.section === 'mine' || row.section === 'review'));
  }

  /** Write the verdicts down a few seconds after the last one landed: a sweep lands dozens in a row. */
  private saveVerdicts(): void {
    this.verdictsDue ??= setTimeout(() => {
      this.verdictsDue = null;
      const kept = Object.entries(this.savedVerdicts).filter(([, saved]) => Date.now() - saved.ai.at < VERDICT_KEEP_MS);
      const now = [...this.rows].filter(([, row]) => row.ai).map(([key, row]): [string, SavedVerdict] => [key, row.section === 'checkout'
        ? { format: VERDICT_FORMAT, ai: { ...row.ai!, judging: undefined }, branch: row._checkoutBranch, pr: Object.fromEntries(DISCOVERED.map((field) => [field, row[field]])) }
        : { format: VERDICT_FORMAT, ai: { ...row.ai!, judging: undefined } }]);
      this.savedVerdicts = Object.fromEntries([...kept, ...now]);
      writeJson(SAVED_VERDICTS, this.savedVerdicts);
    }, 3000);
    this.verdictsDue.unref();
  }

  /**
   * What others said on a listed row, from its verdict: the comments, reviews and
   * review comments, oldest first; my own is no news to me. Undefined for a row not
   * listed or not judged yet. What triage.ts compares with the time a thread was archived.
   */
  commentStamps(url: string): CommentStamp[] | undefined {
    for (const row of this.rows.values()) if (row.html_url === url && row.section !== 'checkout') return row.ai?.commentStamps.filter((said) => said.by !== this.username);
    return undefined;
  }

  /** A clone with `branch` checked out: on this machine if there is one, otherwise on an ssh host. */
  private cloneOn(repo: string, branch: string): Clone | undefined {
    const indexes = [this.clones, ...this.walks(this.allHosts).map((walk) => walk.index)];
    for (const index of indexes) {
      const clone = index.get(repo.toLowerCase())?.find((entry) => entry.currentBranch === branch);
      if (clone) return clone;
    }
    return undefined;
  }

  /** The checkout an in-depth judgement of `item` runs in: its PR's branch wherever that is checked out, or the checkout the row is. */
  private cloneFor(item: DashItem, ai: AiVerdict): Clone | undefined {
    if (item.html_url) return this.cloneOn(item.repo, ai.branch);
    const indexes = [this.clones, ...this.walks(this.allHosts).map((walk) => walk.index)];
    for (const index of indexes) {
      const clone = index.get(item.repo.toLowerCase())?.find((entry) => entry.path === item._checkoutPath);
      if (clone) return clone;
    }
    return undefined;
  }

  /**
   * A PR that is checked out somewhere gets a second, in-depth opinion: opus,
   * run inside that checkout (deep-judge.ts). It takes minutes, so the haiku
   * verdict lands first and this one replaces its status when it arrives.
   *
   * One per PR, not per row: the PR's own row and the checkout's row are the
   * same PR, and ask the same question.
   *
   * A checkout without a PR is judged too, one per checkout — a branch nobody
   * opened a PR for, a detached HEAD: the checkout is all there is to go on,
   * and "no PR" says nothing about what is in it. Not a clean main or master:
   * there is nothing in it to judge (cleanMain).
   */
  private deepen(item: DashItem, ai: AiVerdict): Promise<void> | undefined {
    const url = deepSubject(item);
    if (!DEEP_JUDGE || item.isIssue || !url || (item.html_url && !ai.branch)) return;
    const clone = this.cloneFor(item, ai);
    // A checkout with terminals gets its agents' stall checks, and nothing more (checkEndedTurns).
    if (!clone || this.withTerminals.has(clone.path)) return;
    if (cleanMain(item, clone)) return;
    const progress = this.progressOf(url);
    const review = this.isReview(url);
    const key = deepKey(item, ai, clone, progress.stamp, review);
    // A branch without a PR has no such moment — its row's date is the scan's — and comes after every PR.
    const changedAt = item.html_url ? item.updated_at : '';
    const known = this.deeps.get(url);
    if (known?.key === key && (known.state !== 'failed' || Date.now() - known.landedAt < DEEP_FAILURE_RETRY_MS)) {
      known.updatedAt = changedAt;
      // Still the answer shown: its cache entry is in use, and outlives cleanAiCache() for a restart to find.
      touchCacheEntry(key);
      if (known.state === 'ready') applyDeep(ai, known.verdict!, this.stepsLeft(url));
      return;
    }
    const deep: Deep = {
      key, clone: clone.path, repo: item.repo, number: item.number, title: item.title || ai.branch || '(detached)', url: item.html_url, updatedAt: changedAt,
      state: 'running', verdict: known?.verdict ?? null, landedAt: known?.landedAt ?? 0, detailFor: known?.detailFor ?? '',
    };
    this.deeps.set(url, deep);
    this.setJudging(clone.path, true);
    // Without a PR the haiku judge had nothing to say: the last in-depth answer stands until the new one.
    if (!item.html_url && deep.verdict) applyDeep(ai, deep.verdict, this.stepsLeft(url));
    const lane = this.deepTurn++ % DEEP_LANES;
    const asked = Date.now();
    return this.deepLanes[lane] = this.deepLanes[lane]!
      // The cooperation log since its last answer: what the agents did, their changes to the list among it.
      .then(() => deepJudge(url, key, ai, clone, this.username, progress, review, this.activityOf(clone.path), known?.verdict?.at ?? 0))
      .then(
        (verdict) => {
          // The judge keeps the list, with the verbs the agents use.
          // One given before (a restart takes it from the cache) changed the list then: what was done to the list since stands.
          // A list forgotten since, with its branch, has nothing to stand.
          if (verdict.at >= asked || !this.progress.knows(url)) for (const change of verdict.todo) this.applyTodo(url, change, 'judge', true);
          void writeTodoList(clone.path, this.listOf(url)).catch((err: Error) => console.error(`TODO list of ${clone.path}:`, err.message));
          deep.verdict = verdict;
          deep.detailFor = this.stepsLeft(url)[0]?.title ?? '';
          deep.state = 'ready';
          deep.landedAt = Date.now();
          // Superseded while it ran: the newer question's answer is the one to show.
          if (this.deeps.get(url) !== deep) return;
          this.setJudging(clone.path, false);
          for (const row of this.rows.values()) if (deepSubject(row) === url && row.ai) { applyDeep(row.ai, verdict, this.stepsLeft(url)); this.restate(row); }
        },
        (err: Error) => {
          deep.state = 'failed';
          deep.landedAt = Date.now();
          if (this.deeps.get(url) === deep) this.setJudging(clone.path, false);
          console.error(`in-depth judgement failed for ${item.repo}#${item.number}:`, err.message);
        },
      );
  }

  /** Whether `url` is a pull request my review was asked for: its TODO steps are then review steps (the `reviewSteps` prompt). */
  private isReview(url: string): boolean {
    for (const row of this.rows.values()) if (row.html_url === url && row.section === 'review') return true;
    return false;
  }

  /**
   * A subject's checklist: the items its prompt starts every checkout with
   * (`reviewSteps` for a PR my review was asked for, `nextSteps` otherwise),
   * then the ones added to it, by me or by the judge.
   */
  private checklist(subject: string): string[] {
    const defaults = defaultChecklist(prompts.fill(this.isReview(subject) ? 'reviewSteps' : 'nextSteps', { username: this.username }));
    const removed = new Set(this.progress.removed(subject));
    const renamed = this.progress.renamed(subject);
    const titled = (title: string): string => renamed[title] ?? title;
    const list = [...new Set(defaults.map(titled))];
    // An added item goes before the one it was added before, while that one is on the list; else at the end.
    for (const added of this.progress.added(subject)) {
      const title = titled(added);
      if (list.includes(title)) continue;
      const at = list.indexOf(titled(this.progress.before(subject, added)));
      list.splice(at < 0 ? list.length : at, 0, title);
    }
    return list.filter((title) => !removed.has(title));
  }

  /** The checklist with what is done, as the checkout's todo.md holds it. */
  private listOf(subject: string): { title: string; done: boolean }[] {
    const done = new Set(this.progress.done(subject).map((step) => step.title));
    return this.checklist(subject).map((title) => ({ title, done: done.has(title) }));
  }

  /**
   * One change to a subject's checklist, by the judge or an agent of the
   * checkout. `auto`: an AI's, shown "by AI", which the judge may reword or
   * remove like its own; false when an agent passed on my order (`todo
   * --user`), which makes the change mine. Ticking, rewording and removing take
   * an open item only; an add of an item the list has changes nothing but who
   * owns it. A change that names no open item is said in the console and dropped.
   */
  private applyTodo(subject: string, { verb, item, to }: TodoChange, by: string, auto: boolean): void {
    const done = new Set(this.progress.done(subject).map((step) => step.title));
    const open = this.checklist(subject).filter((title) => !done.has(title));
    if (verb === 'add') {
      if (!this.checklist(subject).includes(item) || (!auto && this.progress.addedBy(subject, item) === 'judge')) this.progress.add(subject, item, auto, open.includes(to) ? to : '');
      return;
    }
    if (!open.includes(item)) { console.error(`TODO ${verb} by ${by}: "${item}" is not an open item of ${subject}`); return; }
    // An item I added is mine: an AI may find it done, never take it off or reword it (on 2026-12-11 the judge removed six of them a minute after I added them).
    if (auto && verb !== 'done' && this.progress.addedBy(subject, item) === 'me') { console.log(`TODO ${verb} by ${by} refused: "${item}" was added by the user`); return; }
    if (verb === 'done') this.progress.markDone(subject, item, auto);
    else if (verb === 'remove') this.progress.remove(subject, item, auto);
    else if (to) this.progress.rename(subject, item, to, auto);
  }

  /**
   * Recheck eligibility after checkout activity settles. An unchanged review key
   * reuses the verdict. NEWS_MAX_WAIT_MS bounds the debounce.
   */
  private hasNews(addr: string): void {
    // A checkout with terminals has no judge to wait for: its stall check runs on its own clocks.
    if (this.withTerminals.has(addr)) return;
    if (DEEP_JUDGE) this.setJudging(addr, true);
    const due = this.newsDue.get(addr);
    if (due) clearTimeout(due.timer);
    const since = due?.since ?? Date.now();
    const timer = setTimeout(() => {
      this.newsDue.delete(addr);
      const row = [...this.rows.values()].find((candidate) => candidate.ai && this.cloneFor(candidate, candidate.ai)?.path === addr);
      // No run came of it (nothing to judge there): no newer status is on its way.
      if (!row || !this.deepen(row, row.ai!)) this.setJudging(addr, false);
    }, Math.min(NEWS_QUIET_MS, since + NEWS_MAX_WAIT_MS - Date.now()));
    this.newsDue.set(addr, { timer, since });
  }

  /** A newer status is on its way for the checkout at `addr`, or no longer: its rows' cells show it, on the open pages too. */
  private setJudging(addr: string, on: boolean): void {
    for (const row of this.rows.values()) if (row.ai && this.cloneFor(row, row.ai)?.path === addr) row.ai.judging = on;
    this.restatedAt.set(addr, Date.now());
  }

  /** The changes the agents of checkouts on one machine asked for (scripts/todo), taken in; each touched checkout's todo.md written again. */
  private takeAsked(host: string | null, asked: Map<string, AskedChange[]>): void {
    for (const [path, changes] of asked) {
      const addr = cloneAddr(host, path);
      const row = [...this.rows.values()].find((candidate) => candidate.ai && this.cloneFor(candidate, candidate.ai)?.path === addr);
      if (!row) { console.error(`TODO changes in ${addr}: no row of the dashboard is that checkout`); continue; }
      const subject = deepSubject(row);
      for (const change of changes) this.applyTodo(subject, change, change.by, !change.user);
      void writeTodoList(addr, this.listOf(subject)).catch((err: Error) => console.error(`TODO list of ${addr}:`, err.message));
      // Agent and judge edits leave the checklist stamp alone. A manual edit or refresh can request another review.
      this.hasNews(addr);
    }
  }

  /** The checklist items not finished, the one to take now first: it carries the judge's detail, while that is about it. */
  private stepsLeft(subject: string): NextStep[] {
    const done = new Set(this.progress.done(subject).map((step) => step.title));
    const deep = this.deeps.get(subject);
    return this.checklist(subject).filter((title) => !done.has(title))
      .map((title, at) => ({ title, detail: at === 0 && deep?.verdict && deep.detailFor === title ? deep.verdict.detail : '' }));
  }

  /** Where I am on a subject's checklist, as the judge is told it. */
  private progressOf(subject: string): Progress {
    const done = new Map(this.progress.done(subject).map((step) => [step.title, step.auto ? 'judge' as const : 'me' as const]));
    return { checklist: this.checklist(subject).map((title) => ({ title, done: done.get(title) ?? null, added: this.progress.addedBy(subject, title) })), stamp: this.progress.stamp(subject) };
  }

  /** I renamed an item of a subject's checklist in place: the list keeps its order, and the judge is asked again. */
  renameItem(subject: string, from: string, to: string): void {
    const title = to.trim();
    if (!title) throw new Error('The TODO item is empty.');
    const list = this.checklist(subject);
    if (!list.includes(from)) throw new Error(`"${from}" is not on that checklist. Reload the page.`);
    this.progress.rename(subject, from, title);
    this.redeepen(subject);
  }

  /** I took an item off a subject's checklist: it is gone from it, and the judge is asked again. */
  removeItem(subject: string, title: string): void {
    if (!this.checklist(subject).includes(title)) throw new Error(`"${title}" is not on that checklist. Reload the page.`);
    this.progress.remove(subject, title);
    this.redeepen(subject);
  }

  /** I added an item to a subject's checklist: it joins the end, and the judge is asked again, told about it. */
  addItem(subject: string, title: string): void {
    const item = title.trim();
    if (!item) throw new Error('The new TODO item is empty.');
    // The list is the saved one (TodoProgress), there before the judge has read the checkout, and for good where terminals keep the judge away.
    if (![...this.rows.values()].some((row) => deepSubject(row) === subject)) throw new Error('That checkout is gone. Reload the page.');
    this.progress.add(subject, item, false);
    this.redeepen(subject);
  }

  /** Ask the in-depth judge about `subject` again, if what it would be asked has changed. */
  private redeepen(subject: string): void {
    const row = [...this.rows.values()].find((candidate) => deepSubject(candidate) === subject && candidate.ai);
    if (row) this.deepen(row, row.ai!);
  }

  /**
   * I finished the step a TODO shows. It is ticked, the next one the judge
   * already named takes its place at once, and the judge is asked again —
   * told what is done — for what comes after.
   */
  finishStep(subject: string): void {
    const step = this.stepsLeft(subject)[0];
    if (!step) throw new Error('This TODO has no step to finish. Reload the page.');
    this.progress.markDone(subject, step.title, false);
    this.redeepen(subject);
  }

  /**
   * Look at every TODO again, now: the judge reads each checkout afresh, ticks
   * the steps it finds carried out, and names the next ones.
   */
  refreshTodos(): void {
    for (const subject of this.deeps.keys()) {
      this.progress.ask(subject);
      this.redeepen(subject);
    }
  }

  /**
   * The TODO panel: every PR the in-depth judge has been asked about, the most
   * recently changed first — each with the row of the checkout it was judged in.
   */
  /**
   * The TODO list: what waits on me, group by group in `order`, the newest
   * first in each. A thread in `hidden` (archived, or judged unimportant) is
   * no reply I owe. A PR is listed once, in the first group that claims it.
   *
   * A row checked out somewhere carries the in-depth judge's steps and draws
   * its checkout; any other draws its own row, whose status says what is up.
   * Checkouts the lists do not hold — a branch without a PR, a PR outside the
   * period — come with my own PRs, after them.
   *
   * A checkout in `hiddenCheckouts` (its checkoutId, hidden-checkouts.ts) is
   * not there for the list: never drawn, never offered as a place to check a
   * PR out to. A PR whose branch only a hidden checkout holds is a PR checked
   * out nowhere.
   */
  todos(period: PeriodValue, hidden: ReadonlySet<string>, order: readonly TodoGroup[], hiddenCheckouts: ReadonlySet<string>): Todo[] | null {
    // The lists are not read yet (just after a start): what waits on me is not known, which is not "nothing".
    if (!this.lists) return null;
    const shown = (addr: string) => !hiddenCheckouts.has(this.checkoutId(addr));
    // A checkout whose terminals are at work, and that I looked at lately: nothing to suggest there yet (waitsOnMe).
    const now = Date.now();
    const mine = (addr: string | undefined) => addr === undefined || this.waitsOnMe(addr, now);
    const checkouts = new Map(this.checkoutRows(this.allHosts).filter((row) => shown(row._checkoutPath ?? '')).map((row) => [row._checkoutPath, row]));
    const lists = this.sections(period);
    const inPrs = new Set(lists.prs.map((row) => row.html_url));
    const claims: Record<TodoGroup, DashItem[]> = {
      // The judge's "bad" also means "my comment was ignored": that waits on others.
      // So the last word must be someone else's — when it is mine, the ball is in their court.
      // A PR of the Pull requests tab waits on me as that, also when its talk was archived or judged unimportant.
      reply: lists.correspondence.filter((row) => !hidden.has(row.html_url) && !inPrs.has(row.html_url) && row.ai?.statusClass === 'bad' && this.othersSpokeLast(row.ai)),
      review: lists.prs.filter((row) => row.section === 'review'),
      mine: lists.prs.filter((row) => row.section === 'mine'),
    };
    // A comment waiting on me is about a PR or an issue: the TODO draws that PR's or issue's row, as its own tab does, when the tab has it.
    const tabRows = new Map([...lists.prs, ...lists.issues].map((row) => [row.html_url, row]));
    const seen = new Set<string>();
    const all: Todo[] = [];
    for (const group of order) {
      const todos: Todo[] = [];
      for (const row of claims[group].sort((a, b) => b.updated_at.localeCompare(a.updated_at))) {
        if (seen.has(row.html_url)) continue;
        seen.add(row.html_url);
        const deep = this.deeps.get(row.html_url);
        if (!mine(deep?.clone ?? (row.ai && this.cloneFor(row, row.ai)?.path))) continue;
        const checkout = deep && checkouts.get(deep.clone);
        todos.push(checkout ? this.deepTodo(group, row.html_url, deep, checkout) : this.rowTodo(group, row, tabRows.get(row.html_url) ?? row, shown));
      }
      // Within a group, what has a checkout comes first: its next steps are ready to take. The rest keeps its order (most recent first).
      all.push(...todos.filter((todo) => todo.state !== 'none'), ...todos.filter((todo) => todo.state === 'none'));
      // Checkouts the lists do not hold come after every listed PR: a branch without one is rarely what to do next.
      if (group === 'mine') all.push(...this.uncheckedTodos(seen, hidden, new Map([...checkouts].filter(([addr]) => mine(addr)))));
    }
    // A project unchecked in "focus on projects" waits on me no more here either, as on the dashboard and in Pending Decisions.
    return all.filter((todo) => this.focus.watches(todo.repo)).slice(0, TODO_MAX);
  }

  /**
   * A listed row nothing is judged in yet: its checkbox line is a checkout to
   * a free clone, a step done by hand, or `loading` while what it is is not
   * known — the row not judged yet, or its checkout's in-depth answer not read back.
   */
  private rowTodo(group: TodoGroup, row: DashItem, drawn: DashItem, shown: (addr: string) => boolean): Todo {
    const base = { group, subject: row.html_url, url: row.html_url, repo: row.repo, title: row.title, steps: [], row: drawn };
    const done = this.progress.done(row.html_url);
    const clone = row.ai && this.cloneFor(row, row.ai);
    const there = !!clone && shown(clone.path);
    if (!row.ai && !row.aiFailed) return { ...base, state: 'loading', done: [] };
    if (DEEP_JUDGE && !row.isIssue && there) {
      // A verdict read back after a restart asked the in-depth judge nothing yet: asked now (an answer already given comes from its cache).
      this.deepen(row, row.ai!);
      return { ...base, state: 'loading', done: [] };
    }
    // No AI could read it: the review is mine to do by hand, and the error says why.
    if (!row.ai) return { ...base, state: 'none', manual: MANUAL_REVIEW, failure: row.aiError ?? '(no message)', done: done.filter((step) => step.title === MANUAL_REVIEW) };
    // A PR checked out nowhere: to a free clone, where the in-depth judge then names the steps.
    const checkoutTo = group !== 'reply' && row.ai.branch ? this.freeClone(row.repo, shown) : null;
    if (checkoutTo) return { ...base, state: 'none', checkoutTo, done: [] };
    const last = row.ai.commentStamps.at(-1)?.by;
    const manual = group === 'reply' ? `Reply to ${last ? `@${last}` : 'the thread'}` : group === 'review' ? MANUAL_REVIEW : 'Follow up on GitHub';
    return { ...base, state: 'none', manual, done: done.filter((step) => step.title === manual) };
  }

  /** Checkouts the lists do not hold — a branch without a PR, a PR outside the period: with my own PRs, after them. */
  private uncheckedTodos(seen: ReadonlySet<string>, hidden: ReadonlySet<string>, checkouts: ReadonlyMap<string | undefined, DashItem>): Todo[] {
    return [...this.deeps.entries()]
      .filter(([subject, deep]) => !seen.has(subject) && !hidden.has(deep.url))
      .sort(([, a], [, b]) => b.updatedAt.localeCompare(a.updatedAt) || a.repo.localeCompare(b.repo) || a.number - b.number)
      // A checkout that is gone has no row, and nothing to do in it.
      .flatMap(([subject, deep]) => { const checkout = checkouts.get(deep.clone); return checkout ? [this.deepTodo('mine', subject, deep, checkout)] : []; });
  }

  /**
   * Where a review request could be checked out: a clone of `repo` nobody is
   * working in — nothing uncommitted, no terminal open — on the machine with
   * the fewest checkouts that have a terminal open. Among those, one on main or
   * master, then the one left longest. This machine wins a tie. A clone whose
   * path holds a piece of `ignore` (a Settings field) is never offered, and
   * neither is one `shown` says is hidden.
   */
  private freeClone(repo: string, shown: (addr: string) => boolean): { addr: string; host: string; path: string } | null {
    const places = [{ host: null as string | null, index: this.clones }, ...this.walks(this.allHosts)];
    const busy = (host: string | null) => [...this.withTerminals].filter((addr) => parseCloneAddr(addr).host === host).length;
    const free = places.flatMap(({ host, index }, at) => (index.get(repo.toLowerCase()) ?? [])
      .filter((clone) => !clone.dirty && !this.withTerminals.has(clone.path) && shown(clone.path))
      .map((clone) => ({ clone, host, at, busy: busy(host), main: ['main', 'master'].includes(clone.currentBranch ?? '') })));
    free.sort((a, b) => a.busy - b.busy || a.at - b.at || Number(b.main) - Number(a.main) || (a.clone.lastEditAt ?? 0) - (b.clone.lastEditAt ?? 0));
    const best = free[0];
    if (!best) return null;
    return { addr: best.clone.path, host: best.host ?? hostname().split('.')[0]!, path: parseCloneAddr(best.clone.path).path };
  }

  /**
   * Check a PR out to the clone its TODO offered, and start the in-depth
   * judge there: its TODO turns into steps (review steps for a review request). A clone that turned
   * out to hold an agents' log is left alone: its own checkout dialog asks.
   */
  async checkoutForTodo(subject: string, addr: string): Promise<void> {
    const row = [...this.rows.values()].find((candidate) => candidate.html_url === subject && (candidate.section === 'review' || candidate.section === 'mine'));
    if (!row?.ai?.branch) throw new Error('That pull request is gone, or its branch is not known yet. Reload the page.');
    const result = await this.sync(row, 'checkout', addr, row.ai.branch, false, this.allHosts);
    if (result.confirm) throw new Error(`${addr} has an agents' log: someone worked there. Check it out from its row's "change branch" instead.`);
    this.deepen(row, row.ai);
  }

  /** I reviewed by hand a review request the AI could not read: its one step is crossed out. */
  /** A step done by hand ticked: crossed out, and for a checkout the judge is asked what comes next. */
  finishManual(subject: string, title: string): void {
    this.progress.markDone(subject, title, false);
    this.redeepen(subject);
  }

  /** I unticked a step: it is open again, and the judge is told. */
  reopen(subject: string, title: string): void {
    this.progress.markUndone(subject, title);
    this.redeepen(subject);
  }

  /** Whether the newest comment or review on a row is someone else's: then it may wait on my reply. */
  private othersSpokeLast(ai: AiVerdict): boolean {
    const last = ai.commentStamps.at(-1);
    return !!last && last.by?.toLowerCase() !== this.username.toLowerCase();
  }

  /** A TODO the in-depth judge has steps for, drawn as its checkout. */
  /**
   * The checklist of the checkout at `addr` — or of the one judged under
   * `subject` — whatever the TODO tab lists (it shows at most TODO_MAX): a
   * terminals page's TODOs button. Undefined until the in-depth judge has read
   * the checkout, or once it is gone.
   */
  checkoutTodo(where: { addr: string } | { subject: string }): Todo | undefined {
    const [subject, deep] = [...this.deeps]
      .filter(([each, deep]) => ('addr' in where ? deep.clone === where.addr : each === where.subject))
      .sort(([, a], [, b]) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? [];
    const rows = this.checkoutRows(this.allHosts);
    if (subject && deep) {
      const row = rows.find((each) => each._checkoutPath === deep.clone);
      return row ? this.deepTodo('mine', subject, deep, row) : undefined;
    }
    // The judge has not reached the checkout since the start: its list is saved (TodoProgress), only the judge's record is not.
    const row = DEEP_JUDGE ? rows.find((each) => !each.isIssue && ('addr' in where ? each._checkoutPath === where.addr : deepSubject(each) === where.subject)) : undefined;
    const saved = row && deepSubject(row);
    if (!row?._checkoutPath || !saved) return undefined;
    // No work there, so no list: what is saved of it shows again with the first change. An open terminal is work, on main too (the user, 2026-12-24).
    const clone = row.ai && this.cloneFor(row, row.ai);
    if (clone && cleanMain(row, clone) && !this.withTerminals.has(clone.path)) return undefined;
    return this.deepTodo('mine', saved, {
      key: '', clone: row._checkoutPath, repo: row.repo, number: row.number, title: row.title, url: row.html_url ?? '',
      updatedAt: '', state: 'loading', verdict: null, landedAt: 0, detailFor: '',
    }, row);
  }

  private deepTodo(group: TodoGroup, subject: string, deep: Deep, row: DashItem): Todo {
    const steps = this.stepsLeft(subject);
    const total = this.checklist(subject).length;
    return {
      group, subject, url: deep.url, repo: deep.repo, title: deep.title, checklist: { done: total - steps.length, total, items: this.progressOf(subject).checklist },
      // Nothing named yet and the judge at work: its first answer is what is missing.
      state: deep.state === 'running' && !steps.length ? 'loading' : deep.state,
      // Only the steps I ticked: one the judge found carried out is not mine to see.
      steps, done: this.progress.done(subject).filter((step) => !step.auto && Date.now() - step.at < DONE_SHOWN_MS).slice(0, DONE_SHOWN), row,
      // The judge failed or named nothing left: the box is mine to tick.
      ...(steps.length || deep.state === 'running' ? {} : { manual: MANUAL_NEXT }),
    };
  }

  /** The prompt whose answer a row's status shows: the in-depth judge's once it has spoken, the haiku judge's otherwise. */
  promptOf(item: DashItem): PromptId {
    return item.ai?.nextSteps ? 'deepJudge' : promptIdFor(item);
  }

  /** The row a notification is about, while the dashboard still lists it. */
  rowOfEvent(event: DashEvent): DashItem | undefined {
    return [...this.rows.values()].find((row) => row.section === event.section && row.repo === event.repo && row.number === event.number);
  }

  /** The row a TODO is about: any row of that PR that has been judged. */
  rowOfUrl(url: string): DashItem | undefined {
    return [...this.rows.values()].find((row) => row.html_url === url && row.ai);
  }

  /**
   * A prompt as its dialog shows it, around the data of what the gear sat next
   * to: `item`'s pull request and checkout, or `terminal`'s screen. `id` is the
   * prompt to show; without one it is the prompt behind `item`'s status.
   *
   * The pull request is what the judge WAS sent. The checkout, its terminals
   * and its artifacts are read now, and so is a terminal's screen.
   */
  async promptFor(id: AnyPromptId | undefined, item?: DashItem, terminal?: { addr: string; id: string }, event?: DashEvent): Promise<PromptDoc> {
    if (!id && !item) throw new Error('A prompt dialog needs a prompt id or a row.');
    // A plugin's prompt opened from no row of its tab: the text alone.
    if (id && isPluginPrompt(id)) return promptDoc(id);
    const wanted = id ?? this.promptOf(item!);
    // A notification's question, around that notification: its row as the AI reads it, and the comment.
    if (wanted === 'needsMe') {
      const row = event && this.rowOfEvent(event);
      if (!event || !row?.ai) return promptDoc(wanted);
      return promptDoc(wanted, { event: dataOf(event, row, { login: this.username, teams: this.teams }) });
    }
    if (wanted === 'artifacts') return promptDoc(wanted);
    if (wanted === 'terminalName') return promptDoc(wanted, terminal ? { screen: await screenOf(terminal.addr, terminal.id) } : {});
    const ai = item?.ai;
    // Before the pull request is asked for: a checkout without one has an in-depth prompt all the same.
    if (ai && (wanted === 'deepJudge' || wanted === 'nextSteps' || wanted === 'reviewSteps')) {
      const clone = this.cloneFor(item!, ai);
      const subject = deepSubject(item!);
      const review = this.isReview(subject);
      return promptDoc(wanted, clone ? { deep: { ...await deepData(ai, clone, this.progressOf(subject), review, this.activityOf(clone.path), this.deeps.get(subject)?.verdict?.at ?? 0), username: this.username, review } } : {});
    }
    if (!ai?.prContext) return promptDoc(wanted);
    // A row's haiku prompt is the one of ITS section, whatever id the link carried.
    return promptDoc(promptIdFor(item!), { haiku: { username: this.username, context: ai.prContext } });
  }

  /**
   * The answer a `bad` next to a gear sits next to: its prompt, what that
   * prompt was sent and what it answered, as kept the moment it answered — not
   * the prompt rebuilt from the data of now.
   */
  badOutput(id: AnyPromptId | undefined, item: DashItem | undefined, terminal: { addr: string; id: string } | undefined, event?: DashEvent): { id: AnyPromptId; output: BadOutput; at: number } {
    if (id && isPluginPrompt(id)) throw new Error('A "bad" on a plugin\'s prompt needs the row it is on. Reload the page.');
    if (!id && !item) throw new Error('A "bad" needs a prompt id or a row.');
    const wanted = id ?? this.promptOf(item!);
    const subject = event ? sentSubject.event(event.key)
      : wanted === 'terminalName' ? terminal && sentSubject.terminal(terminal.addr, terminal.id)
        : wanted === 'deepJudge' || wanted === 'nextSteps' || wanted === 'reviewSteps' ? item && sentSubject.deep(deepSubject(item))
          : item && sentSubject.status(rowKey(item));
    if (!subject) throw new Error(`Nothing to call bad next to the ${wanted} prompt. Reload the page.`);
    const sent = sentFor(subject);
    return { id: wanted, output: { title: promptDoc(wanted).title, label: BAD_LABELS[wanted as PromptId], prompt: sent.prompt, text: sent.answer }, at: sent.at };
  }

  /** A `bad` on a plugin's row: the output the plugin kept with the row, around the prompt it was sent with. */
  pluginBadOutput(at: { plugin: string; span: string }): { id: AnyPromptId; output: BadOutput; at?: number } {
    const doc = this.pluginPrompt(at);
    const output = this.plugins.output(at.plugin, at.span);
    return { id: doc.id, output: { title: doc.title, label: output.label, prompt: sentPrompt(doc), text: output.text } };
  }

  /** The rule against what the user says (`why`) is wrong with `output`, for them to approve. `found` hears the model before it is asked. */
  async badRule(output: BadOutput, why: string, found: (guesser: ModelPick) => void): Promise<{ guesser: ModelPick; rule: string }> {
    if (!why.trim()) throw new Error('Say what is wrong with the answer first.');
    const guesser = models.pick('badRule');
    found(guesser);
    return { guesser, rule: await writeRule(output, why.trim(), guesser.model) };
  }

  /** The tabs the plugins hold now. */
  pluginTabs(): HeldTab[] {
    return this.plugins.tabs();
  }

  /** Whether a plugin's tab appeared, changed or went away after `since`. */
  pluginTabsChangedSince(since: number): boolean {
    return this.plugins.tabsChangedAt > since;
  }

  /** The prompt behind what an AI wrote for one of a plugin's spans, around what that plugin sent with it. */
  pluginPrompt(at: { plugin: string; span: string }): PromptDoc {
    const output = this.plugins.output(at.plugin, at.span);
    return promptDoc(pluginPromptId(at.plugin, output.prompt), { plugin: output });
  }


  /**
   * A prompt was edited: every verdict it produced is now the answer to a
   * question nobody asks any more. Drop them and judge again — the cache is
   * keyed on the prompt, so only the rows this prompt is behind cost anything.
   */
  /** A model picked for `job`: saved, and what the old one wrote is judged again. Terminal names, `bad` guesses and notifications are asked anew each time: nothing to redo for those. */
  modelChanged(job: AiJob, model: string): void {
    models.set(job, model);
    // A stall check is asked again at the next ended turn: nothing to redo for it either.
    if (job === 'terminalName' || job === 'badRule' || job === 'needsMe' || job === 'stallCheck') return;
    this.promptChanged(job);
  }

  promptChanged(id: AnyPromptId): void {
    // A plugin reads its prompt each time it asks; nothing here was computed from it.
    if (isPluginPrompt(id)) return;
    // The naming prompt is read when a terminal is named; no verdict was computed from it.
    if (id === 'terminalName') return;
    // Nor from the notifications' one: the next notification is read with the new text, and one already shown keeps its answer.
    if (id === 'needsMe') return;
    // No verdict was computed from these either: they are part of the skill the agents and the hooks read, so that is installed again.
    if (id === 'artifacts' || id === 'askHook' || isCheckPrompt(id)) {
      this.skillsEdited();
      return;
    }
    const deep = id === 'deepJudge' || id === 'nextSteps' || id === 'reviewSteps';
    for (const row of this.rows.values()) {
      if (deep ? this.deeps.has(deepSubject(row)) : promptIdFor(row) === id) delete row.ai;
    }
    void this.sweep().catch(reportFailure);
  }

  /** judge() for a row someone is looking at: the sweep stands down until it lands. */
  judgeLive(item: DashItem): Promise<AiVerdict> {
    this.live++;
    return this.judge(item).finally(() => { this.live--; });
  }

  /**
   * Judge every row that needs it, FRESHEST FIRST across all sections, so what a
   * visitor is most likely to look at is what the sweep reaches first.
   *
   * Failures are per-row and logged, never thrown: one unreachable repo must
   * not abandon the rest of the pass, and a row without a verdict falls back
   * to asking for its own when it scrolls into view.
   */
  async sweep(all = false): Promise<void> {
    // A row listed under two periods is the same object, so the Set holds it once.
    // Correspondence older than 90 days is judged when someone scrolls to it, and not again: a verdict is several GitHub calls, and "All time" holds more than a thousand rows.
    const recent = this.shownPeriods().map((period) => (period === 'all' ? '90d' : period));
    const rows = new Set([...this.checkoutRows(this.allHosts), ...this.listedRows(recent)]);
    const due = [...rows]
      // Running checks on my PR finish within minutes, and the feed owes me the result.
      .filter((row) => all || !row.ai || Date.now() - row.ai.at > verdictTtl(row) || (row.section === 'mine' && row.ai.ci === 'pending') || this.pushDue(row))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const total = due.length;
    const started = Date.now();
    const worker = async (): Promise<void> => {
      for (let row = due.shift(); row; row = due.shift()) {
        // Stand down while a page is waiting on rows someone is looking at.
        while (this.live > 0) await idle(500);
        // Another sweep, one an opened page started, got to it first.
        if (!all && row.ai && row.ai.at > started) continue;
        await this.judge(row).catch((err: Error) => {
          console.error(`AI sweep failed for ${row!.repo}#${row!.number}:`, err.message);
        });
      }
    };
    await Promise.all(Array.from({ length: SWEEP_WORKERS }, worker));
    cleanAiCache();
    if (total > 0) console.log(`AI sweep: ${total} judged, ${this.rows.size} rows held`);
  }

  /**
   * The clones of a row's repo — here and on `hosts` — measured against its
   * PR's branch. `quick`: from what is already known, running nothing — for the
   * checkout dialog to open at once (see scanForClones).
   */
  scan(item: DashItem, hosts: string[], quick = false): Promise<Scan> {
    return scanForClones(
      item.repo,
      item.isIssue ? null : (item.ai?.branch || null),
      item.isIssue ? null : (item.ai?.headRefOid ?? null),
      this.clones,
      this.walks(hosts),
      quick,
    );
  }

  /**
   * The picker's scan: fresh, because the user is about to act on what it
   * shows. Where the home directory is watched the index already knows every
   * checkout, so only this repo's clones are looked at again — their branch
   * and what is changed in them — and the dialog opens without a walk of the
   * home directory. The same for a host that is watched (host-watch.ts).
   */
  async picker(item: DashItem, hosts: string[]): Promise<Scan> {
    if (this.watchingHome) await Promise.all([this.rereadLocal(clonePaths(this.clones, item.repo)), this.refreshRemotes(item.repo)]);
    else await this.rescanClones();
    return this.scan(item, hosts);
  }

  /** Open checkout dialogs, each woken when checkouts were read again or rows were listed. */
  private readonly openPickers = new Set<() => void>();

  /** The rows whose dialog has a press running: a pull, a checkout, a clone, a worktree. */
  private readonly pressed: DashItem[] = [];

  /** `run` is a press in this row's dialog. The dialog is sent nothing until it ended, well or not: its busy button would go. */
  private press<T>(item: DashItem, run: () => Promise<T>): Promise<T> {
    this.pressed.push(item);
    return run().finally(() => { this.pressed.splice(this.pressed.indexOf(item), 1); this.wakePickers(); });
  }

  private wakePickers(): void {
    for (const wake of this.openPickers) wake();
  }

  /** What a row's dialog is drawn from, as the watches last read it. Looking at the clones is itself seen by the watches: only a change here is a reason to look again. */
  private pickerBasis(item: DashItem, hosts: string[]): string {
    const clones = [this.clones, ...this.walks(hosts).map((walk) => walk.index)].flatMap((index) => index.get(item.repo.toLowerCase()) ?? []);
    return JSON.stringify([item.ai?.branch, item.ai?.headRefOid,
      clones.map((clone) => [clone.path, clone.currentBranch, clone.changedFiles, clone.localHead, clone.trackingHead])]);
  }

  /** The scans of an open checkout dialog: `send` gets a fresh one now, and another each time one of its checkouts changes, until `closed`. */
  async followPicker(key: string, hosts: string[], closed: AbortSignal, send: (item: DashItem, scan: Scan) => void): Promise<void> {
    let wake = (): void => {}, basis = '';
    const woken = (): void => wake();
    this.openPickers.add(woken);
    closed.addEventListener('abort', () => { this.openPickers.delete(woken); wake(); });
    while (!closed.aborted) {
      const item = this.row(key);
      const now = item && this.pickerBasis(item, hosts);
      if (!item || now === basis || this.pressed.includes(item)) { await new Promise<void>((resolve) => { wake = resolve; }); continue; }
      const scan = basis ? await this.scan(item, hosts) : await this.picker(item, hosts);
      basis = now!;
      if (!closed.aborted) send(item, scan);
    }
  }

  /**
   * The background scan behind one row: is its PR checked out somewhere it
   * can be used directly? Only a clone actually on the branch and not behind
   * it qualifies; anything else needs the picker.
   *
   * ALL of them, not the first: a PR checked out in two clones gets two lines
   * on its row, on every page load.
   *
   * Serialized: every row fires its own scan as soon as its branch lands, so
   * without this a page of 32 rows starts 32 concurrent git walks.
   */
  async scanRow(item: DashItem, hosts: string[]): Promise<RowClone[]> {
    const run = this.scanQueue.then(() => this.scan(item, hosts));
    // The queue only sequences; a failure is still the caller's, through `run`.
    this.scanQueue = run.then(() => undefined, () => undefined);
    const scan = await run;
    this.setClones(item, scan.clones.filter(usable));
    return item.clones!;
  }

  /**
   * Where a PR is checked out, on EVERY row of it: the same PR is a review
   * request, a notification's row and a stack member at once, and a checkout
   * made from one of them left the others saying it was checked out nowhere.
   */
  private setClones(item: DashItem, clones: RowClone[]): void {
    for (const row of this.rows.values()) {
      if (row !== item && (row.html_url !== item.html_url || row.section === 'checkout')) continue;
      row.clones = clones;
      this.fromIndex.delete(row);
    }
  }

  /** Rows whose clones fillClones guessed from the index, not a scan: guessed again whenever the index changes. */
  private readonly fromIndex = new WeakSet<DashItem>();

  /**
   * Where each PR is checked out, from the clone index the server already
   * keeps: no command. A row a scan has not reached yet showed no checkout —
   * all of them after a restart, and the tray's for good, since only the
   * dashboard page asks for scans. A scan's answer (setClones) replaces this,
   * and says more: dirty files, behind or ahead.
   */
  private fillClones(): void {
    for (const row of this.rows.values()) {
      if (row.section === 'checkout' || !row.html_url || !row.ai?.branch) continue;
      if (row.clones && !this.fromIndex.has(row)) continue;
      const branch = row.ai.branch;
      row.clones = [this.clones, ...this.walks(this.allHosts).map((walk) => walk.index)]
        .flatMap((index) => index.get(row.repo.toLowerCase()) ?? [])
        .filter((clone) => clone.currentBranch === branch)
        .map((clone) => ({ path: clone.path, shown: clone.shown, dirty: clone.dirty, changedFiles: clone.changedFiles, divergeStatus: null }));
      this.fromIndex.add(row);
    }
  }

  /** Clone the row's repo to `clonePath` and check its branch out. */
  clone(item: DashItem, clonePath: string): Promise<void> {
    return this.press(item, () => this.runClone(item, clonePath));
  }

  private async runClone(item: DashItem, clonePath: string): Promise<void> {
    this.requireConnected(clonePath);
    const branch = item.ai?.branch;
    if (!branch) throw new Error('No branch to check out — cannot clone.');
    const { host } = parseCloneAddr(clonePath);
    await cloneRepo(item.repo, clonePath, branch, host ? this.remotes.get(host)!.index.get(item.repo.toLowerCase())?.[0]?.originUrl : undefined);
    await this.rereadCheckout(clonePath);
    this.setClones(item, [...(item.clones ?? []).filter((c) => c.path !== clonePath), { path: clonePath, shown: this.shownOf(clonePath), dirty: false, changedFiles: [], divergeStatus: null }]);
  }

  /** The PR's branch in a new linked worktree at `path`, made from the clone at `from`: the same machine, sharing its commits. Its address comes back. */
  createWorktree(item: DashItem, from: string, path: string): Promise<string> {
    return this.press(item, () => this.runCreateWorktree(item, from, path));
  }

  private async runCreateWorktree(item: DashItem, from: string, path: string): Promise<string> {
    this.requireConnected(from);
    const branch = item.ai?.branch;
    if (!branch) throw new Error('No branch to check out — cannot create a worktree.');
    const at = this.worktreeAt(from, path);
    if (await hasOrigin(from)) await this.fetchOrigin(from);
    await runIn(from, 'git', ['worktree', 'add', parseCloneAddr(at).path, branch], { timeout: WORKTREE_MS });
    await this.rereadCheckout(at);
    this.setClones(item, [...(item.clones ?? []).filter((c) => c.path !== at), { path: at, shown: this.shownOf(at), dirty: false, changedFiles: [], divergeStatus: null }]);
    return at;
  }

  /** The address the user typed for a new worktree of the checkout at `from`, as the walks would spell it. */
  private worktreeAt(from: string, typed: string): string {
    const { host, path } = parseCloneAddr(typed.trim());
    if (host !== parseCloneAddr(from).host) throw new Error('A worktree is made on the machine of its clone.');
    if (!path.startsWith('/')) throw new Error(`"${typed}" is not a full path: a worktree's folder starts with "/".`);
    const folder = normalize(path).replace(/(?<=.)\/$/, '');
    return host ? cloneAddr(host, folder) : folder;
  }

  /** Where a new worktree next to a checkout would go: the first free of `<its folder>_2`, `_3`, … */
  private async freeWorktree(addr: string): Promise<string> {
    const { host, path } = parseCloneAddr(addr);
    const free = await runIn(addr, 'sh', ['-c', 'n=2; while [ -e "$1_$n" ]; do n=$((n+1)); done; printf %s "$1_$n"', 'sh', path.replace(/_\d+$/, '')], { reason: `a free folder next to ${addr}` });
    return host ? cloneAddr(host, free) : free;
  }

  /** `branch` in a new linked worktree of a checkout, at `path`; its address comes back. `fresh`: a new branch, from origin's newest main or master; with no origin, from the checkout's commit. */
  async branchWorktree(item: DashItem, branch: string, fresh: boolean, path: string): Promise<string> {
    const addr = this.cloneAddr(item._checkoutPath ?? '');
    if (!branch) throw new Error('No branch to create a worktree for.');
    const at = this.worktreeAt(addr, path);
    if (await hasOrigin(addr)) await this.fetchOrigin(addr);
    const folder = parseCloneAddr(at).path;
    // Asked again after the fetch: the page may not have known yet of a branch on origin, and that one is opened, not started anew.
    const refs = [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`];
    const exists = (await runIn(addr, 'git', ['for-each-ref', '--format=%(refname)', ...refs])).split('\n').some((ref) => refs.includes(ref.trim()));
    const start = fresh && !exists ? (await runIn(addr, 'git', ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/main', 'refs/remotes/origin/master'])).split('\n')[0]!.trim() || 'HEAD' : '';
    await runIn(addr, 'git', start ? ['worktree', 'add', '--no-track', '-b', branch, folder, start] : ['worktree', 'add', folder, branch], { timeout: WORKTREE_MS });
    await this.rereadCheckout(at);
    return at;
  }

  /**
   * A new git project: the folder `name` in the home of `host` (null: this
   * machine), made and `git init`ed there, then read like any checkout so the
   * table lists it. A folder that exists already is left alone and refused.
   */
  async newProject(host: string | null, name: string): Promise<void> {
    const folder = name.trim();
    if (!/^[\w][\w.-]*$/.test(folder)) throw new Error(`"${name}" is not a folder name: letters, digits, "." "_" "-", not starting with "." or "-".`);
    if (host) this.requireConnected(cloneAddr(host, '/'));
    const reason = `new project ${folder}${host ? ` on ${host}` : ''}`;
    const path = await shOn(host, `d="$HOME/${folder}"; if [ -e "$d" ]; then echo "$d exists already" >&2; exit 1; fi; mkdir "$d" && git -C "$d" init -q && printf %s "$d"`, { reason, display: reason });
    await this.rereadCheckout(cloneAddr(host, path));
  }

  /** The address of a clone a command may be run in for a page — a terminal, its artifacts: one of an ssh host this server is connected to, or a local one. */
  cloneAddr(clonePath: string): string {
    if (!clonePath) throw new Error('No clone path provided.');
    this.requireConnected(clonePath);
    return clonePath;
  }

  /** Whether the terminals page offers to show terminal titles in VS Code — see vscode-settings.ts. */
  tabTitleOffer(): boolean {
    return tabTitleOffer(this.vscode);
  }

  /** A mistake in VS Code's settings file, which the terminals page reads for that offer. */
  vsCodeSettingsMistake(): string | null {
    return settingsMistake(this.vscode);
  }

  /** The answer to that offer. */
  answerTabTitle(yes: boolean): void {
    if (yes) setTabTitle(this.vscode);
    else declineTabTitle();
  }

  async openVsCode(clonePath: string): Promise<void> {
    if (!clonePath) throw new Error('No clone path provided.');
    this.requireConnected(clonePath);
    await this.openVsCodeAt(clonePath);
  }

  /** VS Code on this machine, at `addr` as this machine reaches it: what a display does with its main's button (server.ts). */
  async openVsCodeAt(clonePath: string): Promise<void> {
    if (!this.vscode) throw new Error(`VS Code is not installed on ${machineName()}.`);
    const env = { ...vscodeEnv(process.env), ...await desktopEnv(process.env) };
    // `code` hands the folder to VS Code and exits: its failure, and what it said, is the button's. One that has
    // not exited after VS_CODE_WAIT_MS is left to run on: the window is on its way.
    const child = spawn('code', vscodeArgs(clonePath), { stdio: ['ignore', 'ignore', 'pipe'], detached: true, env });
    let said = '';
    child.stderr.on('data', (chunk: Buffer) => { said += chunk.toString(); });
    const exit = await new Promise<number | null | 'running'>((resolve) => {
      const timer = setTimeout(() => resolve('running'), VS_CODE_WAIT_MS);
      child.on('error', (err) => { clearTimeout(timer); said += err.message; resolve(-1); });
      child.on('exit', (code) => { clearTimeout(timer); resolve(code); });
    });
    child.unref();
    child.stderr.destroy();
    if (exit !== 'running' && exit !== 0) throw new Error(`VS Code did not open ${clonePath} (code exited ${exit}): ${said.trim() || '(it said nothing)'}`);
    // Exited at once: it handed the folder to a VS Code already running, whose window macOS keeps behind.
    if (exit === 0) await bringVsCodeForward();
  }

  /** The fetch from origin each clone has running now. */
  private fetching = new Map<string, Promise<void>>();

  /**
   * `git fetch origin` in a clone, one at a time: whoever asks while one runs
   * waits for that one. The checkout dialog starts a fetch as it opens, and a
   * branch clicked before it ended started a second one, which failed on the
   * first one's ref locks ("cannot lock ref") and took the checkout down with
   * it — most times, in a repository whose fetch takes ten seconds (2026-12-18).
   *
   * One that fails is tried again (the user, 2026-12-24): most failures were a ref lock of another fetch on
   * the machine, or a connection that came back. The last try's error is the one the user reads.
   */
  private fetchOrigin(addr: string): Promise<void> {
    const running = this.fetching.get(addr);
    if (running) return running;
    const attempt = (left: number): Promise<void> => runIn(addr, 'git', ['fetch', 'origin', '--prune', '--quiet']).then(() => undefined, (err: unknown) => {
      if (left === 1) throw err;
      return new Promise<void>((resolve) => { setTimeout(resolve, FETCH_RETRY_MS); }).then(() => attempt(left - 1));
    });
    const fetch = attempt(FETCH_TRIES).finally(() => this.fetching.delete(addr));
    this.fetching.set(addr, fetch);
    return fetch;
  }

  /** The worktrees of the repository of the checkout at `addr`, the main one first. `gone`: its folder is no longer there. */
  private async worktrees(addr: string): Promise<{ addr: string; branch: string | null; gone: boolean }[]> {
    const { host } = parseCloneAddr(addr);
    const out = await runIn(addr, 'git', ['worktree', 'list', '--porcelain'], { reason: `worktrees: ${addr}` });
    return out.split('\n\n').filter((record) => record.trim()).map((record) => {
      const path = record.match(/^worktree (.+)$/m)![1]!;
      return { addr: host ? cloneAddr(host, path) : path, branch: record.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null, gone: /^prunable/m.test(record) };
    });
  }

  /** A worktree as the dialogs name it: also one the walks do not list. */
  private shownWorktree(addr: string): string {
    return this.whereIs(addr)?.clone.shown ?? parseCloneAddr(addr).path;
  }

  /** End the terminals of the checkout at `addr`, and forget what the dashboard keeps about its stretch of work. */
  private async endWork(addr: string): Promise<void> {
    await killAll(addr);
    // The log and the TODO list: what the agents kept about the stretch of work that is leaving.
    await clearWork(addr);
    // A checkout with no pull request keeps its checklist under its path: it described the branch that left.
    this.progress.forget(`checkout:${addr}`);
    this.withTerminals.delete(addr);
  }

  /**
   * Check `branch` out in a clone. Another branch is another stretch of work,
   * and what belongs to this one is asked about once, in three parts: the
   * terminals with the agents' log and TODO list, the artifacts, and
   * the changed files. Parts on `ask` that hold something come back as the
   * question, and nothing is done; `end` deletes a part (resets the files),
   * `keep` carries it over.
   */
  private async switchBranch(addr: string, branch: string, leave: BranchLeave): Promise<StretchOfWork | null> {
    const leaving = await branchOf(addr) !== branch;
    // Before any question: git refuses a branch another worktree is on, whatever the answers.
    const holder = leaving ? (await this.worktrees(addr)).find((tree) => tree.branch === branch) : undefined;
    if (holder && !holder.gone) throw new Error(`${branch} is checked out in ${this.shownWorktree(holder.addr)}, and git lets only one worktree have a branch. Delete that worktree or change its branch first.`);
    // Half an answer is none: nothing is deleted that the user was not asked about.
    if (leaving && Object.values(leave).includes('ask')) {
      const [sessions, log, artifacts, status] = await Promise.all([terminalsOf(addr), heldCooperation(addr), countArtifacts(addr),
        // The files a reset puts back: one git does not track is none of them.
        runIn(addr, 'git', ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'])]);
      const changes = status.split('\n').filter(Boolean).length;
      if (sessions.length || log || artifacts || changes) return { sessions, artifacts, changes, log };
    }
    if (await hasOrigin(addr)) await this.fetchOrigin(addr);
    // A worktree whose folder was deleted by hand keeps its branch taken until git is told.
    if (holder) await runIn(addr, 'git', ['worktree', 'remove', '--force', parseCloneAddr(holder.addr).path]);
    // `switch`, never `checkout`: with no such branch, that reads the name as a folder's and throws away what is unsaved in it. It refuses in the middle of a merge or a rebase too.
    // The reset is part of the switch: refused, it leaves the changed files as they are.
    await runIn(addr, 'git', ['-c', 'checkout.defaultRemote=origin', 'switch', ...(leaving && leave.changes === 'end' ? ['--discard-changes'] : []), branch]);
    // Only now, on the new branch. A fetch that timed out or a checkout git
    // refused leaves the clone where it was — with everything it had.
    if (leaving && leave.terminals !== 'keep') await this.endWork(addr);
    if (leaving && leave.artifacts !== 'keep') await clearArtifacts(addr);
    return null;
  }

  /**
   * The branches a checkout could switch to, for its checkout dialog: main and
   * master first, then local and origin's branches, most recently committed
   * first. `fetch`: from origin first, so a branch pushed a minute ago is
   * there — the dialog asks without it to open at once, then with it.
   */
  async branches(item: DashItem, fetch: boolean): Promise<CheckoutBranches> {
    const addr = this.cloneAddr(item._checkoutPath ?? '');
    if (fetch && await hasOrigin(addr)) await this.fetchOrigin(addr);
    const [main, ...linked] = (await this.worktrees(addr)).filter((tree) => !tree.gone);
    const trees = [main!, ...linked].filter((tree) => tree.addr !== addr);
    // The other clones of the repository, on every machine: git lets them share a branch, and the user may want to go there instead.
    const clones = [this.clones, ...this.walks(this.allHosts).map((walk) => walk.index)].flatMap((index) => index.get(item.repo.toLowerCase()) ?? [])
      .filter((clone) => clone.path !== addr && !trees.some((tree) => tree.addr === clone.path));
    const choice = (name: string): BranchChoice => {
      const tree = trees.find((each) => each.branch === name);
      const key = `checkout\0${tree?.addr}`;
      return {
        name, taken: !!tree, deleteKey: tree && tree !== main && this.rows.has(key) ? key : null,
        at: [...(tree ? [{ addr: tree.addr, shown: this.shownWorktree(tree.addr) }] : []),
          ...clones.filter((clone) => clone.currentBranch === name).map((clone) => ({ addr: clone.path, shown: clone.shown }))],
      };
    };
    const refs = await runIn(addr, 'git', ['for-each-ref', '--sort=-committerdate', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']);
    const names = [...new Set(refs.split('\n').filter(Boolean).map((ref) => ref.replace(/^refs\/(heads|remotes\/origin)\//, '')))].filter((name) => name !== 'HEAD');
    const first = ['main', 'master'].filter((name) => names.includes(name));
    return { worktreeAt: await this.freeWorktree(addr), current: await branchOf(addr) || null, branches: [...first, ...names.filter((name) => !first.includes(name))].map(choice) };
  }

  /** A checkout row's "checkout" dialog picked a branch. What it would end comes back unchanged, for the user to agree to. */
  async checkoutBranch(item: DashItem, branch: string, leave: BranchLeave): Promise<StretchOfWork | null> {
    const addr = this.cloneAddr(item._checkoutPath ?? '');
    if (!branch) throw new Error('No branch to check out.');
    const open = await this.switchBranch(addr, branch, leave);
    if (!open) await this.rereadCheckout(addr);
    return open;
  }

  /** What a checkout's delete question warns about, as it is right now. */
  async checkoutLoss(item: DashItem): Promise<CheckoutLoss> {
    const addr = this.cloneAddr(item._checkoutPath ?? '');
    const [status, [main, ...linked], here] = await Promise.all([
      runIn(addr, 'git', ['--no-optional-locks', 'status', '--porcelain']), this.worktrees(addr), runIn(addr, 'pwd', ['-P']),
    ]);
    const own = linked.find((tree) => parseCloneAddr(tree.addr).path === here.trim());
    return {
      changedFiles: status.split('\n').filter(Boolean).length,
      linked: own ? { branch: own.branch, mainAt: this.shownWorktree(main!.addr) } : null,
      dependents: own ? [] : linked.filter((tree) => !tree.gone && !insideOf(tree.addr, here.trim())).map((tree) => this.shownWorktree(tree.addr)),
      inside: own ? [] : await Promise.all(linked.filter((tree) => !tree.gone && insideOf(tree.addr, here.trim())).map(async (tree) => ({
        shown: this.shownWorktree(tree.addr),
        changedFiles: (await runIn(tree.addr, 'git', ['--no-optional-locks', 'status', '--porcelain'])).split('\n').filter(Boolean).length,
      }))),
    };
  }

  /**
   * Delete a checkout from disk, after its terminals. Only a checkout row's own
   * path, and only when that path IS the top of its working tree: anything
   * else reaching `rm -rf` here would be a bug, and it fails instead. A linked
   * worktree is removed by git, from the main one: after `rm` its branch would
   * stay taken. A main one takes its linked ones out of use: their files stay,
   * and what the dashboard keeps about them goes, as the question said.
   */
  async deleteCheckout(item: DashItem): Promise<void> {
    if (item.section !== 'checkout') throw new Error('Only a checkout can be deleted.');
    const addr = this.cloneAddr(item._checkoutPath ?? '');
    const { path } = parseCloneAddr(addr);
    const top = (await runIn(addr, 'git', ['rev-parse', '--show-toplevel'])).trim();
    const here = (await runIn(addr, 'pwd', ['-P'])).trim();
    if (top !== here) throw new Error(`${path} is not the top of a git checkout (that is ${top}); not deleting it.`);
    const [main, ...linked] = await this.worktrees(addr);
    const isLinked = linked.some((tree) => parseCloneAddr(tree.addr).path === here);
    const dependents = isLinked ? [] : linked.filter(({ gone }) => !gone);
    // The ones inside its folder go with it: their terminals are ended while the folder is there.
    for (const tree of dependents.filter((each) => insideOf(each.addr, here))) {
      await this.endWork(tree.addr);
      await clearArtifacts(tree.addr);
    }
    // While the folder is there: a worktree made in its place later would show all of it as its own.
    await this.endWork(addr);
    await clearArtifacts(addr);
    if (isLinked) await runIn(main!.addr, 'git', ['worktree', 'remove', '--force', here], { timeout: WORKTREE_MS });
    else await runIn(addr, 'rm', ['-rf', here], { timeout: WORKTREE_MS });
    await this.rereadCheckout(addr);
    for (const tree of dependents) {
      if (!insideOf(tree.addr, here)) {
        await this.endWork(tree.addr);
        await clearArtifacts(tree.addr);
      }
      await this.rereadCheckout(tree.addr);
    }
  }

  /**
   * Check the PR's branch out in a clone, or pull it, then say what the clone
   * looks like now. `dryRun` performs every step EXCEPT the two that move a
   * working tree — the bargain the A/B suite strikes, see /api/repo-sync.
   */
  sync(item: DashItem, action: string, clonePath: string, branch: string, dryRun: boolean, hosts: string[], leave: BranchLeave = { terminals: 'ask', artifacts: 'ask', changes: 'ask' }): Promise<SyncResult> {
    return this.press(item, () => this.runSync(item, action, clonePath, branch, dryRun, hosts, leave));
  }

  private async runSync(item: DashItem, action: string, clonePath: string, branch: string, dryRun: boolean, hosts: string[], leave: BranchLeave): Promise<SyncResult> {
    if (!clonePath) throw new Error('No clone path.');
    this.requireConnected(clonePath);
    if (action === 'checkout' && branch) {
      if (!dryRun) {
        const open = await this.switchBranch(clonePath, branch, leave);
        if (open) return { diverged: false, confirm: open };
      }
    } else if (action === 'pull' && branch) {
      if (!dryRun) {
        // Changed since the button was drawn: a pull would merge the PR into whatever branch is there now.
        const on = await branchOf(clonePath);
        if (on !== branch) throw new Error(`${this.shownOf(clonePath)} is on ${on || 'no branch'} now, not on ${branch}. Nothing was pulled.`);
        await runIn(clonePath, 'git', ['fetch', 'origin', branch]);
        // No catch on either. An empty SHA does not make checkDivergence report
        // trouble — its first line returns null when a head is missing, and null
        // is not 'diverged', so a swallowed failure here does not fail safe: it
        // DELETES the guard and the pull this branch exists to prevent goes
        // ahead, with no dialog. Let it throw.
        const localHead = (await runIn(clonePath, 'git', ['rev-parse', `refs/heads/${branch}`])).trim();
        const remoteHead = (await runIn(clonePath, 'git', ['rev-parse', `refs/remotes/origin/${branch}`])).trim();
        if (await checkDivergence(clonePath, localHead, remoteHead) === 'diverged') {
          // The picker reopens on the clone read again: it now reads
          // "diverged — resolve manually".
          await this.rereadCheckout(clonePath);
          return { diverged: true };
        }
        await runIn(clonePath, 'git', ['pull', 'origin', branch]);
      }
    } else {
      throw new Error(`Unknown sync action: ${action}`);
    }
    await this.rereadCheckout(clonePath);
    // The clone as it reads now. Its divergence too: a checkout of a branch
    // this clone had already may leave it behind origin's.
    //
    // It JOINS the row's other clones instead of replacing them: the PR is
    // still checked out wherever it was before this sync.
    const scan = await this.scan(item, hosts);
    const seen = scan.clones.find((c) => c.path === clonePath);
    const synced: RowClone = { path: clonePath, shown: this.shownOf(clonePath), dirty: seen?.dirty ?? false, changedFiles: seen?.changedFiles ?? [], divergeStatus: seen?.divergeStatus ?? null };
    this.setClones(item, [...scan.clones.filter((c) => usable(c) && c.path !== clonePath), synced]);
    return { diverged: false };
  }
}

/** The branch a checkout is on, before its first commit too; '' when it is on none. */
const branchOf = async (addr: string): Promise<string> => (await runIn(addr, 'git', ['branch', '--show-current'])).trim();

/** Whether the clone has an `origin` remote to fetch from. */
async function hasOrigin(addr: string): Promise<boolean> {
  return (await runIn(addr, 'git', ['remote'])).split('\n').includes('origin');
}

// A background pass that fails must not take the process with it; the lists
// simply stay as they were until the next tick.
function reportFailure(err: Error): void {
  console.error('github-service: background refresh failed —', err.message);
}

export const githubService = new GithubService();

/** What each kind of answer is called, to the model that writes a rule against it. */
const BAD_LABELS: Record<PromptId, string> = {
  prStatus: 'status', prCorrespondence: 'status', issueStatus: 'status', issueCorrespondence: 'status', deepJudge: 'status',
  nextSteps: 'TODO item', reviewSteps: 'TODO item', terminalName: 'terminal name', artifacts: 'artifact', askHook: 'refusal', stopUnanswered: 'refusal', stopNeeds: 'refusal', stopStalling: 'refusal', stopAttachmentRequired: 'refusal', stopCoopWrite: 'refusal', reportDecision: 'refusal',
  needsMe: 'notification triage',
};

/** Whether the worktree at `addr` lies in the folder `dir`, on the same machine. */
const insideOf = (addr: string, dir: string): boolean => parseCloneAddr(addr).path.startsWith(`${dir}/`);

/** What names a decision through all its versions (PickState's `decision`). */
function decisionOf(artifact: Artifact): string {
  return artifact.ask?.thread ?? artifact.id;
}
