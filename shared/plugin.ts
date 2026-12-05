// What a plugin of the dashboard is, and what the dashboard hands it. Types
// only: a plugin imports them with `import type`, so nothing of this file runs
// in it, and the plugin's own code stays wherever its author keeps it.
//
// A plugin is a folder in ~/.config/github-ai-dashboard/plugins/ (a symlink to
// a checkout of it works) with an index.ts whose default export is a Plugin.
// The dashboard loads every one when it starts (server/data/plugins.ts); under
// TWIN_SERVERS it loads none, because an A/B run must not depend on what one
// machine has installed.
//
// Everything here is plain data in and out. A plugin never sees a page, a
// signal or a patch, and none of its code runs while a page is drawn: it says
// what a checkout's chip reads (setChip) and what its tab holds (setTab), and
// the dashboard draws that.
import type { ModelName, PromptPart } from './types.ts';

/**
 * The user is at work on a checkout:
 * - `typing`: typed in one of its tmux terminals (a dashboard terminal, or a VS Code one the picker attached);
 * - `terminals`: opened its terminals dialog — once, when it opens; an open dialog says nothing more (the user may be away);
 * - `artifact`: opened one of its artifacts in the dashboard's frame, or scrolled, clicked or typed in it there — at most every 30 s.
 */
export interface ActiveEvent {
  kind: 'typing' | 'terminals' | 'artifact';
  /** `artifact` only: which one. */
  artifact?: { id: string; title: string };
  /** The checkout, as a clone address: a path here, `ssh://host/path` on a connected host. */
  checkout: string;
  /** The machine: null is this one. */
  host: string | null;
  /** The checkout's GitHub repo, `owner/name`. */
  repo: string;
  /** Its current branch; null when it is on none. */
  branch: string | null;
  /** When, in ms. For `typing` the keystroke, by that machine's clock, seen up to one terminal look later; otherwise this server's now. */
  at: number;
}

/** One line of a checkout's status: what an agent there, or the dashboard, said about the work. */
export interface StatusEntry {
  at: number;
  /** An agent's name, or `dashboard`. */
  by: string;
  text: string;
  /** The writer was waiting for the user. */
  ask: boolean;
}

/** What is known about the work in a checkout right now: the statuses of this stretch of work, and the agents' cooperation log. */
export interface CheckoutContext {
  statuses: StatusEntry[];
  /** The cooperation log's lines, oldest first, as `YYYY-MM-DD HH:MM [agent] text` in that machine's local time. Empty when there is none. */
  log: string[];
}

/** A chip a plugin puts on a checkout's row, next to its status (setChip). */
export interface PluginChip {
  text: string;
  /** Shown on hover. */
  title: string;
}

/**
 * A text a plugin sends to claude whose instructions the user may edit, as the
 * dashboard's own prompts are: with a gear next to what it wrote, a history,
 * and a `bad` button. The plugin builds the rest of the prompt around it
 * (PluginApi.prompt gives the text in use).
 */
export interface PluginPrompt {
  /** Unique within the plugin: letters and digits. */
  id: string;
  title: string;
  /** Who reads it and when, as the editor says it: "names every time entry". */
  usedBy: string;
  /** The `{name}` placeholders the text may use. */
  placeholders: string[];
  /** What a save sets off, as the editor says it next to its button. */
  onSave: string;
  /** Version 0 of the text. */
  builtIn: string;
}

/** A stretch of time on the tab's timeline. */
export interface PluginSpan {
  start: number;
  /** Null: still going, drawn up to now. */
  stop: number | null;
  /** Shown on hover. */
  label: string;
  /** A CSS colour; the dashboard's accent when left out. */
  color?: string;
}

/** A moment on the tab's timeline. */
export interface PluginMark {
  at: number;
  /** Shown on hover. */
  label: string;
  color?: string;
}

/** One row of the timeline: a label on the left, its spans and marks along the time axis. */
export interface PluginLane {
  label: string;
  spans: PluginSpan[];
  marks: PluginMark[];
}

/**
 * What an AI wrote into one cell of a row, the way it was asked: the gear next
 * to it opens the prompt with `before` and `after` around the editable text, and
 * `bad` hands all of it to the guesser. Kept with the row, so a dialog never
 * waits on the plugin.
 */
export interface PluginOutput {
  /** The prompt's id, as the plugin declared it (PluginPrompt.id). */
  prompt: string;
  /** Which cell of the row it is. */
  cell: number;
  /** What kind of thing it is, as the `bad` guesser is told: "time entry name". */
  label: string;
  text: string;
  /** The fixed text sent before and after the editable part; `data: true` for a piece that was data, not wording. */
  before: PromptPart[];
  after: PromptPart[];
}

/** One row of the tab's table. */
export interface PluginRow {
  /** Unique in the table, stable while the row exists: the gear and `bad` name it. */
  id: string;
  /** One text per column. */
  cells: string[];
  /** Muted: e.g. a row still waiting for something. */
  dim?: boolean;
  outputs?: PluginOutput[];
}

/**
 * A tab of the plugin's own on the dashboard: a timeline above, a table below.
 * The dashboard shows it for as long as the plugin has one set (setTab), and
 * draws the timeline from `from` up to now.
 */
export interface PluginTab {
  title: string;
  /** Where the timeline starts, in ms. */
  from: number;
  lanes: PluginLane[];
  /** A line under the timeline: e.g. what the colours mean. */
  legend?: string;
  columns: string[];
  rows: PluginRow[];
}

/** What the dashboard does for a plugin. */
export interface PluginApi {
  /** A folder of the plugin's own, for whatever it keeps between restarts. Exists when start() is called. */
  dataDir: string;
  /** The statuses and the cooperation log of a checkout. */
  context(checkout: string): Promise<CheckoutContext>;
  /** Ask claude for an answer in the shape of a JSON schema, with no tools: everything it needs goes in the prompt. */
  askJson<T>(question: { model: ModelName; prompt: string; schema: object; reason: string }): Promise<T>;
  /** Run a command on this machine, logged like every command the dashboard runs. Rejects with its output when it fails. */
  run(bin: string, args: string[], options?: { cwd?: string; stdin?: string; reason?: string }): Promise<string>;
  /** What this plugin's chip on `checkout`'s row says now, or null for none. Every open page draws it at once. */
  setChip(checkout: string, chip: PluginChip | null): void;
  /** A line in the dashboard's log, under the plugin's name. A failure goes to console.error instead, by throwing. */
  log(text: string): void;
  /** What the plugin's tab holds now, or null for no tab. Every open page draws it at once. */
  setTab(tab: PluginTab | null): void;
  /** The text in use of one of this plugin's prompts (Plugin.prompts), between the markers that tell the model where the user's text starts and ends. */
  prompt(id: string): string;
}

/** The default export of a plugin's index.ts. Every method is optional; one that throws or rejects is reported in the dev console. */
export interface Plugin {
  name: string;
  /** The prompts the user may edit from the dashboard. */
  prompts?: PluginPrompt[];
  start?(api: PluginApi): void | Promise<void>;
  active?(event: ActiveEvent): void | Promise<void>;
}
