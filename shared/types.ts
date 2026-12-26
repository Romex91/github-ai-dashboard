// The contract between the data service, the renderer and the routes.

import type { PluginChip } from './plugin.ts';

/** Which list an item renders under. Drives both grouping and the fold keys. */
export type Section =
  | 'mine' | 'review'
  | 'assigned-issue' | 'created-issue'
  | 'mentioned' | 'commented-pr' | 'mentioned-issue' | 'commented-issue'
  | 'checkout';

/** What a `gh search/issues` row narrows to. */
export interface GithubItem {
  title: string;
  html_url: string;
  /** `owner/name`, from the API's repository_url. */
  repo: string;
  number: number;
  updated_at: string;
  author?: string;
  /** A pull request still marked draft on GitHub, from the list that found it. Absent on issues and on lists saved before it was read. */
  draft?: boolean;
  /** Mine: a person other than me wrote there. */
  answered?: boolean;
}

/**
 * A row on the dashboard: a PR, an issue, or a local checkout.
 *
 * THE row: the service keeps one object per row for the life of the process
 * (GithubService.rows), so whatever is learned about it — the verdict, the PR a
 * checkout turned out to have, where it is cloned — stays on it. Every route
 * addresses a row by its key and reads these fields off the same object.
 */
export interface DashItem extends GithubItem {
  section: Section;
  /** Whole days since `updated_at`, for the Days column and the prompt. */
  days: number;
  isIssue?: boolean;
  /** PR state, lowercased. 'merged' is synthesised — the API reports it closed. */
  state?: string;
  /** What happened on it, as GitHub last told: there before the AI's answer, and whether or not one comes. */
  _happenings?: Happening[];
  /** The AI's answer. Absent until judged, and dropped when the row moves on. */
  ai?: AiVerdict;
  /**
   * The last attempt to judge this row failed. Kept on the ROW, so any later
   * redraw of it says "failed" — a row without a verdict otherwise reads
   * "loading..." for ever, since it only asks for one the first time it is seen.
   */
  aiFailed?: boolean;
  /** What that failed attempt threw, word for word: a review request's TODO shows it under "Review PR manually". */
  aiError?: string;
  /**
   * EVERY clone this PR is checked out in and can be used from directly, as
   * the last scan or sync left them. A list, not one path: the same branch can
   * sit in two clones, and showing one of them misreports the other.
   */
  clones?: RowClone[];

  // Checkout rows only. Absent on everything else.
  _checkoutPath?: string;
  _checkoutDisplayPath?: string;
  _checkoutBranch?: string | null;
  /** A linked worktree (Clone.linked): it is deleted as one. */
  _checkoutLinked?: boolean;
  _checkoutDirty?: boolean;
  _checkoutChangedFiles?: number;
  /** A default branch or a detached HEAD: no PR is looked for. The checkout is still judged in depth. */
  _checkoutNoPrLookup?: boolean;
  /** The local view, before the AI pass compares the branch with GitHub's. */
  _checkoutDivergeStatus?: DivergeStatus | null;
  /** True once the AI pass found this checkout's PR and wrote it onto the row. */
  _checkoutPRDiscovered?: boolean;
  /** When the row's checkout was last worked on, in ms (Clone.lastEditAt). The Days column follows it when it is newer than `updated_at`, or when there is no pull request. */
  _lastEditAt?: number;
  /** Checkout rows: what the plugins say of the checkout (plugins.ts), drawn next to its status. */
  _pluginChips?: PluginChip[];
}

/**
 * The stable identity of a row, and the name every callback URL addresses it by.
 *
 * NOT just html_url, for two independent reasons. A Checkouts row is built with
 * `html_url: ''` and acquires one once its PR is discovered, so its clone path
 * is what identifies it — ALWAYS, or the row's name would change under the page
 * that rendered it. And the SECTION is part of the identity because it is part
 * of the prompt: one issue can sit in several sections at once, and each is a
 * different question with its own cached answer.
 */
export function rowKey(item: DashItem): string {
  return `${item.section}\0${item.section === 'checkout' ? item._checkoutPath : item.html_url}`;
}

/** What one judgement of a row produced. */
/** A row's status color: there are two, and only two. */
export type StatusClass = 'good' | 'bad';

/** A checkout with a terminal open whose status is red, and since when: the terminals page's "require action" list. */
export interface ActionRow {
  row: DashItem;
  since: number;
  /** The decisions it waits on (`report ask`), in the order they were asked: each a row of the Decisions list, opening its report. */
  asks: NextAsk[];
}

/**
 * The heading's corner on the dashboard and on a terminals page: the checkouts
 * that require action; when none does, a pull request to check out on a machine
 * with no terminal open (`idle`); and whether the dashboard says out loud a
 * checkout that turns red (`voice`).
 */
export interface Attention {
  rows: ActionRow[];
  idle: Todo | null;
  voice: boolean;
  /** The checked-out projects, each watched or not: only a watched one's checkouts are in `rows`, `idle` and the voice. */
  focus: { projects: { repo: string; checkouts: number; watched: boolean }[]; all: boolean };
}

/** The whole status of a main or master checkout with no work in it (cleanMain in github-service.ts): written by code, so its row has no prompt to open. */
export const CLEAN_MAIN = 'clean master/main checkout';

export interface AiVerdict {
  statusText: string;
  /** Green: no action needed from me now, it's cooking. Red: it needs my action. */
  statusClass: StatusClass;
  /** When the status shown was written: by an agent's status line, or by the in-depth judge. Absent: `at`. */
  statusAt?: number;
  /** A newer status is on its way: news came in, and the in-depth judge reads it. Never saved: no judge runs after a restart. */
  judging?: boolean;
  correspondence: CorrespondenceEntry[] | null;
  /** The AI judged my involvement trivial; the row is hidden as unimportant. */
  autoArchive: boolean;
  lastCommentAt: string | null;
  /** Every comment, review and review comment on the row, oldest first. */
  commentStamps: CommentStamp[];
  /** Everything else GitHub dates that someone other than me did to the row, oldest first — see Happening. */
  happenings: Happening[];
  /** Head branch and failing checks — '' and [] for an issue. */
  branch: string;
  headRefOid: string | null;
  failing: FailingCheck[];
  /** The checks as a whole — see CiState. */
  ci: CiState;
  /**
   * Three concrete things I could do next — set once the in-depth judge (opus by default,
   * run from a checkout of the PR) has answered, and statusText / statusClass
   * are then its words. null for a row nobody has checked out.
   */
  nextSteps: NextStep[] | null;
  /** Checkout rows: the branch against the head GitHub has. */
  divergeStatus?: DivergeStatus | null;
  /** The PR or issue as the prompt lays it out. The in-depth judge is handed the same text. */
  prContext: string;
  /**
   * What the prompt was built from. The prompt quotes the day count, so a row
   * that moved on is asking a different question — the service drops the
   * verdict the moment either of these no longer matches the row.
   */
  updatedAt: string;
  days: number;
  at: number;
  /**
   * The commits the row's checkouts had pushed (`origin/<branch>`, sorted, comma-joined) when
   * this verdict was taken: when they move, the PR has a new commit, and the row is judged again (pushDue).
   */
  pushed?: string;
}

