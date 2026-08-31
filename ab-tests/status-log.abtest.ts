import { abTest } from 'shaka-shared';
import { DOCUMENT_CAPTURE, FREEZE_CSS, LOGS_RENDER_TIMEOUT_MS, perfTestSuite } from './shared';

// `/?logs` is the only page that ever shows public/index.html to a human: the
// server ends the stream with `logs-done` instead of `done`, so shell.js never
// document.write()s the dashboard over itself and the loading shell stays on
// screen. Every other test scrolls past this UI in under a second.
abTest('Status log stream view', {
  startingPath: '/?logs',
  testTypes: perfTestSuite('all'),
  visregSelectors: DOCUMENT_CAPTURE,
  config: {
    // The pool cap must EXCEED this test's own waits or it fires first and
    // replaces a precise "logs never finished" error with a bare task timeout.
    // 120s wait + render slack, so 180s.
    shared: { timeoutMs: 180_000 },
  },
}, async ({ page }) => {
  // The last line shell.js writes in logs-only mode. Waiting for it means the
  // stream is closed and no further line can arrive mid-capture — the durable
  // final state, not a first success signal.
  await page.getByText('logs-only mode: page render skipped').waitFor({
    state: 'visible',
    // `/?logs` is the ONE route the server's clone-index memo deliberately skips
    // (it is a trace, not a dashboard), so unlike every other test this one still
    // pays the full ~20-repo git scan: 35-56s measured. Hence its own budget.
    timeout: LOGS_RENDER_TIMEOUT_MS,
  });
  await page.addStyleTag({ content: FREEZE_CSS });
  // The `[12.3s]` stamps and `[OK 431ms]` durations are wall-clock, not UI.
  //
  // The ORDER is nondeterministic too, and no wait fixes it: syscall lines are
  // appended as their commands resolve inside one Promise.all, so the two sides
  // interleave differently every run. Sorting makes the shot compare the SET of
  // commands the dashboard ran, which is the deterministic part.
  await page.evaluate(() => {
    const logs = document.getElementById('logs')!;
    const lines = [...logs.children] as HTMLElement[];
    for (const line of lines) {
      line.innerHTML = line.innerHTML
        .replace(/\[\d+(?:\.\d+)?s\]/g, '[0.0s]')
        .replace(/\[(OK|FAIL) [^\]]*\]/g, '[$1 0ms]');
    }
    // Code-unit order, not localeCompare: nothing reads this order for human
    // consumption, and `<` cannot be changed by a locale.
    lines.sort((a, b) => {
      const x = a.textContent ?? '';
      const y = b.textContent ?? '';
      return x < y ? -1 : x > y ? 1 : 0;
    });
    for (const line of lines) logs.appendChild(line);
  });
});
