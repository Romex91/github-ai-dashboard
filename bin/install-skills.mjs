#!/usr/bin/env node
// Put this checkout's agent skills and hooks on this machine and on every
// connected ssh host, as the dashboard does when it starts — without
// restarting it. For a change to the skills only (a hook's rule, a script):
// the dashboard is the page the user works in, and a restart reloads it.
//
//   node bin/install-skills.mjs
//
// Exits 1 when any machine failed; each failure is printed with its reason.
import { AgentSetup } from '../server/data/agent-setup.ts';
import { SshHosts } from '../server/data/ssh-hosts.ts';
import { SkillInstaller } from '../server/data/skill-install.ts';

const dir = new URL('../data/', import.meta.url).pathname;
const setup = new AgentSetup(dir);
if (setup.wanted() !== true) {
  console.error('The agent skills are not switched on for this dashboard (data/agent-setup.json): nothing to install.');
  process.exit(1);
}
const skills = new SkillInstaller(() => setup.wanted());
const machines = [null, ...new SshHosts(dir).connected()];
await Promise.all(machines.map((host) => skills.ensure(host)));
for (const host of machines) console.log(`${host ?? 'this machine'}: ${skills.state(host)}`);
process.exit(machines.every((host) => skills.state(host) === 'installed') ? 0 : 1);
