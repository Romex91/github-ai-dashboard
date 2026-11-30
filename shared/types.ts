// The contract between the data service, the renderer and the routes.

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
  /** The AI's answer. Absent until judged, and dropped when the row moves on. */
  ai?: AiVerdict;
  /**
   * The last attempt to judge this row failed. Kept on the ROW, so any later
   * redraw of it says "failed" — a row without a verdict otherwise reads
   * "loading..." for ever, since it only asks for one the first time it is seen.
   */
  aiFailed?: boolean;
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
  _checkoutDirty?: boolean;
  _checkoutChangedFiles?: number;
  /** True for a default branch, where an AI status would be meaningless. */
  _checkoutSkipAI?: boolean;
  /** The local view, before the AI pass compares the branch with GitHub's. */
  _checkoutDivergeStatus?: DivergeStatus | null;
  /** True once the AI pass found this checkout's PR and wrote it onto the row. */
  _checkoutPRDiscovered?: boolean;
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
export interface AiVerdict {
  statusText: string;
  statusClass: string;
  correspondence: CorrespondenceEntry[] | null;
  /** The AI judged my involvement trivial; the row is hidden as unimportant. */
  autoArchive: boolean;
  lastCommentAt: string | null;
  /** Every comment, review and review comment on the row, oldest first. */
  commentStamps: CommentStamp[];
  /** Head branch and failing checks — '' and [] for an issue. */
  branch: string;
  headRefOid: string | null;
  failing: FailingCheck[];
  /** The checks as a whole — see CiState. */
  ci: CiState;
  /**
   * Three concrete things I could do next — set once the in-depth judge (opus,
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
}

/** When someone spoke on a row, and who. */
export interface CommentStamp {
  at: string;
  /** null when the author's account is gone. */
  by: string | null;
  /** Absent for a review: `gh pr view` reports no address for one. */
  url?: string;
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

export interface Clone {
  /** A clone address — see cloneAddr(). */
  path: string;
  /** The origin remote as the clone spells it, so a new clone on the same machine can reuse an address known to work there. */
  originUrl: string;
  currentBranch: string | null;
  dirty: boolean;
  changedFiles: string[];
  localHead: string | null;
  trackingHead: string | null;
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

/** An IDE the host has on its PATH, as a row's IDE buttons list it. */
export interface Ide {
  name: string;
  cmd: string;
  /** Can it open a folder on another machine over ssh? Only these get a button on a remote clone. */
  remote: boolean;
}

/** One ssh host as the Checkouts tab lists it: something to connect to, or a connected machine and what its walk found. */
export interface SshHost {
  host: string;
  connected: boolean;
  /** Clones the last walk found there; 0 until one has run. */
  clones: number;
  /** Why the last walk of a connected host failed, or null. Its clones are not shown while this is set. */
  error: string | null;
  /** Why the artifacts skill could not be installed there, or null — see skill-install.ts. */
  skillError: string | null;
}

/** What the version check found, or null when there is nothing to report. */
export interface UpdateInfo {
  behind?: number;
  ahead?: number;
  local?: string;
  remote?: string;
  commits?: string[];
}

/**
 * A clone as the picker's scan reports it. NOT `Clone`: that is the STORED
 * shape from the walk. The scan adds `onPRBranch` and `divergeStatus`, and
 * reports `remoteHead` where the walk keeps `trackingHead`.
 */
export interface ScannedClone {
  path: string;
  currentBranch: string | null;
  dirty: boolean;
  changedFiles: string[];
  onPRBranch: boolean;
  divergeStatus: DivergeStatus | null;
  localHead: string | null;
  remoteHead: string | null;
}

/** What a row shows about one clone its PR is checked out in. */
export type RowClone = Pick<ScannedClone, 'path' | 'dirty' | 'changedFiles' | 'divergeStatus'>;

/** What the scan found for one row. */
export interface Scan {
  clones: ScannedClone[];
  repo: string;
  branch: string | null;
  /** Where a new clone could go, as clone addresses: this machine first, then one per connected ssh host. Never empty. */
  cloneTargets: string[];
}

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

/**
 * What can happen to a row that is worth telling a person:
 * - `new`: it arrived through someone else's action — a review request, a mention, an assignment
 * - `comment`: someone other than me commented or reviewed
 * - `ci-failed`: a check started failing on a PR of mine
 * - `ci-passed`: every check on a PR of mine is green, after failing or running
 * - `status`: the row moved on GitHub and its verdict changed colour, with none of the above
 *
 * In the order the settings list them.
 */
export const DASH_EVENT_KINDS = ['comment', 'ci-failed', 'ci-passed', 'new', 'status'] as const;
export type DashEventKind = typeof DASH_EVENT_KINDS[number];

/** Something that happened to a row, as the service noticed it. Plain data; the wording is the renderer's. */
export interface DashEvent {
  /** Rises with every event and never repeats, across restarts too: a reader asks for "everything after N". */
  id: number;
  /** When the service noticed, in ms. Up to one refresh later than it happened. */
  at: number;
  kind: DashEventKind;
  section: Section;
  repo: string;
  number: number;
  title: string;
  /** Where a click goes: the newest comment for `comment` when GitHub gave it an address, otherwise the row. */
  url: string;
  statusText: string;
  /** `comment` only: who wrote the newest one. */
  by: string | null;
  /** `comment` only: how many arrived since the last look; 0 otherwise. */
  comments: number;
  /** `ci-failed` only: the names of the failing checks. */
  checks: string[];
}

/** One option for what to do next on a PR. */
export interface NextStep {
  /** A few words, imperative. */
  title: string;
  /** What exactly, where and why: files, people, commands. */
  detail: string;
}

/** One PR in the tray's TODO panel: what the in-depth judge made of it. */
export interface Todo {
  repo: string;
  number: number;
  title: string;
  url: string;
  /** The checkout the judge ran in — a clone address, see cloneAddr(). */
  clone: string;
  /** `running`: the judge is at work, and `steps` are the previous answer's, if there was one. */
  state: 'running' | 'ready' | 'failed';
  statusClass: string;
  steps: NextStep[];
}

/**
 * Every prompt a person can edit, by the name its signal, file and URL carry.
 * One per agent per scenario:
 * - the four `*Status` / `*Correspondence`: the haiku judge behind every row
 * - `deepJudge`, `nextSteps`: the opus judge that runs inside a checkout
 * - `terminalName`: the haiku that names a tmux terminal
 */
export const PROMPT_IDS = ['prStatus', 'prCorrespondence', 'issueStatus', 'issueCorrespondence', 'deepJudge', 'nextSteps', 'terminalName'] as const;
export type PromptId = typeof PROMPT_IDS[number];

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
export interface PromptDoc {
  id: PromptId;
  title: string;
  /** Which agent reads it, and when. */
  usedBy: string;
  /** The `{name}` placeholders the text may use. */
  placeholders: string[];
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
  /** Where the file is on the checkout's machine, absolute. */
  path: string;
  kind: ArtifactKind;
  /** ISO time, UTC. */
  created: string;
  /** The commit the checkout was on, and its branch. */
  commit: string;
  branch: string;
  /** Files `git status` listed at that moment; their diff is kept with the artifact. */
  changedFiles: number;
  bytes: number;
  /**
   * Attaching a file under a name the checkout already has an artifact for is
   * a new VERSION of that artifact: 1 for the first, counting up. `versions` is
   * how many there are, so the newest one has `version === versions`.
   */
  version: number;
  versions: number;
}

/** An artifact with its text, when it is one that is read and not looked at. */
export interface ShownArtifact extends Artifact {
  text: string | null;
}

/** One line of the Artifacts tab: an artifact, the checkout it is attached to, and whether it is fresh. */
export interface ArtifactRow {
  /** The checkout, as a clone address. */
  addr: string;
  artifact: Artifact;
  fresh: boolean;
}

/**
 * A checkout's artifacts as the dialog shows them. `fresh` is what the latest
 * stretch of work produced: the newest version of each artifact attached close
 * to the newest one of all. Everything else — superseded versions, and what an
 * earlier stretch left — is `older`, which is only read when asked for.
 */
export interface ArtifactList {
  fresh: ShownArtifact[];
  /** null: not asked for. */
  older: ShownArtifact[] | null;
  olderCount: number;
}

/** What the terminals dialog of a checkout shows. */
export interface TerminalList {
  sessions: TmuxSession[];
  /** The checkout's machine has no tmux: the one command that installs it there. Null when it has. */
  install: string | null;
}

/** A tmux session that belongs to a checkout, as the terminals dialog lists it. */
export interface TmuxSession {
  /** tmux's own id (`$3`): stable for the life of the session, whatever it is renamed to. */
  id: string;
  name: string;
  /** The pane the page shows and types into: the active one. */
  pane: string;
  /** Still under the name it was created with, waiting for something to be named after. */
  placeholder: boolean;
}

/**
 * One version of one file of a skill, as some machines hold it. A machine is
 * named by its ssh host, and '' is the machine the dashboard runs on.
 */
export interface SkillFileVersion {
  /** What tells versions apart: the file's checksum and size, or 'absent'. */
  id: string;
  machines: string[];
  /** When it was last changed, in seconds — the newest among those machines; null for 'absent'. */
  mtime: number | null;
}

/** One line of a diff: unchanged, added, removed, or a gap between two hunks. */
export interface DiffLine {
  kind: ' ' | '+' | '-' | '@';
  text: string;
}

/** A file of a skill that is not the same on every machine. */
export interface SkillFileConflict {
  path: string;
  /** Newest first, 'absent' last. The first one is what the picker preselects. */
  versions: SkillFileVersion[];
  /**
   * How each older version differs from the newest, by version id. Only on the
   * dialog's copy (see SkillSync.detail); null there for a binary or huge file.
   */
  diffs?: Record<string, DiffLine[] | null>;
}

/** Machines whose copies of a skill are identical. */
export interface SkillVariant {
  machines: string[];
  /** True when these machines do not have the skill at all. */
  missing: boolean;
}

/** A skill that is not the same on every machine. */
export interface SkillConflict {
  skill: string;
  /** Every machine compared, this one ('') first. */
  machines: string[];
  variants: SkillVariant[];
  /** Only the files that differ. */
  files: SkillFileConflict[];
  /**
   * The machines that hold the newest version of EVERY differing file — the
   * plain "one copy is ahead, the rest are behind" case — or null when the
   * newest files are spread over several machines.
   */
  ahead: string[] | null;
  /** Names this exact state of divergence: an install or a "keep" applies to it and to nothing later. */
  signature: string;
}
