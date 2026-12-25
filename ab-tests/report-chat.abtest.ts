import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { abTest } from 'shaka-shared';
import { applyGlobalBeforeNavigate, DECISION_CHECKOUTS, desktopOnlyViewports, UI_ROUNDTRIP_TIMEOUT_MS } from './shared';

// A decision report's "Chat about it", while words are sent and the agent answers them. The report around the chat must
// stand still: each message used to load the page twice and move the options about ten times (2026-12-24).
//
// The decision is a real one, asked in the container by twin-servers/decision-fixture.mjs, and answered there with the
// skill's own `report answer-question`. Each instance has its own terminal and report, and takes both away at the end.
//
// A picture of the end cannot show a jump on the way there. So every frame is measured, and what moved is written on the
// page before the shot: a side that jumps differs from one that does not.

/** The report's own false alarm as its page is left, once at every load: counted on the picture, as the moves are, so the side that raises it is compared too. */
const FALSE_ALARM = 'The dashboard did not answer this page';
const run = promisify(execFile);
const WORDS = 'Can the full suite run later?';
const ANSWER = 'Yes. The full suite can run after the smoke check, while the review is open.';
/** The containers have no watch on the home directory: the dashboard reads new decisions once a minute. */
const DECISION_KNOWN_TIMEOUT_MS = 90_000;

/** The decision fixture, run in the container that serves this page. */
async function fixture(page, ...args: string[]): Promise<string> {
  const { stdout: container } = await run('docker', ['ps', '-q', '--filter', `publish=${new URL(page.url()).port}`]);
  const inside = run('docker', ['exec', '-i', container.trim(), 'node', '--input-type=module', '-', ...args]);
  inside.child.stdin!.end(await readFile('twin-servers/decision-fixture.mjs'));
  return (await inside).stdout.trim();
}

/** Resolves once the dashboard lists the decision as waiting for a pick. (page.waitForFunction takes an async check's promise for a yes.) */
async function decisionKnown(page, path: string): Promise<void> {
  await page.evaluate(async ({ path, timeout }) => {
    const [, checkout, id] = path.split('/');
    const known = async () => {
      const file = await fetch(`/${checkout}/${id}/dir/key`);
      if (!file.ok) return false;
      const key = (await file.text()).trim();
      const res = await fetch(`/api/pick-state?${new URLSearchParams({ checkout, id, key })}`);
      if (!res.ok) return false;
      const reader = res.body!.getReader();
      const { value } = await reader.read();
      await reader.cancel();
      return new TextDecoder().decode(value).includes('"state":"pending"');
    };
    const until = Date.now() + timeout;
    while (!await known()) {
      if (Date.now() > until) throw new Error(`TEST SETUP: the dashboard did not list the decision ${id} in ${timeout / 1000} s`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }, { path, timeout: DECISION_KNOWN_TIMEOUT_MS });
}

/** On every page this tab loads: where the title, the first option and the chat stand in the window, told whenever one moves. */
function watchMoves(): void {
  if (window !== window.top) return;
  let last = '';
  const look = () => {
    const now = ['#head h1', '.option', '#chat h3'].map((part) => {
      const box = document.querySelector(part)?.getBoundingClientRect();
      return box?.height ? `${Math.round(box.left)},${Math.round(box.top)}` : '';
    });
    if (now[1] && now.join(' ') !== last) { last = now.join(' '); (window as any).reportMoved(now); }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

function chatTest(name: string, scrolled: number): void {
  abTest(name, {
    startingPath: '/public/error-banner.ts',
    testTypes: ['visreg'],
    visregSelectors: ['viewport'],
    config: {
      ...desktopOnlyViewports(),
      shared: { timeoutMs: 420_000, browserConsole: { failOn: ['error'], allowList: ['Failed to load resource', 'Command failed:', FALSE_ALARM] }, beforeNavigate: (ctx) => applyGlobalBeforeNavigate(ctx, { keepTab: true }) },
    },
  }, async ({ page, annotate }) => {
    const id = `chat-${randomBytes(4).toString('hex')}`;
    const origin = new URL(page.url()).origin;
    const checkout = await fixture(page, 'take', id, ...DECISION_CHECKOUTS);
    const path = await fixture(page, 'ask', id, checkout);
    await decisionKnown(page, path);
    const seen: string[][] = [];
    let alarms = 0;
    page.on('console', (message) => { if (message.type() === 'error' && message.text().includes(FALSE_ALARM)) alarms++; });
    await page.exposeFunction('reportMoved', (now: string[]) => { seen.push(now); });
    await page.addInitScript(watchMoves);

    await annotate('opening the decision report');
    await page.goto(origin + path);
    const box = page.frameLocator('#chat iframe').locator('textarea');
    await box.waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
    // Its row and its Pick bar are in: the report is as the user finds it.
    await page.locator('#checkoutrow:not(.unanswered)').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
    await page.frameLocator('#checkoutrow').locator('[data-testid="term-row"]').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
    await page.locator('#pickbar').waitFor({ state: 'visible' });

    await annotate('typing a question in the chat');
    await box.fill(WORDS);
    await page.evaluate((y) => new Promise((done) => { scrollTo(0, y); requestAnimationFrame(() => requestAnimationFrame(done)); }), scrolled);
    const start = seen.length - 1;

    await annotate('sending the question');
    await box.press('Enter');
    await page.frameLocator('#chat iframe').getByText('waiting for the agent').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });

    await annotate('the agent answers');
    await fixture(page, 'answer', id, checkout, ANSWER);
    // The answer, and the box to write in again: the decision's next version is open.
    await page.frameLocator('#chat iframe').getByText(ANSWER).waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
    await box.waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
    await page.locator('#pickbar').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
    await page.waitForFunction(() => document.title.includes(':'), null, { timeout: UI_ROUNDTRIP_TIMEOUT_MS });
    await page.frameLocator('#checkoutrow').locator('[data-testid="term-row"]').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
    await fixture(page, 'end', id, checkout);

    const moves = (part: number) => seen.slice(start).map((now) => now[part]).filter(Boolean).filter((at, i, all) => i > 0 && at !== all[i - 1]).length;
    await page.evaluate(([lines, y]) => {
      // The row is another checkout's on each side, and says how long ago things happened. What it did to the report is written below.
      document.getElementById('checkoutrow')!.style.display = 'none';
      scrollTo(0, y);
      dispatchEvent(new Event('resize'));
      const said = document.createElement('pre');
      said.textContent = `Tab: ${document.title}\n${lines.join('\n')}`;
      said.style.cssText = 'position:fixed;right:16px;top:60px;z-index:99;margin:0;padding:16px;background:#ffd;color:#000;border:3px solid #000;font:20px/1.5 monospace';
      document.body.append(said);
    }, [[`Title moved: ${moves(0)}`, `Options moved: ${moves(1)}`, `Chat moved: ${moves(2)}`, `False alarms: ${alarms}`], scrolled] as const);
  });
}

chatTest('Decision report chat from the top', 0);
chatTest('Decision report chat scrolled down', 300);