/** When someone spoke on a row, and who. */
export interface CommentStamp {
  at: string;
  /** null when the author's account is gone. */
  by: string | null;
  /** Absent for a review: `gh pr view` reports no address for one. */
  url?: string;
  /** What was said; '' for a review with no text (a bare approval). */
  body: string;
  /** A review only: what it decided, as GitHub words it (APPROVED, CHANGES_REQUESTED, COMMENTED). */
  review?: string;
}

/**
 * What can happen on a row that the notifications list, each as GitHub dates it:
 * - `comment`: a comment or a review
 * - `mentioned`: a comment, or the description, that names me or a team of mine
 * - `review-requested`, `assigned`: of me or a team of mine
 * - `ci-failed`, `ci-passed`: the checks of the head commit of a PR of mine, as they finished
 * - `merged` … `commits`: the row moved on
 */
export const HAPPENINGS = ['comment', 'mentioned', 'review-requested', 'assigned', 'ci-failed', 'ci-passed',
  'merged', 'closed', 'reopened', 'ready', 'draft', 'force-pushed', 'commits'] as const;
export type HappeningKind = typeof HAPPENINGS[number];

/** Something dated that happened on a row. Comments are not kept as these: they are CommentStamps, read the same way. */
export interface Happening {
  what: HappeningKind;
  /** When, as GitHub says (ISO). */
  at: string;
  /** Who did it; null for CI, or an account that is gone. */
  by: string | null;
  /** `review-requested`: the team it was asked of, '' for me by name. `ci-failed`: the failing checks, comma-separated. `commits`: how many. '' otherwise. */
  detail: string;
}

/**
 * A PR's checks as one word: `failing` if any failed, else `pending` if any is
 * still running, else `passing`; `none` for an issue or a PR without checks.
 */
export type CiState = 'failing' | 'pending' | 'passing' | 'none';

// 'synced' and 'unsynced' render no chip — only the first four are in
// row-render.ts's DIVERGE_LABELS — but both are set at runtime, so both belong
// in the union.
export type DivergeStatus = 'ahead' | 'behind' | 'diverged' | 'no-remote' | 'synced' | 'unsynced';

/**
 * Everything the renderer needs from the GitHub side, already deduped, tagged
 * and aged. No CLI call is implied by reading this.
 */
export interface DashboardModel {
  username: string;
  /** When the underlying full pass landed, NOT when the page rendered. */
  fetchedAt: number;
  prs: DashItem[];
  issues: DashItem[];
  correspondence: DashItem[];
  /** The stacks (gh stack) the PRs of `prs` are in: the PR tables group them. */
  stacks: PrStack[];
}

/** PRs stacked on each other (gh stack), as the PR tables group them. Built by stacks.ts. */
/** Where one PR sits in its stack: `position` of `size`, the bottom PR being 1. */
/** A checkout hidden from the Checkouts tab, as the tray's Settings lists it. */
export interface HiddenCheckout {
  /** Its checkout id (`machine:path`): what `unhide` names. */
  id: string;
  /** The repo and the path, or the address of one no longer found. */
  label: string;
}

export interface StackPlace { position: number; size: number; number: number | null }

export interface PrStack {
  repo: string;
  /** GitHub's stack number. Null for a stack only a checkout here has, not yet submitted. */
  number: number | null;
  /** The branch the bottom PR goes into. */
  base: string;
  /** The PRs of the tables in it, by html_url, in stack order: the bottom one (next to `base`) first. */
  prs: string[];
  /** Where this machine's checkouts disagree with GitHub, each as the words its chip shows. */
  conflicts: string[];
}

/**
 * Where a clone lives, as ONE string: an absolute path on this machine, or
 * `ssh://host/absolute/path` on a machine reached over ssh. One string so that
 * it rides everything a path already rode — a row key, a callback URL, a
 * `clones` entry — and only the code that RUNS something has to take it apart.
 */
export function cloneAddr(host: string | null, path: string): string {
  return host ? `ssh://${host}${path}` : path;
}

export function parseCloneAddr(addr: string): { host: string | null; path: string } {
  const remote = addr.match(/^ssh:\/\/([^/]+)(\/.*)$/);
  return remote ? { host: remote[1]!, path: remote[2]! } : { host: null, path: addr };
}

/**
 * A checkout as EVERY dashboard names it: `<machine name>:<absolute path>`
 * (machine-name.ts). A clone address is relative to the server that made it —
 * a bare path is its own machine, an alias is its own ssh config — so it is
 * what runs commands; this is what is shown, stored in Settings, and put in a
 * link another dashboard may open. `nameOf` gives the name of an address's
 * host, null being the server's own machine.
 */
export function checkoutId(addr: string, nameOf: (host: string | null) => string): string {
  const { host, path } = parseCloneAddr(addr);
  return `${nameOf(host)}:${path}`;
}

/** A path on a machine as it is shown: the machine's name, then the path from `~/` when it is under `home`. */
export function shownPath(name: string, home: string, path: string): string {
  return `${name}:${home && (path === home || path.startsWith(home + '/')) ? '~' + path.slice(home.length) : path}`;
}

export function parseCheckoutId(id: string): { name: string; path: string } {
  const at = id.indexOf(':');
  if (at < 1) throw new Error(`Not a checkout id (machine:path): ${JSON.stringify(id)}`);
  return { name: id.slice(0, at), path: id.slice(at + 1) };
}

