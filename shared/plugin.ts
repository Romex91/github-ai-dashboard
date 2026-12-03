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
// signal or a patch: it says what a checkout's chip reads, and the dashboard
// draws it.
import type { ModelName } from './types.ts';

/** The user typed in one of a checkout's tmux terminals (a dashboard terminal, or a VS Code one the picker attached). */
export interface TypedEvent {
  /** The checkout, as a clone address: a path here, `ssh://host/path` on a connected host. */
  checkout: string;
  /** The machine: null is this one. */
  host: string | null;
  /** The checkout's GitHub repo, `owner/name`. */
  repo: string;
  /** Its current branch; null when it is on none. */
  branch: string | null;
  /** When the last keystroke was, in ms, by that machine's clock. Seen up to one terminal look later. */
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

/** A chip a plugin puts on a checkout's row, next to its status. */
export interface PluginChip {
  text: string;
  /** Shown on hover. */
  title: string;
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
  /** The chip of `checkout` reads differently now: the dashboard draws it again on every open page. */
  refresh(checkout: string): void;
  /** A line in the dashboard's log, under the plugin's name. A failure goes to console.error instead, by throwing. */
  log(text: string): void;
}

/** The default export of a plugin's index.ts. Every method is optional; one that throws or rejects is reported in the dev console. */
export interface Plugin {
  name: string;
  start?(api: PluginApi): void | Promise<void>;
  typed?(event: TypedEvent): void | Promise<void>;
  /** The chip on a checkout's row, or null for none. Called whenever the row is drawn, so it must be quick and must not wait. */
  chip?(checkout: string): PluginChip | null;
}
