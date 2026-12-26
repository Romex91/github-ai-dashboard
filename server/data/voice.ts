// The dashboard's voice: when it is on, a checkout that turns red is said out
// loud on this machine (`say` on macOS, `spd-say` elsewhere), so the user hears
// it from another window or away from the screen. Muted until the user turns it
// on from the heading; the choice is kept in `data/voice.json`.
import { join } from 'node:path';
import { platform } from 'node:os';
import { runCmd } from '../lib/helpers.ts';
import { readJson, writeJson } from '../lib/json-file.ts';

const PATH = join(import.meta.dirname, '../../data/voice.json');

export class Voice {
  private on = readJson<{ on: boolean }>(PATH, { on: false }).on;

  get unmuted(): boolean {
    return this.on;
  }

  set(on: boolean): void {
    this.on = on;
    writeJson(PATH, { on });
  }

  /** `text` said out loud, when unmuted. */
  async say(text: string): Promise<void> {
    if (!this.on) return;
    await runCmd(platform() === 'darwin' ? 'say' : 'spd-say', [text], { reason: 'say that a checkout needs me' });
  }
}