export interface Clone {
  /** A clone address — see cloneAddr(). */
  path: string;
  /** Where it is, as every dashboard shows it: `<machine>:~/path` (shownPath). */
  shown: string;
  /** The origin remote as the clone spells it, so a new clone on the same machine can reuse an address known to work there. '' when it has none. */
  originUrl: string;
  /** A linked worktree (`git worktree add`): its commits and branches live in the main one. */
  linked: boolean;
  currentBranch: string | null;
  dirty: boolean;
  changedFiles: string[];
  localHead: string | null;
  trackingHead: string | null;
  /** Whether the branch has commits its `origin/<branch>` does not. Merely behind it is no work of mine. False when origin has no such branch. */
  unpushed: boolean;
  /** When the checkout was last worked on, in ms: its newest commit, or a changed file saved after it. Null for a clone with no commit. */
  lastEditAt: number | null;
}

/** Clones by `owner/name`. */
export type CloneIndex = Map<string, Clone[]>;

export type ChipTone = 'green' | 'yellow' | 'blue' | 'red' | 'purple' | 'muted';

export interface ChipColors {
  color: string;
  bg: string;
  border: string;
}

export interface FailingCheck {
  name?: string;
  context?: string;
  detailsUrl?: string;
  targetUrl?: string;
}

/** One ssh host as the Checkouts tab lists it: something to connect to, or a connected machine and what its walk found. */
export interface SshHost {
  /** The ssh alias; for the two machines that are not ssh hosts (`kind` below), the machine's own name. */
  host: string;
  /** The name the machine gives itself (machine-name.ts), once known: what tells two aliases of one machine apart. */
  machine: string;
  /**
   * `dashboard`: the machine this dashboard runs on, the one doing the work.
   * `screen`: the machine whose screen shows this page, a display of this
   * dashboard (peer-link.ts) that is not one of its ssh hosts.
   * `ssh`: a host of ~/.ssh/config, connected or not.
   */
  kind: 'dashboard' | 'screen' | 'ssh';
  /** The page is being looked at on this machine. */
  viewer: boolean;
  connected: boolean;
  /** Clones the last walk found there; 0 until one has run. */
  clones: number;
  /** Why the last walk of a connected host failed, or null. Its clones are not shown while this is set. */
  error: string | null;
  /** Why the artifacts skill could not be installed there, or null — see skill-install.ts. */
  skillError: string | null;
  /**
   * A connected host, now: `ok` (walked), `connecting` (being walked, and not
   * walked well before, or failing), `unreachable` (the last walk failed; it is
   * tried again by itself). null for a host that is not connected.
   */
  state: SshState | null;
}

export type SshState = 'ok' | 'connecting' | 'unreachable';

/**
 * How busy a machine is, as its own tools say (host-load.ts): CPU in percent
 * (null until two looks were compared), the rest in kB. Free memory is what
 * can be had without swapping: Linux's MemAvailable, macOS's free, inactive,
 * speculative and purgeable pages. The disk is the one the home folder is on.
 */
export interface MachineLoad {
  cpu: number | null;
  memFree: number;
  memTotal: number;
  swapFree: number;
  swapTotal: number;
  diskFree: number;
  diskTotal: number;
}

/**
 * A machine's terminals and load, for the dialogs that show a host. The
 * terminals are tmux sessions of its checkouts; a checkout's terminals share
 * one state (terminal-activity.ts), so `active` counts those of checkouts at
 * work, `frozen` those standing still. `load` is null until the machine said.
 */
export interface HostLoad {
  /** The ssh alias, null for this machine. */
  host: string | null;
  terminals: { active: number; frozen: number; total: number };
  load: MachineLoad | null;
}

/** What the version check found, or null when there is nothing to report. */
export interface UpdateInfo {
  behind?: number;
  ahead?: number;
  local?: string;
  remote?: string;
  commits?: string[];
  /** The dashboard is on `branch`, not on main: the commits main has that it lacks. */
  main?: { branch: string; commits: string[] };
}

/**
 * A clone as the picker's scan reports it. NOT `Clone`: that is the STORED
 * shape from the walk. The scan adds `onPRBranch` and `divergeStatus`, and
 * reports `remoteHead` where the walk keeps `trackingHead`.
 */
export interface ScannedClone {
  path: string;
  shown: string;
  currentBranch: string | null;
  dirty: boolean;
  changedFiles: string[];
  onPRBranch: boolean;
  divergeStatus: DivergeStatus | null;
  localHead: string | null;
  remoteHead: string | null;
}

/** What a row shows about one clone its PR is checked out in. */
export type RowClone = Pick<ScannedClone, 'path' | 'shown' | 'dirty' | 'changedFiles' | 'divergeStatus'>;

/** What the scan found for one row. */
export interface Scan {
  clones: ScannedClone[];
  repo: string;
  branch: string | null;
  /** Where a new clone could go, as clone addresses: this machine first, then one per connected ssh host. Never empty. */
  cloneTargets: string[];
  /** Drawn from what was already known, before each clone was looked at: what is changed in it may be stale, and no divergence is known yet. */
  quick: boolean;
}

/** Column widths the user dragged, in percent of their table: by table (its sort key), then column (its class). */
export type ColumnWidthMap = Record<string, Record<string, number>>;

/** The kinds of row: each has its own columns, wherever a row of it is drawn. */
export const ROW_KINDS = ['Checkout', 'Pr', 'Issue', 'Correspondence'] as const;
export type RowKind = typeof ROW_KINDS[number];

/** The columns each kind of row has, by their class, in the order they start in. */
export const ROW_COLUMNS: Record<RowKind, readonly string[]> = {
  Checkout: ['repo-col', 'title-col', 'path-col', 'branch-col', 'status-col', 'artifacts-col', 'questions-col', 'ci-col', 'days-col'],
  Pr: ['state-col', 'repo-col', 'title-col', 'branch-col', 'status-col', 'ci-col', 'days-col'],
  Issue: ['repo-col', 'title-col', 'status-col', 'ci-col', 'days-col'],
  Correspondence: ['repo-col', 'title-col', 'status-col', 'ci-col', 'days-col'],
};

/**
 * How one kind of row lays out its columns, as the user set it from a row's
 * right-click menu: their order, the ones not shown, and the neighbours drawn
 * as one column, each pair `[a, b]` with b right after a in `order`.
 */
