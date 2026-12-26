import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';

/** How a report's screencast player was last set: its speed, and whether it hurries through the moments where nothing moves. */
interface PlayerSetting { rate: number; hurry: boolean }

/**
 * Kept here, not by the browser: each checkout's reports are at a host name of their own
 * (terminalsHostOf in github-service.ts), and a browser shares nothing between them.
 */
export class PlayerSettings {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'player.json'); }

  last(): PlayerSetting {
    return readJson<PlayerSetting>(this.file, { rate: 1, hurry: true });
  }

  set({ rate, hurry }: Partial<PlayerSetting>): void {
    if (typeof rate !== 'number' || !(rate > 0 && rate <= 16) || typeof hurry !== 'boolean') throw new Error(`Not a player setting: speed ${rate}, box ${hurry}.`);
    writeJson(this.file, { rate, hurry });
  }
}
