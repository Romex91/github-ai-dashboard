import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')).off : [];
  }

  kinds(): DashEventKind[] {
    const off = this.off();
    return DASH_EVENT_KINDS.filter((kind) => !off.includes(kind));
  }

  set(kind: string, on: boolean): void {
    if (!(DASH_EVENT_KINDS as readonly string[]).includes(kind)) throw new Error(`Unknown event kind: ${kind}`);
    const off = this.off().filter((entry) => entry !== kind);
    if (!on) off.push(kind);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify({ off }));
  }
}