export interface ColumnLayout {
  order: string[];
  hidden: string[];
  joined: [string, string][];
}
export type ColumnLayouts = Record<RowKind, ColumnLayout>;
/** Every column shown, in its first order, none connected: the layout nobody has changed. */
export const DEFAULT_COLUMN_LAYOUTS: ColumnLayouts = {
  Checkout: { order: [...ROW_COLUMNS.Checkout], hidden: [], joined: [] },
  Pr: { order: [...ROW_COLUMNS.Pr], hidden: [], joined: [] },
  Issue: { order: [...ROW_COLUMNS.Issue], hidden: [], joined: [] },
  Correspondence: { order: [...ROW_COLUMNS.Correspondence], hidden: [], joined: [] },
};

/** The correspondence triage of one data directory, as the renderer reads it. */
export interface TriageState {
  archived: ItemMap;
  unimportant: ItemMap;
  markedImportant: string[];
  autoUnarchived: string[];
}

/** One quoted exchange under a correspondence row's status. */
export interface CorrespondenceEntry {
  author: string;
  text: string;
  /**
   * Link back to the comment on GitHub.
   *
   * Optional because it is not guaranteed to arrive: both prompts ASK claude for
   * it (`"url":"<comment URL>"` in ai-status.ts), but the model can omit it, and
   * entries cached before the field was requested have no url at all.
   */
  url?: string;
}

/**
 * One entry in the archive / unimportant maps, keyed by item url. Written by the
 * routes, read back by the new-comment check — the one piece of server state
 * both sides touch, so it lives here.
 */
export interface StoredItem {
  title: string;
  lastCommentAt: string | null;
  updatedAt?: string | null;
}
export type ItemMap = Record<string, StoredItem>;

export type PeriodValue = '7d' | '30d' | '90d' | 'all';

/** What a plugin's tab can show: one day, or the last 7 or 30 (plugin-periods.ts). */
export const PLUGIN_PERIODS = ['today', 'yesterday', '7d', '30d'] as const;
export type PluginPeriod = typeof PLUGIN_PERIODS[number];

/**
 * The groups the notification settings switch on and off, in the order they list them:
 * - `comment`: a comment or a review by someone else
 * - `new`: I am asked for something — a review request, a mention, an assignment
 * - `ci-failed`, `ci-passed`: the checks of a PR of mine finished
 * - `status`: the row moved on — merged, closed, reopened, draft or ready, pushed to
 */
export const DASH_EVENT_KINDS = ['comment', 'ci-failed', 'ci-passed', 'new', 'status'] as const;
export type DashEventKind = typeof DASH_EVENT_KINDS[number];

/** Which group each happening is switched with. */
export const KIND_OF: Record<HappeningKind, DashEventKind> = {
  comment: 'comment', mentioned: 'new', 'review-requested': 'new', assigned: 'new', 'ci-failed': 'ci-failed', 'ci-passed': 'ci-passed',
  merged: 'status', closed: 'status', reopened: 'status', ready: 'status', draft: 'status', 'force-pushed': 'status', commits: 'status',
};

/** How big the tray window is, each side in percent of the screen it opens on (its work area: no menu bar, no Dock). */
export interface TrayWindowShare { width: number; height: number }
export const TRAY_SHARE_MIN = 20;
export const TRAY_SHARE_MAX = 100;

/**
 * One notification: a Happening of a row on the dashboard, in the last 7 days,
 * by someone other than me — with the row it is about, whether I read it, and
 * what the AI made of it. Plain data; the wording is the renderer's.
 */
export interface DashEvent extends Omit<Happening, 'at'> {
  /** The same on every reading of the same happening: what a read mark and an AI answer are kept under. */
  key: string;
  /** When it happened on GitHub, in ms. */
  at: number;
  kind: DashEventKind;
  section: Section;
  repo: string;
  number: number;
  title: string;
  /** Where a click goes: the comment when GitHub gave it an address, otherwise the row. */
  url: string;
  /** `comment`, `mentioned`: what it says, word for word; '' for a mention in the description. */
  body: string;
  /** A review: what it decided (APPROVED, CHANGES_REQUESTED, COMMENTED). */
  review?: string;
  /** I marked it as read: it is listed under the read ones. */
  read: boolean;
  /** What the AI made of it: whether it needs me. Never there on a review request, which always does. */
  judged?: EventJudgement;
}

/** What `needsMe` answered about one event. */
export interface EventJudgement {
  /** An action is expected from me. One that expects none is listed apart, under "classified by AI as unimportant", and pops up nothing. */
  important: boolean;
  /** The action expected from me, or why there is none. */
  text: string;
  /** On a comment or a review: the conversation it belongs to, as a correspondence row quotes it; empty otherwise. */
  thread: CorrespondenceEntry[];
  /** The AI could not be asked, or failed: the event is shown, and the detail went to the dev console. */
  failed?: boolean;
}

/**
 * One notification, as the tray lists it, with the row it is about as the
 * dashboard draws it now. A row is drawn once per page (its cells are patched
 * by id): `drawn` is false on every notification about it but the first.
 */
export interface Notice {
  event: DashEvent;
  row: DashItem;
  drawn: boolean;
}

/** Which notifications a "mark as read" names: the one with `key`, or every unread one that happened up to `upTo` (the newest the page was showing). */
export type ReadMark = { key: string } | { upTo: number };

/** A step of a TODO that is finished. */
/** The verbs a checklist is changed with — by an agent's `scripts/todo` and by the in-depth judge alike. */
export const TODO_VERBS = ['add', 'done', 'rename', 'remove'] as const;
export type TodoVerb = (typeof TODO_VERBS)[number];
/** One change to a checklist. `to`: the new wording of a rename; the open item an add goes before ('' at the end); '' for done and remove. */
export interface TodoChange { verb: TodoVerb; item: string; to: string }

export interface DoneStep {
  title: string;
  /** When, in ms. */
  at: number;
  /** True when the in-depth judge found it finished; false when I ticked it. */
  auto: boolean;
}

/** One option for what to do next on a PR. */
export interface NextStep {
  /** A few words, imperative. */
  title: string;
  /** What exactly, where and why: files, people, commands. */
  detail: string;
}

/** One PR in the tray's TODO panel: what the in-depth judge made of it. */
/**
 * The groups of the TODO list, in their default order:
 * - `reply`: correspondence where someone asked me something and I have not answered
 * - `review`: pull requests I was asked to review
 * - `mine`: my own pull requests, and checkouts of branches that have none
 *
 * Each group lists its newest first. The order of the groups is a setting.
 */
export const TODO_GROUPS = ['reply', 'review', 'mine'] as const;
export type TodoGroup = typeof TODO_GROUPS[number];

