import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';

/**
 * Whether the browser's back and forward keys leave a terminal (Alt+← / Alt+→,
 * and Cmd+← / Cmd+→ / Cmd+[ / Cmd+] on a Mac) to go back or forward in the
 * browser, rather than to the program in it. ONE data directory's setting, read
 * from its file on every call; synced through the gist (settings-sync.ts).
 * Off by default: a shell's word jumps keep working.
 */
export class TerminalKeys {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'terminal-keys.json'); }

  historyKeys(): boolean {
    return readJson(this.file, { historyKeys: false }).historyKeys;
  }

  set(historyKeys: boolean): void {
    writeJson(this.file, { historyKeys });
  }
}
