// A port asked for with `scripts/ports forward` is let go once no server answered on it for 10 minutes, not before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const listening = async (port = 0) => { const server = createServer((socket) => socket.end()); await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve)); return server; };

test('a port nobody serves is let go after 10 minutes; one that is served, or served again in time, stays', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'ports-'));
  const real = process.env.HOME;
  t.after(() => { process.env.HOME = real; rmSync(home, { recursive: true, force: true }); });
  process.env.HOME = home;
  const { PortForwards } = await import('../server/data/port-forwards.ts');
  const state = join(home, '.local/state/github-ai-dashboard');
  mkdirSync(state, { recursive: true });
  const kept = await listening(), dropped = await listening();
  t.after(() => kept.close());
  const [stays, goes] = [kept, dropped].map((server) => server.address().port);
  writeFileSync(join(state, 'ports.md'), `${stays}\tmy agent\t1\n${goes}\tother\t1\n`);
  const forwards = new PortForwards();
  let now = 1_000_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const round = async (minutes) => { now += minutes * 60_000; await forwards.refresh(null); return forwards.of(null).map(({ port }) => port).sort(); };
  const both = [stays, goes].sort();

  assert.deepEqual(await round(0), both);
  await new Promise((resolve) => dropped.close(resolve));
  assert.deepEqual(await round(30), both, 'Its server just stopped');
  assert.deepEqual(await round(9), both);
  const again = await listening(goes);
  assert.deepEqual(await round(5), both, 'Restarted in time');
  await new Promise((resolve) => again.close(resolve));
  assert.deepEqual(await round(5), both, 'The 10 minutes start again');
  assert.deepEqual(await round(10), [stays]);
  assert.equal(readFileSync(join(state, 'ports.md'), 'utf8'), `${stays}\tmy agent\t1\n`, 'No longer asked for');
});