export interface Todo {
  group: TodoGroup;
  repo: string;
  /** The PR's title, or the branch's name when it has no PR. */
  title: string;
  /** The PR's page, or '' for a branch that has none. */
  url: string;
  /** What the in-depth judge was asked about: names this TODO in a request. */
  subject: string;
  /**
   * `running`: the judge is at work, and `steps` are the previous answer's, if there was one.
   * `loading`: what its step is, is not known yet: the row is not judged, or its in-depth answer is not in.
   * `none`: nothing is checked out to judge in, so there are no steps: `checkoutTo` or `manual` is its box.
   */
  state: 'running' | 'ready' | 'failed' | 'loading' | 'none';
  /** A step done by hand — no AI names it: its title. Ticked, it is crossed out (in `done`). */
  manual?: string;
  /** The checklist items left to do, the one to take now first. Never a step that is in `done`. */
  steps: NextStep[];
  /** A checked-out TODO's checklist: how many of its items are ticked, of how many. Absent on one with no checkout. */
  checklist?: { done: number; total: number; items: { title: string; done: 'me' | 'judge' | null; added: 'me' | 'judge' | null }[] };
  /** The steps I ticked lately, the latest first: shown crossed out at the end of the TODO's group. Never one the judge found done. */
  done: DoneStep[];
  /** The row the TODO list draws under it: the checkout's own row when it is checked out (state is not `none`), the PR's or issue's row otherwise. */
  row: DashItem;
  /**
   * A PR checked out nowhere: the free clone of its repo it can be checked
   * out to, on the least busy machine. Absent when no clone is free: then `manual`.
   */
  checkoutTo?: { addr: string; host: string; path: string };
  /**
   * A review request whose status could not be judged: the error, whole. Its
   * TODO is then one step, "Review PR manually" (MANUAL_REVIEW), done when ticked.
   */
  failure?: string;
}

/** The one step of a review request the AI could not read. */
export const MANUAL_REVIEW = 'Review PR manually';

/**
 * Every prompt a person can edit, by the name its signal, file and URL carry.
 * One per agent per scenario:
 * - the four `*Status` / `*Correspondence`: the judge behind every row
 * - `deepJudge`, `nextSteps`: the in-depth judge that runs inside a checkout
 * - `reviewSteps`: its steps instead of `nextSteps` when the checkout is a PR my review was asked for
 * - `terminalName`: the model that names a tmux terminal
 * - `artifacts`: what the agents working in a checkout are told to attach — the user's part of the installed skill
 * - `needsMe`: whether a notification expects an action from me
 */
/** The stop hook's checks, one prompt each: CHECKS in the skill's scripts/hooks/checks.ts names the same ids (check-invariants holds them equal). */
export const CHECK_PROMPT_IDS = ['stopUnanswered', 'stopNeeds', 'stopStalling', 'stopAttachmentRequired', 'stopCoopWrite', 'reportDecision'] as const;
export type CheckPromptId = typeof CHECK_PROMPT_IDS[number];
export const isCheckPrompt = (id: string): id is CheckPromptId => (CHECK_PROMPT_IDS as readonly string[]).includes(id);
export const PROMPT_IDS = ['prStatus', 'prCorrespondence', 'issueStatus', 'issueCorrespondence', 'deepJudge', 'nextSteps', 'reviewSteps', 'terminalName', 'artifacts', 'askHook', ...CHECK_PROMPT_IDS, 'needsMe'] as const;
export type PromptId = typeof PROMPT_IDS[number];
/** A prompt a plugin declared (shared/plugin.ts): `plugin_<plugin>_<its id>`, letters, digits and `_` only, so it is a signal key like the others. */
export type PluginPromptId = `plugin_${string}`;
/** Any prompt the editor can open: a built-in one, or a plugin's. */
export type AnyPromptId = PromptId | PluginPromptId;

/** One saved state of a prompt. Versions are only ever added: restoring an old one saves it again as the newest. */
export interface PromptVersion {
  /** 0 is the built-in text; saves count up from 1. */
  n: number;
  /** When it was saved, in ms; null for the built-in. */
  at: number | null;
  text: string;
  /** The version this one was restored from, or null for an edit. */
  restoredFrom: number | null;
}

/** A stretch of a prompt's fixed text: the wording every row gets, or (`data`) what was put in for one row — or the `‹…›` line standing for it. */
export interface PromptPart { text: string; data: boolean }

/** A prompt as its editor shows it: its whole history, and the fixed part of the prompt around it. */
/** The models the dashboard can ask, as `claude --model` takes them. */
export const MODELS = ['haiku', 'sonnet', 'opus'] as const;
export type ModelName = typeof MODELS[number];

/**
 * Every question the dashboard puts to claude, each with a model of its own:
 * the four row judges, the in-depth judge (with its next steps), the status
 * updates read from a checkout's terminals, the terminal namer, the guess
 * behind a `bad` button, and the one that reads a notification.
 */
export const AI_JOBS = ['prStatus', 'prCorrespondence', 'issueStatus', 'issueCorrespondence', 'deepJudge', 'stallCheck', 'terminalName', 'badRule', 'needsMe'] as const;
export type AiJob = typeof AI_JOBS[number];

/** One model picker: which question, what the dialog calls it, and the model it is sent to now. */
export interface ModelPick { job: AiJob; label: string; model: ModelName }

export interface PromptDoc {
  id: AnyPromptId;
  /** The model this prompt is sent to; null for a prompt no model of the dashboard's reads (the skill's). */
  model: ModelName | null;
  /** The model pickers the dialog shows: this prompt's, and any other question that shares its row or cell. */
  models: ModelPick[];
  /** How many characters each text that status's AI writes may have; null for a prompt that writes no status. */
  limit: number | null;
  title: string;
  /** Which agent reads it, and when. */
  usedBy: string;
  /** The `{name}` placeholders the text may use. */
  placeholders: string[];
  /** What a save sets off. */
  onSave: string;
  /** Development only: a save also becomes the built-in text, in the source (server/data/prompt-defaults.ts). */
  asDefault: boolean;
  /** Oldest first; the last one is in use. Never empty: [0] is the built-in. */
  versions: PromptVersion[];
  /** What the agent is sent before and after the editable text, cut where wording ends and data begins. Not editable. */
  before: PromptPart[];
  after: PromptPart[];
  /** True when that text carries the data of the row, checkout or terminal the dialog was opened from; false when `‹…›` stands where the data goes. */
  filled: boolean;
  /** How the answer's shape is enforced when the prompt itself does not say; '' when it does. */
  format: string;
  /** The other editable texts sent in the same prompt. */
  sameRun: { id: PromptId; title: string }[];
}

