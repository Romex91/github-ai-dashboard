#!/usr/bin/env node
// Raises the patch number of package.json's version and stages package.json:
// run by .githooks/pre-commit, so every commit carries a version of its own.
// A display shows its main host's dashboard only when both run the same version (server/server.ts otherMainVersion).
// Only package.json is staged: whatever else is staged is the user's, and left as it is.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const file = join(root, 'package.json');
const text = readFileSync(file, 'utf8');
const { version } = JSON.parse(text);
const [major, minor, patch] = String(version).split('.').map(Number);
if (![major, minor, patch].every(Number.isInteger)) throw new Error(`package.json version is not x.y.z: ${version}`);
const next = `${major}.${minor}.${patch + 1}`;
// The one line, so the file keeps its own layout.
writeFileSync(file, text.replace(/"version":\s*"[^"]*"/, `"version": "${next}"`));
execFileSync('git', ['add', 'package.json'], { cwd: root, stdio: 'inherit' });
console.log(`version ${version} -> ${next}`);
