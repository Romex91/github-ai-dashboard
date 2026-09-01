// Browser-JS code coverage for `shaka-perf audit`, and the type-stripping that
// lets browser files be TypeScript.
//
// THE REPORT IS NEAR-EMPTY BY DESIGN, and that is the finished state, not a
// regression to chase. The Datastar port moved every interaction into a `data-*`
// attribute, so `public/` holds exactly one file — error-banner.ts, and there is
// nothing else left to instrument. `--categories=code_coverage` still runs, and
// still needs to: the audit is what carries the screenshot-coverage assessment.
//
// Datastar expressions are compiled at runtime by Function(), have no file and
// no source key, and istanbul cannot see them. That is a deliberate trade, made
// once, in full knowledge: the alternative was keeping ~400 lines of browser
// code alive purely so a percentage had a denominator.
//
// Everything served from public/ is a real file — there is no build step.
// shaka-perf's audit drains `window.__coverage__` (istanbul) off the page after
// each test runs, so the served code is instrumented at serve time.
//
// ALWAYS ON inside the twin-servers Docker containers: TWIN_SERVERS=true is
// baked into the image, so coverage is automatic with no flag to pass. Outside a
// container (plain `node server.js`) it stays off, so the normal app keeps
// running with zero production deps. The instrumenter (istanbul-lib-instrument)
// is loaded only when coverage is on: baked into the image, a devDep on the host.
//
// Coverage files are keyed by REPO-RELATIVE paths (e.g. `public/error-banner.ts`)
// rather than absolute paths. That matters because the server runs INSIDE a
// container but `shaka-perf audit` runs `nyc` on the HOST: an absolute
// container path (/home/<user>/app/...) is outside the host's cwd and nyc
// silently drops it (the dreaded "0/0" report). A relative key resolves against
// whatever cwd nyc runs in — the repo — so it's counted.
import { createRequire } from 'node:module';
import { stripTypeScriptTypes } from 'node:module';

export const COVERAGE = process.env.TWIN_SERVERS === 'true';

// Load istanbul lazily and synchronously (CJS via createRequire), only when
// coverage is on. A static import would force the dep on the depless prod app.
let instrumenter: { instrumentSync(code: string, key: string): string } | undefined;
if (COVERAGE) {
  const require = createRequire(import.meta.url);
  const { createInstrumenter } = require('istanbul-lib-instrument');
  instrumenter = createInstrumenter({
    // Classic (non-module) browser scripts; parsing as modules would wrongly
    // impose strict mode on them.
    esModules: false,
    compact: true,
    produceSourceMap: false,
    coverageVariable: '__coverage__',
  });
}

/**
 * Erase TypeScript types from a browser file so a <script src> can load it.
 *
 * `mode: 'strip'` overwrites each type annotation with SPACES instead of
 * deleting it, so every statement keeps its original line AND column. That is
 * what makes this safe to combine with coverage: istanbul instruments the
 * stripped text but keys it to the .ts path, and every offset it records still
 * points at the right place in the real source. A transform that reflowed the
 * code would silently misalign the whole report — and it also means the browser,
 * the coverage report and the editor agree on line numbers, so a stack trace
 * from a user's console is still readable.
 */
export function stripTypes(code: string): string {
  return stripTypeScriptTypes(code, { mode: 'strip' });
}

// `relKey` is the file's repo-relative path, used as the istanbul file key (see
// header) so nyc resolves it to the real source.
export function instrumentJs(code: string, relKey: string): string {
  if (!instrumenter) throw new Error('instrumentJs called with coverage off');
  return instrumenter.instrumentSync(code, relKey);
}

// Third-party bundles live under public/vendor/ and are never instrumented.
// Two independent reasons, either one sufficient:
//   - Signal. The datastar bundle is 33KB of minified library. In the
//     denominator it drowns the app's own statements, and the percentage stops
//     answering "how much of MY code ran".
//   - Correctness. It is an ES module, and the instrumenter is configured
//     esModules:false (see above), so parsing it would throw at serve time.
export const isVendored = (relKey: string): boolean => relKey.startsWith('public/vendor/');

// Guard: the served dashboard HTML must carry NO executable inline <script>.
// Inline code can only ever be keyed by a path that does not exist on disk, so
// nyc reports it with no source — the hole this whole file exists to close.
// Data still ships inline as <script type="application/json">, which has an
// attribute and so is not matched here. Coverage runs only inside the
// twin-servers containers, so this throws in the test rig, never in the app.
//
// NOTE what this does NOT catch: logic in a Datastar `data-*` attribute, which
// is now nearly all of it (see the header). So this guard is not about the
// coverage percentage. It is about the ONE rule that still holds: if a line of
// real JavaScript ever comes back to this page, it goes in a file under public/,
// never in an inline <script>.
export function assertNoInlineScripts(html: string): void {
  const inline = html.match(/<script>[\s\S]*?<\/script>/g);
  if (inline) {
    throw new Error(
      `${inline.length} inline <script> block(s) in the dashboard HTML. Move the code to ` +
      'a file under public/ and load it with <script src>, or ship data as ' +
      '<script type="application/json">. See coverage.ts.',
    );
  }
}
