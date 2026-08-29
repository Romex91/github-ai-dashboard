import { abTest } from 'shaka-shared';
import { DOCUMENT_CAPTURE, FREEZE_CSS, LOGS_RENDER_TIMEOUT_MS, perfTestSuite } from './shared';

// `/?logs` is the dashboard's OTHER page, and the only one that ever shows
// public/index.html to a human. With the query flag the server ends the status
// stream with `logs-done` instead of `done` (server.js), so public/shell.js
// never document.write()s the dashboard over itself and the loading shell —
// its <h1>, its #logs panel, and the per-syscall lines it builds — stays on
// screen. Every other test scrolls past this UI in under a second.
//
// Read-only: `?logs` runs the same gh/git status pipeline as `/` and then
// throws the HTML away. It writes nothing.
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
  // Two things in this panel are wall-clock, not UI: the `[12.3s]` elapsed
  // stamp on every line and the `[OK 431ms]` duration on a syscall line. Pin
  // both, the same way settleDashboard pins the rendered date.
  //
  // The ORDER is nondeterministic too, and for a reason no wait can fix: the
  // syscall lines are appended as their commands resolve inside one
  // `Promise.all` (server.js), so control and experiment interleave them
  // differently every run. Sort by text so the two sides compare the SET of
  // commands the dashboard ran — which is the deterministic part, and the part
  // this screenshot is evidence for.
  await page.evaluate(() => {
    const logs = document.getElementById('logs')!;
    const lines = [...logs.children] as HTMLElement[];
    for (const line of lines) {
      line.innerHTML = line.innerHTML
        .replace(/\[\d+(?:\.\d+)?s\]/g, '[0.0s]')
        .replace(/\[(OK|FAIL) [^\]]*\]/g, '[$1 0ms]');
    }
    // Code-unit order, not localeCompare. Both sides only have to agree with
    // EACH OTHER, and this runs in page.evaluate — i.e. in the measurement
    // browser on the HOST, one per run, not in either container — so the two
    // sides already share a collation and localeCompare would have been correct
    // here. `<` is just one fewer unstated premise: it cannot be changed by a
    // locale, and nothing reads this order for human consumption. Do not
    // "restore" localeCompare on the grounds that it reads better.
    lines.sort((a, b) => {
      const x = a.textContent ?? '';
      const y = b.textContent ?? '';
      return x < y ? -1 : x > y ? 1 : 0;
    });
    for (const line of lines) logs.appendChild(line);
  });
});
