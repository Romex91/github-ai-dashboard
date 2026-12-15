// Whether the dashboard keeps its skills and hooks for coding agents on its
// machines (skill-install.ts). Nobody is asked by an install: a fresh
// dashboard writes nothing into ~/.claude or any other agent's files, and
// offers it once, until the user says yes or no. Yes: installed, and kept up
// to date. No — then, or later from the tray's Settings — and whatever was
// installed is taken out. The answer is kept in data/agent-setup.json.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { readJson, writeJson } from '../lib/json-file.ts';
import { SKILL_NAME } from './skill-install.ts';

export class AgentSetup {
  private readonly file: string;
  private on: boolean | null;

  constructor(dir: string) {
    this.file = `${dir}agent-setup.json`;
    const saved = readJson<{ on?: boolean }>(this.file, {}).on;
    // A dashboard from before the question installed without asking: a machine that has the skill said yes then.
    const before = saved === undefined && existsSync(`${homedir()}/.claude/skills/${SKILL_NAME}/VERSION`);
    this.on = saved ?? (before ? true : null);
    if (before) writeJson(this.file, { on: true });
  }

  /** Install (true), take out (false), or not asked yet (null). */
  wanted(): boolean | null {
    return this.on;
  }

  decide(on: boolean): void {
    this.on = on;
    writeJson(this.file, { on });
  }
}
