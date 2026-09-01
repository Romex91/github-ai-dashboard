// The contract between the data service, the renderer, and the AI stream.
//
// Two boundaries live here, and nothing else does:
//
//   1. Service -> renderer   `DashboardModel`, the JSON the service hands over.
//   2. Stream  -> renderer   `AiStreamEvents`, the DOMAIN events the AI stream
//                            emits, which stream-patch.ts turns into Datastar
//                            frames.
//
// Boundary 1 is checked both ways; boundary 2 is checked on the server side only
// — both ends are server code, but nothing asserts that a field written by
// ai-status.ts is one stream-patch.ts reads. Worth having (it caught the
// 'unsynced' DivergeStatus and the ai-log `text`/`line` mismatch), but do not
// read it as a mutual guarantee.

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

/** A row on the dashboard: a PR, an issue, or a local checkout. */
export interface DashItem extends GithubItem {
  section: Section;
  /** Whole days since `updated_at`, for the Days column. */
  days: number;
  isIssue?: boolean;

  // Attached after the fetch, by the AI stream or the service's prefetch.
  aiStatus?: string;
  /** good | warning | bad — set with aiStatus by the background prefetch. */
  aiStatusClass?: string;
  /**
   * The quoted conversation the AI extracted, set by the background prefetch.
   *
   * Control renders these citations under a correspondence row's status by
   * patching them in when `ai-done` arrives. Prefetched rows never receive that
   * event, so without carrying them here the citations vanish — and they are
   * most of the page: the correspondence tab came out 4278px on control against
   * 1905px on experiment.
   */
  aiCorrespondence?: CorrespondenceEntry[] | null;
  /** The prompt tooltip's text, from the prefetch — see aiCorrespondence. */
  aiLog?: string;
  /**
   * When the AI last saw a comment on this item, from the prefetch.
   *
   * Stored with an archived row and used to ORDER the manage popup. The old
   * dashboard keeps it on the row as `data-last-comment` and posts it back when
   * you archive; without it the popup falls through to the URL tiebreak and the
   * two dashboards list the same two archived rows in opposite order.
   */
  aiLastCommentAt?: string | null;
  /** Head branch + failing checks from the prefetch — see aiCorrespondence. */
  aiBranch?: string;
  aiFailing?: FailingCheck[];
  /** The prompt text a "chat here" click hands to claude. */
  chatContext?: string;
  /** The exact prompt sent to claude, kept for the per-row log. */
  builtPrompt?: string;
  details?: ItemDetails;
  /** PR state, lowercased. 'merged' is synthesised — the API reports it closed. */
  state?: string;
  /** True when I already replied, which upgrades the status to RESPONDED. */
  iResponded?: boolean;
  fetchError?: string;
  _checkoutPRDiscovered?: boolean;

  // Checkout rows only. Absent on everything else.
  _checkoutPath?: string;
  _checkoutDisplayPath?: string;
  _checkoutBranch?: string | null;
  _checkoutDirty?: boolean;
  _checkoutChangedFiles?: number;
  /** True for a default branch, where an AI status would be meaningless. */
  _checkoutSkipAI?: boolean;
  _checkoutDivergeStatus?: DivergeStatus | null;
}

/**
 * The GitHub payload for one row, fetched by the AI stream.
 *
 * Only the fields the app reads back are named. The rest is a deep GraphQL
 * response that nothing here mirrors, so it rides along as `any` — same call
 * that github-api.ts makes for its node shapes.
 */
export interface ItemDetails {
  headRefName?: string;
  headRefOid?: string;
  htmlUrl?: string;
  [key: string]: any;
}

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

export interface Clone {
  path: string;
  currentBranch: string | null;
  dirty: boolean;
  changedFiles: string[];
  localHead: string | null;
  trackingHead: string | null;
  /**
   * Current branch vs its origin tracking ref: ahead | behind | diverged.
   *
   * Computed during the background index build rather than per request. The
   * Checkouts tab is server-rendered on first paint, so a status derived later
   * never reaches it — the row shipped without its "ahead of remote" chip.
   */
  divergeStatus: DivergeStatus | null;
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

// Optional past statusClass: a Checkouts row with no PR finishes with just the
// two status fields.
export interface AiDoneEvent {
  index: number;
  statusText: string;
  statusClass: string;
  correspondence?: CorrespondenceEntry[] | null;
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

export interface PrDetailsEvent {
  index: number;
  branch: string;
  failing?: FailingCheck[];
  /** Present only when a Checkouts row discovered its own PR. */
  prTitle?: string;
  prUrl?: string;
  prNumber?: number;
  prState?: string;
  prDays?: number;
  /** Checkout rows only — redraws the chips without a reload. */
  divergeStatus?: DivergeStatus | null;
  dirty?: boolean;
  changedCount?: number;
}

/** Carries `error`, which stream-patch.ts puts on the `_streamError` signal. */
export interface AiErrorEvent {
  index: number;
  error: string;
}

export interface AiStreamEvents {
  'ai-done': AiDoneEvent;
  'ai-error': AiErrorEvent;
  'pr-details': PrDetailsEvent;
  'ai-log': { index: number; text: string };
  'auto-unarchive': { url: string };
  'reset-unimportant': { url: string };
  'syscall': { ok: boolean; dur: string; cmd: string; pwd: string | null; reason: string | null };
}

/**
 * One entry in the archive / unimportant maps, keyed by item url. Written by the
 * routes, read back by the AI stream's new-comment check — the one piece of
 * server state both sides touch, so it lives here.
 */
export interface StoredItem {
  title: string;
  lastCommentAt: string | null;
  updatedAt?: string | null;
}
export type ItemMap = Record<string, StoredItem>;

export type PeriodValue = '7d' | '30d' | '90d' | 'all';
