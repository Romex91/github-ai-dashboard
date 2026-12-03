import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';
import { TRAY_SHARE_MAX, TRAY_SHARE_MIN, type TrayWindowShare } from '../../shared/types.ts';

/**
 * The tray window's size, as ONE data directory wants it: a share of the screen,
 * so it fits whichever display the tray icon is on. The default is
 * tray/window.json, which the `tray` A/B viewport is computed from as well.
 */
const DEFAULT: TrayWindowShare = readJson(new URL('../../tray/window.json', import.meta.url).pathname, { width: 70, height: 70 });
const SIDES = ['width', 'height'] as const;

export class TrayWindow {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'tray-window.json'); }

  share(): TrayWindowShare {
    return { ...DEFAULT, ...readJson<Partial<TrayWindowShare>>(this.file, {}) };
  }

  set(side: string, percent: number): void {
    if (!(SIDES as readonly string[]).includes(side)) throw new Error(`Unknown tray window side: ${side}`);
    if (!Number.isInteger(percent) || percent < TRAY_SHARE_MIN || percent > TRAY_SHARE_MAX) {
      throw new Error(`Tray window ${side} must be a whole percent from ${TRAY_SHARE_MIN} to ${TRAY_SHARE_MAX}, got ${percent}.`);
    }
    writeJson(this.file, { ...this.share(), [side]: percent });
  }
}
