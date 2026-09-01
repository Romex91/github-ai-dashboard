import { readdirSync, existsSync } from 'node:fs';
import { runCmd } from './helpers.ts';

const IDE_CANDIDATES = [
  { id: 'cursor',   name: 'Cursor',   cmd: 'cursor',   mac: 'Cursor.app' },
  { id: 'code',     name: 'VS Code',  cmd: 'code',     mac: 'Visual Studio Code.app' },
  { id: 'windsurf', name: 'Windsurf', cmd: 'windsurf', mac: 'Windsurf.app' },
  { id: 'zed',      name: 'Zed',      cmd: 'zed',      mac: 'Zed.app' },
  { id: 'idea',     name: 'IntelliJ', cmd: 'idea',     mac: 'IntelliJ IDEA.app' },
  { id: 'webstorm', name: 'WebStorm', cmd: 'webstorm', mac: 'WebStorm.app' },
  { id: 'rubymine', name: 'RubyMine', cmd: 'rubymine', mac: 'RubyMine.app' },
  { id: 'goland',   name: 'GoLand',   cmd: 'goland',   mac: 'GoLand.app' },
  { id: 'pycharm',  name: 'PyCharm',  cmd: 'pycharm',  mac: 'PyCharm.app' },
  { id: 'subl',     name: 'Sublime',  cmd: 'subl',     mac: 'Sublime Text.app' },
  { id: 'fleet',    name: 'Fleet',    cmd: 'fleet',    mac: 'Fleet.app' },
];

// An IDE counts as installed if EITHER its CLI is on PATH or its .app is in
// /Applications — a GUI-only install has no `cursor`/`code` shim.
export async function detectIDEs() {
  const macApps = new Set();
  if (process.platform === 'darwin' && existsSync('/Applications')) {
    for (const entry of readdirSync('/Applications')) macApps.add(entry);
  }

  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  const found = [];
  for (const ide of IDE_CANDIDATES) {
    const hasCli = await runCmd(whichCmd, [ide.cmd]).then(() => true, () => false);
    const hasApp = ide.mac && macApps.has(ide.mac);
    if (hasCli || hasApp) {
      found.push({ id: ide.id, name: ide.name, cmd: ide.cmd });
    }
  }
  return found;
}
