// Browser-JS code coverage for `shaka-perf audit`.
//
// Every line of the dashboard's browser JS lives in a real file under public/
// — there is no build step. shaka-perf's audit drains `window.__coverage__`
// (istanbul) off the page after each test runs, so to get a coverage report we
// instrument the served JS with istanbul at serve time.
//
// ALWAYS ON inside the twin-servers Docker containers: TWIN_SERVERS=true is
// baked into the image, so coverage is automatic with no flag to pass and no
// opt-in. Outside a container (plain `node server.js`) it stays off, so the
// normal app keeps running with zero production deps. The instrumenter
// (istanbul-lib-instrument) is only loaded when coverage is on; it's baked into
// the twin-servers image and is a devDep on the host.
//
// Coverage files are keyed by REPO-RELATIVE paths (e.g. `public/repo-picker.js`)
// rather than absolute paths. That matters because the server runs INSIDE a container but `shaka-perf audit` runs `nyc`
// on the HOST: an absolute container path (/home/<user>/app/...) is outside the
// host's cwd and nyc silently drops it (the dreaded "0/0" report). A relative
// key resolves against whatever cwd nyc runs in — the repo — so it's counted.
import { createRequire } from 'node:module';

export const COVERAGE = process.env.TWIN_SERVERS === 'true';

// Load istanbul lazily and synchronously (CJS via createRequire), only when
// coverage is on. A static import would force the dep on the depless prod app.
let instrumenter;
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

// Instrument one served file. `relKey` is its repo-relative path, used as the
// istanbul file key (see header) so nyc resolves it to the real source.
export function instrumentJs(code, relKey) {
  return instrumenter.instrumentSync(code, relKey);
}

// Guard: the served dashboard HTML must carry NO executable inline <script>.
// Inline code can only ever be keyed by a path that does not exist on disk, so
// nyc reports it with no source — the hole this whole file exists to close.
// Data still ships inline as <script type="application/json">, which has an
// attribute and so is not matched here. Coverage runs only inside the
// twin-servers containers, so this throws in the test rig, never in the app.
export function assertNoInlineScripts(html) {
  const inline = html.match(/<script>[\s\S]*?<\/script>/g);
  if (inline) {
    throw new Error(
      `${inline.length} inline <script> block(s) in the dashboard HTML. Move the code to ` +
      'a file under public/ and load it with <script src>, or ship data as ' +
      '<script type="application/json">. See coverage.js.',
    );
  }
}
