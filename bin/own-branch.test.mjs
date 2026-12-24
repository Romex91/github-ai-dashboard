import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTranscript } from '../skills/github-ai-dashboard-superpowers/scripts/hooks/context.ts';
import { ownBranch } from '../skills/github-ai-dashboard-superpowers/scripts/hooks/own-branch.ts';

test('a session open in two terminals: each hook reads its own part', () => {
  const said = (uuid, parentUuid, text) => ({ uuid, parentUuid, type: 'assistant', message: { id: `m-${uuid}`, content: [{ type: 'text', text }] } });
  const typed = (uuid, parentUuid, content) => ({ uuid, parentUuid, type: 'user', message: { content } });
  const call = (uuid, parentUuid, id) => ({ uuid, parentUuid, type: 'assistant', message: { id, content: [{ type: 'tool_use', id: uuid }] } });
  const result = (uuid, parentUuid) => ({ uuid, parentUuid, type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: parentUuid }] } });
  const entries = [
    said('old', null, 'Before the session was compacted'),
    typed('a', null, 'Hello'), said('b', 'a', 'Shared'),
    typed('one', 'b', 'Fix the draft'), typed('two', 'b', 'Commit'),
    call('one1', 'one', 'side'), call('one2', 'one1', 'side'), result('r1', 'one1'), result('r2', 'one2'),
    call('two1', 'two', 'other'), result('t1', 'two1'),
    said('mine', 'r2', 'Fixed'), said('theirs', 't1', 'Committed'),
    { type: 'queue-operation' },
  ];
  const own = (last) => ownBranch(entries, last).map((entry) => entry.uuid ?? '-').join(' ');
  assert.equal(own('Fixed'), 'old a b one one1 one2 r1 r2 mine -');
  assert.equal(own('Committed'), 'old a b two two1 t1 theirs -');
  assert.equal(own('Not written yet'), entries.map((entry) => entry.uuid ?? '-').join(' '));

  const dir = mkdtempSync(join(tmpdir(), 'own-branch-'));
  const at = new Date().toISOString(), file = join(dir, 'transcript.jsonl');
  const edit = (uuid, parentUuid, path) => ({ uuid, parentUuid, timestamp: at, type: 'assistant', message: { id: uuid, content: [{ type: 'tool_use', id: uuid, name: 'Edit', input: { file_path: path } }] } });
  const reads = (list, last) => { writeFileSync(file, list.map((entry) => JSON.stringify({ timestamp: at, ...entry })).join('\n')); const { lastMessage, unlogged, unsure } = readTranscript(file, last); return [lastMessage, unsure ? 'unsure' : unlogged.map((line) => line.split(': ')[1])]; };
  const one = [typed('one', null, 'Fix'), edit('e1', 'one', 'mine.ts')];
  const two = [typed('two', 'one', 'Commit'), edit('e2', 'two', 'theirs.ts'), said('theirs', 'e2', 'Committed')];
  assert.deepEqual(reads([...one, ...two, said('mine', 'e1', 'Fixed')], 'Fixed'), ['Fixed', ['mine.ts']]);
  assert.deepEqual(reads([...one, ...two], 'Fixed'), ['Fixed', 'unsure'], 'Its message is late: the stop hook judges nothing');
  assert.deepEqual(reads(one, 'Fixed'), ['Fixed', ['mine.ts']], 'One terminal: nothing to mix up');
  rmSync(dir, { recursive: true });
});
