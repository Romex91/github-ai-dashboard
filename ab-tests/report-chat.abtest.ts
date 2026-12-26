import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { abTest } from 'shaka-shared';
import { applyGlobalBeforeNavigate, DECISION_CHECKOUTS, desktopOnlyViewports, perfTestSuite, UI_ROUNDTRIP_TIMEOUT_MS } from './shared';

// A decision report while the user acts on it: words sent in its "Chat about it" and answered, and a pick. The report must
// stand still: each message used to load the page twice and move the options about ten times (2026-12-24). After a pick it
// slides sideways once, back to the chat, where the message that the agent is told stands (2026-12-25).
//
// The decision is a real one, asked in the container by twin-servers/decision-fixture.mjs, and answered there with the
// skill's own `report answer-question`. Each instance has its own terminal and report, and takes both away at the end.
//
// A picture of the end cannot show a jump on the way there: the perf category does, by its layout shift score (CLS). It
// leaves out what moves within half a second after a key or a click. What a picture cannot show and CLS does not score is
// written on the page before the shot.

/** The report's own false alarm as its page is left, once at every load: counted on the picture, so the side that raises it is compared too. */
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

type Annotate = (label: string) => Promise<void>;
interface Decision { id: string; checkout: string; alarms: () => number }

/** A decision of this instance's own, open in the page as the user finds it: its row and its Pick bar are in. `queue`: one more waits behind it. */
async function openDecision(page, annotate: Annotate, queue = false): Promise<Decision> {
  const id = `chat-${randomBytes(4).toString('hex')}`;
  const origin = new URL(page.url()).origin;
  const checkout = await fixture(page, 'take', id, ...DECISION_CHECKOUTS);
  const path = await fixture(page, 'ask', id, checkout);
  if (queue) await fixture(page, 'queue', id, checkout);
  await decisionKnown(page, path);
  let alarms = 0;
  page.on('console', (message) => { if (message.type() === 'error' && message.text().includes(FALSE_ALARM)) alarms++; });

  await annotate('opening the decision report');
  await page.goto(origin + path);
  await wholeReport(page);
  return { id, checkout, alarms: () => alarms };
}

/** Resolves once the report stands as the user finds it, ready to take a pick. */
async function wholeReport(page): Promise<void> {
  await page.frameLocator('#chat iframe').locator('textarea').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
  await page.locator('#checkoutrow:not(.unanswered)').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
  await page.frameLocator('#checkoutrow').locator('[data-testid="term-row"]').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
  await page.locator('#pickbar').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
}

/** What the picture alone cannot show, written on the page before the shot. Only for a shot: elsewhere it would be scored as a layout shift. */
async function writeDown(page, testType: string, lines: string[], scrolled: number): Promise<void> {
  if (testType !== 'visreg') return;
  await page.evaluate(([lines, y]) => {
    // The row is another checkout's on each side, and says how long ago things happened. What it did to the report is written below.
    document.getElementById('checkoutrow')!.style.display = 'none';
    scrollTo(0, y);
    dispatchEvent(new Event('resize'));
    const said = document.createElement('pre');
    said.textContent = `Tab: ${document.title}\n${lines.join('\n')}`;
    said.style.cssText = 'position:fixed;right:16px;top:60px;z-index:99;margin:0;padding:16px;background:#ffd;color:#000;border:3px solid #000;font:20px/1.5 monospace';
    document.body.append(said);
  }, [lines, scrolled] as const);
}

