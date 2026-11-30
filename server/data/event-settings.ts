import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';
import { DASH_EVENT_KINDS, type DashEventKind } from '../../shared/types.ts';

/**
 * Which kinds of event ONE data directory wants to see, in the feed and as
 * notifications alike. Read from its file on every call, like Triage and for
 * the same reason: an A/B run has a directory of its own.
 *
 * The file lists what is switched OFF, so a kind added later starts on.
 */
export class EventSettings {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'event-settings.json'); }

  private off(): string[] {
    return readJson(this.file, { off: [] }).off;
  }

  kinds(): DashEventKind[] {
    const off = this.off();
    return DASH_EVENT_KINDS.filter((kind) => !off.includes(kind));
  }

  set(kind: string, on: boolean): void {
    if (!(DASH_EVENT_KINDS as readonly string[]).includes(kind)) throw new Error(`Unknown event kind: ${kind}`);
    const off = this.off().filter((entry) => entry !== kind);
    if (!on) off.push(kind);
    writeJson(this.file, { off });
  }
}
