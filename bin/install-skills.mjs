#!/usr/bin/env node
// Put this checkout's agent skills and hooks on this machine and on every
// connected ssh host, as the dashboard does when it starts — without
// restarting it. For a change to the skills only (a hook's rule, a script):
// the dashboard is the page the user works in, and a restart reloads it.
//
//   node bin/install-skills.mjs
//
// Exits 1 when any machine failed; each failure is printed with its reason.
import { join } from 'node:path';
import { AgentSetup } from '../server/data/agent-setup.ts';
import { SshHosts } from '../server/data/ssh-hosts.ts';
import { SkillInstaller } from '../server/data/skill-install.ts';

const dir = join(import.meta.dirname, '../data/');
const hosts = new SshHosts(dir).connected();
const setup = new AgentSetup(dir, hosts);
const choice = setup.choice();
if (!choice?.skills && !choice?.vscode) {
  console.error('Nothing is ticked to be installed by this dashboard (data/agent-setup.json).');
  process.exit(1);
}
const skills = new SkillInstaller((host) => setup.wantedOn(host, true), (host, on) => setup.placed(host, on));
const machines = [null, ...(choice.hosts ? hosts : [])];
await Promise.all(machines.map((host) => skills.ensure(host)));
for (const host of machines) console.log(`${host ?? 'this machine'}: ${skills.state(host) === 'done' ? 'installed' : skills.state(host)}`);
process.exit(machines.every((host) => skills.state(host) === 'done') ? 0 : 1);