/** How the dashboard shows an artifact, decided by its file's extension. */
export type ArtifactKind = 'text' | 'image' | 'html' | 'other';

/** Something an agent attached to a checkout — see server/data/artifacts.ts. */
export interface Artifact {
  /** Sorts by time: `artifact add` starts it with the UTC second. */
  id: string;
  title: string;
  /** The file's name, already reduced to letters, digits, `.`, `_` and `-`. */
  file: string;
  /** Where the kept copy of the file is on the checkout's machine, absolute. */
  path: string;
  /**
   * What its link opens, as a path inside the artifact's directory:
   * `dir/<name>` — the file where it was attached from, through the link to
   * its folder, so what sits next to it loads too — for the newest version of
   * a file attached by path; `file/<name>`, the kept copy, for anything else.
   */
  open: string;
  /** Where the file was attached from: from the checkout's root when it is inside it, absolute when not, a bare name for piped input. */
  source: string;
  kind: ArtifactKind;
  /** ISO time, UTC. */
  created: string;
  /** The commit the checkout was on, and its branch. */
  commit: string;
  branch: string;
  /** Files `git status` listed at that moment. */
  changedFiles: number;
  bytes: number;
  /**
   * ISO time, UTC: when the user last typed in a terminal of the checkout, as
   * of attaching. Whatever was attached before it, they have seen. Empty
   * where there was no tmux to ask.
   */
  seen: string;
  /** The tmux session it was attached from, by its name then — where a question about it waits. Empty outside tmux. */
  terminal: string;
  /** That session's id and start time (`$3@1796727089`), which no other session ever has: what its artifacts are grouped by. Empty outside tmux. */
  terminalId: string;
  /** The user pressed "hide" on it. */
  hidden: boolean;
  /**
   * The user's question this artifact answers. Its file is the answer, in Markdown.
   */
  question: string;
  /** Registered question or reply answered by this artifact. Empty on legacy answers. */
  questionId: string;
  /** The user sent text on this decision, separately from their pick. */
  chatQuestion: boolean;
  /** A question's answer, its first bytes as Markdown source: what its line shows before the answer is opened. Empty for any other artifact. */
  answerHead: string;
  /**
   * Attaching a file under a name its terminal already has an artifact for is
   * a new VERSION of that artifact: 1 for the first, counting up. `versions` is
   * how many there are, so the newest one has `version === versions`.
   */
  version: number;
  versions: number;
  /** A decision report an agent asked with `report ask` (its `ask` file); null for any other artifact. */
  ask: ReportAsk | null;
  /** The user's pick or words for it (its `answer` file), as the waiting agent reads them; empty while none. */
  answer: string;
  /** Its `report ask` process is alive and has no answer yet: an agent is blocked on my pick. */
  waiting: boolean;
  /** Its place in the chain of its terminal's decisions, behind the one the user sees (hooks/chain.ts of the skill): no page lists it. 0: not queued. */
  queued: number;
  /** Answered, and the page waits for its agent to say what is next. */
  held: boolean;
  /** Its agent was in the middle of a turn when the user answered: no quick reply is expected. */
  busy: boolean;
  /** An answer the user replied to (its `replied` mark): the agent's next answer, a new artifact, has not come yet. */
  replied: boolean;
  /** Not attached: a question the user typed in a terminal, before its answer. Only the Questions column draws it. */
  unanswered: boolean;
  /** Not attached: something the user asked to be done, `question`, and its status in the agent's words. Drawn with the questions. */
  task?: string;
  /** Set with `task`. */
  taskState?: 'pending' | 'done' | 'cancelled';
  /** The user's message a task was asked in. None for one its agent listed itself. */
  taskWords?: string;
  /** A decision report's chat starts here (ISO time): `report ask` found its earlier lines about another decision. Empty: from its first version. */
  chatSince: string;
}

/** What `report ask` writes next to the report it asks about: what the dashboard needs to take a pick for it. */
export interface ReportAsk {
  /** Shared by versions of one decision. Older asks use chatSince. */
  thread?: string;
  /** The report's key: random, the same for all its versions, written into its page too. A pick without it is thrown away. */
  key: string;
  /** The report's title: the question. */
  question: string;
  /** What the report says the question is about. None in one asked before 2026-12-26. */
  problem?: string;
  options: { key: string; name: string }[];
  /** The waiting `report ask` process on the checkout's machine. Gone: the decision takes no pick (read-only). */
  pid: number;
}

/** A decision waiting for a pick, as a page goes to it: its checkout (the id an artifact's path carries), its artifact and the file it opens. */
export interface NextAsk {
  checkout: string; id: string; open: string; question: string;
  /** The checkout's folder name, as a button that opens the decision names where it is. */
  where: string;
}

/** A decision that waits for a pick, as "Other decisions" on another decision's page lists it. */
export interface OtherAsk extends NextAsk {
  /** The terminal of the agent that asks. */
  terminal: string;
  /** What it is about, shown as its tab is pointed at. */
  problem: string;
  /** It is of that page's own checkout. */
  here: boolean;
}

/** A decision report's page, as the dashboard sees it: whether a pick is taken for it. */
export interface PickState {
  /** The decision, the same for all its versions: what the user typed and did not send is kept under it, so a new version opens with it. */
  decision: string;
  /** Its project's nickname: the page's tab reads `<project>:<question>`. */
  project: string;
  /** A question entered on this report is still waiting for its response. */
  questionPending?: boolean;
  /** The agent still owes an answer to the user's words: it said nothing, or only "On it: …". */
  awaitsReply: boolean;
  state: 'pending' | 'answered' | 'replaced' | 'ended' | 'stopped';
  /** The user answered here, and the agent has not said yet what is next. After a pick without words, only of an agent that was free then. */
  held: boolean;
  /** What the agent said last to the words the user typed here, its first lines: shown where the page waits for the next question. */
  reply: string;
  /** How many messages of the user's here wait for this decision's machine, which cannot be reached. */
  late: number;
  /** How often that machine was tried for the oldest of them, and not reached. */
  lateTries: number;
  /** How many messages of the agent's stand in the decision's chat, every version's: an open chat draws itself again when one is added. */
  agentMessages: number;
  /** Decisions of this report's checkout still waiting for a pick, this one included: Next shows only at 0. */
  pendingHere: number;
  /** Every other decision that waits for a pick: this checkout's first, then the oldest first, so a new one moves none above it. */
  others: OtherAsk[];
  /** This checkout's status: the page's tab icon, a red or green dot ('' before it has one). */
  status: StatusClass | '';
  /** This version's answer, when answered. */
  answer: string;
  /** The newest version's number, when replaced. */
  newest: number;
}