const settings = {
  startingPath: '/public/error-banner.ts',
  testTypes: perfTestSuite('essential', ['visreg', 'perf']),
  visregSelectors: ['viewport'],
  config: {
    ...desktopOnlyViewports(),
    // CLS counts in hundredths: the reload of 2026-12-24 made it 35 worse, under the 50 every other test allows. One threshold
    // holds for the milliseconds too, so chance is held to 2%: what 8 measurements out of 8 reach, also when two are equal.
    perf: { ...desktopOnlyViewports().perf, numberOfMeasurements: 8, regressionThreshold: 10, pValueThreshold: 0.02 },
    shared: { timeoutMs: 420_000, browserConsole: { failOn: ['error'], allowList: ['Failed to load resource', 'Command failed:', FALSE_ALARM] }, beforeNavigate: (ctx) => applyGlobalBeforeNavigate(ctx, { keepTab: true }) },
  },
} satisfies Parameters<typeof abTest>[1];

function chatTest(name: string, scrolled: number): void {
  abTest(name, settings, async ({ page, annotate, testType }) => {
    const { id, checkout, alarms } = await openDecision(page, annotate);
    const box = page.frameLocator('#chat iframe').locator('textarea');

    await annotate('typing a question in the chat');
    await box.fill(WORDS);
    await page.evaluate((y) => new Promise((done) => { scrollTo(0, y); requestAnimationFrame(() => requestAnimationFrame(done)); }), scrolled);

    await annotate('sending the question');
    await box.press('Enter');
    await page.frameLocator('#chat iframe').getByText('waiting for the agent').waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });

    await annotate('the agent answers');
    await fixture(page, 'answer', id, checkout, ANSWER);
    // The answer, and the box to write in again: the decision's next version is open.
    await page.frameLocator('#chat iframe').getByText(ANSWER).waitFor({ state: 'visible', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
    await page.waitForFunction(() => document.title.includes(':'), null, { timeout: UI_ROUNDTRIP_TIMEOUT_MS });
    await wholeReport(page);
    await fixture(page, 'end', id, checkout);

    await writeDown(page, testType, [`False alarms: ${alarms()}`], scrolled);
  });
}

chatTest('Decision report chat from the top', 0);
chatTest('Decision report chat scrolled down', 300);

/** Long enough for the chat to draw itself again, and short of the 10 seconds an agent has. */
const TOLD_TIMEOUT_MS = 3000;

abTest('Decision report pick', settings, async ({ page, annotate, testType }) => {
  const { id, checkout, alarms } = await openDecision(page, annotate, true);
  const first = page.url();

  await annotate('picking the recommended option');
  await page.locator('#pickbar button', { hasText: 'Pick B' }).click();
  await page.locator('#pickbar').waitFor({ state: 'hidden', timeout: UI_ROUNDTRIP_TIMEOUT_MS });
  // The slide is over once the chat stood still for half a second. The agent has 10 seconds from the pick, or the dashboard drops the queue.
  const inView = await page.evaluate(() => new Promise<boolean>((resolve) => {
    const chat = document.getElementById('chat')!, at = () => chat.getBoundingClientRect().left;
    let last = at(), since = performance.now();
    const look = () => {
      if (at() !== last) { last = at(); since = performance.now(); }
      if (performance.now() - since > 500) resolve(chat.getClientRects().length > 0 && last >= 0); else requestAnimationFrame(look);
    };
    look();
  }));
  // Before 2026-12-25 the chat said nothing of a pick.
  const told = await page.frameLocator('#chat iframe').locator('[data-testid="question-waiting"]').last().waitFor({ state: 'visible', timeout: TOLD_TIMEOUT_MS }).then(() => 'yes', () => 'no');

  await annotate('the agent moves on');
  await fixture(page, 'next', id, checkout);
  await page.waitForURL((url) => url.href !== first, { timeout: UI_ROUNDTRIP_TIMEOUT_MS });
  await page.waitForFunction(() => document.title.includes(':'), null, { timeout: UI_ROUNDTRIP_TIMEOUT_MS });
  await wholeReport(page);
  await fixture(page, 'end', id, checkout);

  await writeDown(page, testType, [`Chat in view after the pick: ${inView ? 'yes' : 'no'}`, `It says the agent is told: ${told}`, `False alarms: ${alarms()}`], 0);
});
