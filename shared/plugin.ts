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
 * - `typing`: typed in one of its tmux terminals;
 * - `terminals`: opened its terminals dialog — once, when it opens; an open dialog says nothing more (the user may be away);
 * - `artifact`: opened one of its artifacts in the dashboard's frame, or scrolled, clicked or typed in it there — at most every 30 s.
 */
export interface ActiveEvent {
  kind: 'typing' | 'terminals' | 'artifact';
  /**
   * `typing` only: the line the cursor was on in the terminal typed in, at the
   * look that saw the keystroke — what the user is typing, a command or a message
   * to an agent, as far as it got. Absent when the line was empty (after Enter).
   */
  line?: string;
  /**
   * `typing` only: the screen of the terminal typed in, at the same look — what
   * the program or agent there showed the user as they started to answer it.
   */
  screen?: string;
  /** `artifact` only: which one. */
  artifact?: { id: string; title: string };
  /** The checkout, as a clone address: a path here, `ssh://host/path` on a connected host. */
  checkout: string;
  /** The machine: null is this one. */
  host: string | null;
  /** The checkout's GitHub repo, `owner/name`; for a checkout with no GitHub remote, its folder's name (no `/`). */
  repo: string;
  /** Its current branch; null when it is on none. */
  branch: string | null;
  /** When, in ms. For `typing` the keystroke, by that machine's clock, seen up to one terminal look later; otherwise this server's now. */
  at: number;
}

/**
 * Something that happened in a checkout without the user: never their activity.
 * - `attached`: an agent attached an artifact;
 * - `status`: an agent (or the dashboard) wrote the checkout's status;
 * - `terminal-ended`: one of its tmux terminals ended.
 */
export interface SystemEvent {
  kind: 'attached' | 'status' | 'terminal-ended';
  /** `attached` only: which one. */
  artifact?: { id: string; title: string };
  /** `status` only: what was said. */
  status?: StatusEntry;
  /** `attached` and `terminal-ended`: the terminal's name. */
  terminal?: string;
  checkout: string;
  host: string | null;
  repo: string;
  branch: string | null;
  /** When it was noticed, in ms: this server's now. */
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

/** One line of a span's hover card: "Ticket: 184189". `tone` colours the value: good (green), bad (red), muted (grey). */
export interface PluginFact {
  name: string;
  value: string;
  tone?: 'good' | 'bad' | 'muted';
}

/** A stretch of time on the tab's timeline, drawn as a bar in its own column. Everything there is to know about it is on the card its hover opens. */
export interface PluginSpan {
  /** Unique on the tab, stable while the span exists: its gear and `bad` name it. */
  id: string;
  start: number;
  /** Null: still going, drawn up to now. */
  stop: number | null;
  /** The card's headline: what it was. */
  title: string;
  /** The rest of the card, under the headline and the times. */
  facts?: PluginFact[];
  /** A CSS colour; the dashboard's accent when left out. */
  color?: string;
  /** What an AI wrote for it, if anything: the bar gets a gear and `bad`. */
  output?: PluginOutput;
}

/**
 * Something that happened, on the tab's timeline: a box of its own, at its
 * time and as long as it lasted, in one of the narrow columns next to the
 * spans — a column per lane, the same lanes every day.
 */
export interface PluginEvent {
  at: number;
  /** When it ended, for one that lasted (a sentence typed over a minute); a moment when left out. */
  until?: number;
  /** Its column: what kind of thing, e.g. "typing". */
  lane: string;
  /** What its colour stands for, e.g. the project it happened in: its card's headline, and a line of the key under the calendar. */
  tag?: string;
  /** What happened, e.g. "User typed `make it blue`": on the box, as much as fits, and on its card. */
  label: string;
  /** A muted second line under it: what came of it. */
  detail?: string;
  /** A CSS colour, the same for every event of one tag. */
  color?: string;
}

/**
 * What an AI wrote for a span, the way it was asked: the gear on the bar opens
 * the prompt with `before` and `after` around the editable text, and `bad`
 * hands all of it to the guesser. Kept with the span, so a dialog never waits
 * on the plugin.
 */
export interface PluginOutput {
  /** The prompt's id, as the plugin declared it (PluginPrompt.id). */
  prompt: string;
  /** What kind of thing it is, as the `bad` guesser is told: "time entry name". */
  label: string;
  text: string;
  /** The fixed text sent before and after the editable part; `data: true` for a piece that was data, not wording. */
  before: PromptPart[];
  after: PromptPart[];
}

/**
 * A tab of the plugin's own on the dashboard: a timeline. Time runs down, one
 * column per day, each day its events in lanes next to the spans; the user picks
 * the period (today, yesterday, the last 7 or 30 days) and zooms. The plugin
 * hands over everything it keeps, from `from` on.
 */
export interface PluginTab {
  title: string;
  /** The oldest moment the data covers, in ms: a longer period shows nothing before it. */
  from: number;
  events: PluginEvent[];
  spans: PluginSpan[];
  /** What the two timeline columns are called, e.g. "activity", "entries". */
  eventsTitle: string;
  spansTitle: string;
  /** A line under the timeline: e.g. what the colours mean. */
  legend?: string;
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
  happened?(event: SystemEvent): void | Promise<void>;
}
