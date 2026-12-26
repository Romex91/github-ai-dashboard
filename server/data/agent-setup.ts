// What the user agreed to before the dashboard does any work: the setup page
// (agent-setup-view.ts) is all a fresh dashboard shows until Start is pressed,
// and Start is a yes to its work — Claude judging, the settings gist. Three
// things are the user's choice, there and in the tray's Settings: the skills
// and hooks, the dashboard's terminals in VS Code, and the same on the ssh
// hosts. Off takes out what was installed (skill-install.ts). Kept in
// data/agent-setup.json, with the machines something was installed on: a
// machine this dashboard installed nothing on is never touched.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { readJson, writeJson } from '../lib/json-file.ts';
import { SKILL_NAME, type Installed } from './skill-install.ts';
import type { SetupChoice, SetupPart } from '../../shared/types.ts';

/** This machine in `placed`; a host stands there by its ssh alias. */
const HERE = '';

interface Saved extends SetupChoice { placed: string[] }

export class AgentSetup {
  private readonly file: string;
  private saved: Saved | null;

  /** `hosts`: the ssh hosts connected now, on which a dashboard from before the three choices had installed too. */
  constructor(dir: string, hosts: string[]) {
    this.file = `${dir}agent-setup.json`;
    const read = readJson<Saved | { on: boolean } | null>(this.file, null);
    if (read && 'skills' in read) { this.saved = read; return; }
    // One yes or no for everything, or a dashboard from before that question: it has done its work here, and installed without asking.
    const on = read ? read.on : existsSync(`${dir}github-lists.json`) && existsSync(`${homedir()}/.claude/skills/${SKILL_NAME}/VERSION`) ? true : null;
    this.saved = on === null ? null : { skills: on, vscode: on, hosts: on, placed: [HERE, ...hosts] };
    if (this.saved) this.save();
  }

  private save(): void {
    writeJson(this.file, this.saved);
  }

  /** The three choices, or null: Start was not pressed yet. */
  choice(): SetupChoice | null {
    return this.saved && { skills: this.saved.skills, vscode: this.saved.vscode, hosts: this.saved.hosts };
  }

  /** Start was pressed, with these ticks. */
  agree(choice: SetupChoice): void {
    this.saved = { ...choice, placed: this.saved?.placed ?? [] };
    this.save();
  }

  set(part: SetupPart, on: boolean): void {
    if (!this.saved) throw new Error('The dashboard is not started yet. Reload the page.');
    this.saved = { ...this.saved, [part]: on };
    this.save();
  }

  /** What belongs on `host` (null: this machine), or null when nothing may be touched there. `connected`: a host disconnected loses it all. */
  wantedOn(host: string | null, connected: boolean): Installed | null {
    if (!this.saved) return null;
    const { skills, vscode, hosts, placed } = this.saved;
    const wanted = host === null || (hosts && connected) ? { skills, vscode } : { skills: false, vscode: false };
    return wanted.skills || wanted.vscode || placed.includes(host ?? HERE) ? wanted : null;
  }

  /** Something is about to be installed on `host`, or everything was taken out of it. */
  placed(host: string | null, on: boolean): void {
    if (!this.saved || this.saved.placed.includes(host ?? HERE) === on) return;
    const rest = this.saved.placed.filter((each) => each !== (host ?? HERE));
    this.saved = { ...this.saved, placed: on ? [...rest, host ?? HERE] : rest };
    this.save();
  }
}