/** A decision report's "Chat about it" (`reportChat`): what was said, oldest first, and whether words can still be sent (it waits for a pick). */
export interface ReportChat {
  /** As PickState's. */
  decision: string;
  pending: boolean;
  /** Words can be sent: it waits for a pick, or its agent has not answered the last ones yet. */
  open: boolean;
  /** As PickState's: the agent's answer is a few seconds away. */
  held: boolean;
  posts: QuestionThread['posts'];
}

/**
 * An artifact, the checkout it is attached to, the terminal it came from, and
 * whether it is fresh: the newest version of its file, attached close to its
 * terminal's newest artifact and after the user last typed there. Everything
 * else — superseded versions, what an earlier stretch of work left — is older.
 */
/** An answer an agent is writing right now: the question it answers, and its text so far. */
export interface Writing { question: string; text: string }

/** A question's thread on the dashboard: its answers and the user's replies, oldest first (`threadOf`). */
export interface QuestionThread {
  /** The newest answer: the one a reply goes into. */
  row: ArtifactRow;
  posts: { who: 'agent' | 'user'; at: number; /** When it was written, where `at` is only its place in the order: an answer stands right after its question. */ written?: number; text: string; pending?: boolean; /** A reply's, as its answer names it. */ id?: string }[];
}

export interface ArtifactRow {
  /** The checkout, as a clone address: what this dashboard reads it through. */
  addr: string;
  /** The checkout, as every dashboard names it (checkoutId): what a link and a callback carry, so one made here opens on another. */
  checkout: string;
  artifact: Artifact;
  fresh: boolean;
  /** The terminal it was attached from, as the Artifacts column heads its group: the session's name now, or as it was. */
  group: string;
  /** That terminal has ended. */
  terminated: boolean;
  /** A decision report asked with `report ask` that still waits for my pick: it blocks its agent, so it is never under "older". */
  pending: boolean;
}

/** A checkout's artifacts by the terminal they were attached from: each live terminal's under its tmux session id; those of terminals that ended, or attached outside tmux, apart. Newest first. */
export interface TerminalArtifacts {
  byTerminal: Record<string, ArtifactRow[]>;
  ended: ArtifactRow[];
}

/** Whether the terminals of a checkout are being worked in: their screens changed within the last minute, or stood still. */
export type TerminalActivityState = 'active' | 'frozen';

/** The checkouts that have a terminal, as clone addresses, by what their terminals are doing. */
export interface TerminalActivities {
  active: string[];
  frozen: string[];
}

/** A branch of a "change branch" dialog, and every other checkout that is on it. */
export interface BranchChoice {
  name: string;
  /** The checkouts on it, worktrees of this repository first: each one's address, and where it is as the dashboard shows it. */
  at: { addr: string; shown: string }[];
  /** Another worktree of the same repository is on it: git lets one of them have a branch at a time. */
  taken: boolean;
  /** That worktree's row, whose delete frees the branch. Null for the main worktree, which holds the others' commits, and for one the dashboard does not list. */
  deleteKey: string | null;
}

/** What a checkout row's "change branch" dialog offers: the branch it is on (null when detached), and every other it could be on. */
export interface CheckoutBranches {
  /** Where a new worktree would go, as a clone address: the dialog suggests it, and the user may change it. */
  worktreeAt: string;
  current: string | null;
  branches: BranchChoice[];
}

/** What deleting a checkout takes with it, for its question. */
export interface CheckoutLoss {
  changedFiles: number;
  /** A linked worktree: its branch (null when detached), and where its main one is, which keeps the commits. */
  linked: { branch: string | null; mainAt: string } | null;
  /** The linked worktrees of a main one, which stop working without it. */
  dependents: string[];
  /** Those inside its own folder, which are deleted with it, and how many uncommitted files each has. */
  inside: { shown: string; changedFiles: number }[];
}

/** What the terminals page of a checkout shows. */

export interface TerminalList {
  sessions: TmuxSession[];
  /** The checkout's machine has no tmux: the one command that installs it there, and the dashboard's machine by name. Null when it has. */
  install: { command: string; dashboard: string } | null;
}

/** A tmux session that belongs to a checkout, as the terminals page lists it. */
/** A draft Claude Code holds put aside (Ctrl+S): what it says ('' when nobody saw it), and whether the input box has room to take it back. */
export interface DraftAside { text: string; room: boolean }

/** An answer of the user's that did not reach its agent (server/data/outbox.ts). */
export interface UnsentAnswer { id: string; addr: string; terminalId: string; title: string; /** Enter was pressed, and its agent did not say it has it. */ typed: boolean; /** The machine it waits for, which cannot be reached. */ away?: string; /** That machine is back and did not take it: why. */ refused?: string }

/** Words typed in a decision's chat that wait for its machine, which cannot be reached. */
export interface LateChat { machine: string; tries: number; words: { text: string; files: number }[] }

/** A file attached, pasted or dropped into a chat, as the page sends it with the words: when it was put in (their order), its name on the user's computer and its bytes, a `data:` address. */
export interface ChatFile { at: number; name: string; url: string }

/** What a chat shows as a picture, by its name. Any other file of a chat is a link that saves it. */
export const CHAT_PICTURE = /\.(png|jpe?g|gif|webp)$/i;

/** What the user may leave out of what the dashboard installs: the skills and hooks, its terminals in VS Code, and both on the ssh hosts. */
export interface SetupChoice { skills: boolean; vscode: boolean; hosts: boolean }
export type SetupPart = keyof SetupChoice;

/** What the dashboard installs, as the tray's Settings show it. */
export interface AgentSetupView {
  /** The user's three ticks; null on a dashboard that asks nobody (the twin servers). */
  choice: SetupChoice | null;
  /** This machine first, then each connected ssh host: what belongs there, and what is being done to it (null: nothing now). */
  machines: { machine: string; state: 'working' | 'failed' | null; has: { skills: boolean; vscode: boolean }; error: string | null }[];
}

export interface TmuxSession {
  /** tmux's own id (`$3`): stable for the life of the session, whatever it is renamed to. */
  id: string;
  name: string;
  /** The pane the page shows and types into: the active one. */
  pane: string;
  /** Still under the name it was created with, waiting for something to be named after. */
  placeholder: boolean;
  /** The user typed its name: the AI leaves it alone until the user clears it. */
  typed: boolean;
  /** Its agent named it after itself (the skill's scripts/agents/who.sh): the AI leaves it alone, and nothing is offered to clear. */
  agentNamed: boolean;
}

/**
 * What checking another branch out in a checkout would end: its stretch of
 * work. Asked about once, before anything is done, while a terminal is open, the
 * agents wrote to their log, or there are artifacts.
 */
/**
 * What a branch change does with one part of the stretch of work in the
 * checkout: `ask` while there is any, `end` it (the user agreed), or `keep` it
 * on the new branch.
 */
export type LeaveWork = 'ask' | 'end' | 'keep';

/**
 * A branch change's one question, answered in three parts: the terminals with
 * the agents' log and TODO list; the artifacts with their reports;
 * the changed files, which `end` resets.
 */
export interface BranchLeave {
  terminals: LeaveWork;
  artifacts: LeaveWork;
  changes: LeaveWork;
}

export interface StretchOfWork {
  /** Open tmux sessions: they are killed. */
  sessions: TmuxSession[];
  /** How many artifacts are attached: they are deleted. */
  artifacts: number;
  /** How many files git tracks are changed: they come along to the new branch, unless the user asks for a reset. */
  changes: number;
  /** Whether the agents' cooperation log has anything in it: deleted too, with the status line. */
  log: boolean;
}

/** One line of a diff: unchanged, added, removed, or a gap — a run of unchanged lines left out, `text` saying how many. */
export interface DiffLine {
  kind: ' ' | '+' | '-' | '@';
  text: string;
}

/**
 * The agents' global instructions, `~/.claude/CLAUDE.md`: not a skill, but kept
 * the same on every machine the same way, as one more item of one file.
 */
export const GLOBAL_INSTRUCTIONS = '~/.claude/CLAUDE.md';

/** A file of a skill that is not the same on this machine and on an ssh host. */
export interface SkillFileDifference {
  path: string;
  /** When it was last changed on each side, in seconds; null where the file does not exist. */
  here: number | null;
  there: number | null;
  /**
   * How the host's text turns into this machine's. Only on the dialog's copy
   * (see SkillSync.detail); null there for a file that is not text or is too large.
   */
  diff?: DiffLine[] | null;
  /**
   * The file as "resolve manually" splits it: runs both copies share, and
   * between them each place they differ (a hunk), the host's lines against this
   * machine's. Only on the dialog's copy; null for a file that is not text or
   * is too large, which cannot be resolved by hand.
   */
  hunks?: SkillSegment[] | null;
}

/** Which copy's lines a hunk keeps: the host's (left), this machine's (right), or both, the host's first. */
export const HUNK_PICKS = ['left', 'right', 'both'] as const;
export type HunkPick = typeof HUNK_PICKS[number];

/** A run of a file both copies share, or a hunk: where they differ, with the pick it starts on. */
export type SkillSegment = { same: string[] } | { left: string[]; right: string[]; pick: HunkPick };

/**
 * Which copy changed since the two last agreed (were identical, as a scan saw
 * them): one side, both — a copy either way would lose the other's edit — or
 * null when they have never been seen to agree.
 */
export type SkillChange = 'here' | 'there' | 'both' | null;

/** A skill (or GLOBAL_INSTRUCTIONS) that is not the same on this machine and on one ssh host. */
export interface SkillDifference {
  skill: string;
  /** Whether each side has the skill at all. */
  here: boolean;
  there: boolean;
  /** Which side changed one of the differing files last. */
  newer: 'here' | 'there';
  /** Which side changed it since the two last agreed. */
  changed: SkillChange;
  /**
   * What the resolver preselects: copy from the only side that changed it
   * since they last agreed; for a skill only one side has, copy it to the side
   * that lacks it; where both changed it, or there is no record of who did,
   * resolve it manually, hunk by hunk. Where a file of it cannot be resolved by
   * hand (not text, too large): a clean merge when both changed it, else copy
   * from the newer side when nobody knows who did, else nothing ('', decide
   * later). Never a delete, and never applied without the user's Apply.
   */
  recommended: 'push' | 'pull' | 'manual' | 'merge' | '';
  /**
   * Only on the dialog's copy: whether the two copies merge into one that
   * keeps both sides' edits, and the files where they overlap. A merge with no
   * record of the last agreed copy keeps every line either side has. Null when
   * a merge is not on offer: one side lacks the skill.
   */
  merge?: { clean: boolean; conflicts: string[]; guessed: boolean } | null;
  /** Only the files that differ. */
  files: SkillFileDifference[];
  /** Names this exact state of the two copies: a decision applies to it and to nothing later. */
  signature: string;
}

/** Every skill that differs between this machine and one ssh host: what one resolver dialog is about. */
export interface HostSkills {
  host: string;
  /** The dashboard's own machine, by name: the other side of every difference. */
  here: string;
  skills: SkillDifference[];
}

/**
 * What to do about one differing skill: copy it to the host (`push`) or from
 * it (`pull`), resolve it hunk by hunk (`manual`), merge the two into one on
 * both, delete it on one side, or leave
 * the two copies as they are.
 */
export const SKILL_ACTIONS = ['push', 'pull', 'manual', 'merge', 'delete-there', 'delete-here', 'ignore'] as const;
export type SkillAction = typeof SKILL_ACTIONS[number];

/** One row of the resolver, decided. */
export interface SkillDecision {
  skill: string;
  signature: string;
  action: SkillAction;
  /** `manual` only: each hunk's pick, by file then hunk, in the order SkillFileDifference.hunks has them. */
  picks?: HunkPick[][];
}


/**
 * A port a checkout asked to show the user (`scripts/ports`): where the user's
 * browser opens it. On an ssh host it is forwarded (ssh -L) to a port of this
 * machine, the same number when that one is free.
 */
export interface PortForward {
  /** The port on the checkout's machine. */
  port: number;
  /** Who asked: an agent's name, or `user`. */
  by: string;
  /** Where this machine's browser opens it; null while it is not open. */
  url: string | null;
  /** `open`; `opening` while ssh connects; `failed` with why, tried again at the next round. */
  state: 'open' | 'opening' | 'failed';
  error?: string;
}
