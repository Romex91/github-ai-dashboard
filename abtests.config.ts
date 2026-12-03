import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { defineConfig, assignPortsAutomatically, DESKTOP_VIEWPORT, DESKTOP_TALL_VIEWPORT, TABLET_VIEWPORT, PHONE_VIEWPORT, PHONE_TALL_VIEWPORT } from 'shaka-shared';
import { applyGlobalBeforeNavigate } from './ab-tests/shared';

// If either port is taken, BOTH shift up together — preserving the gap — and the
// pair is remembered per project so it stays stable across runs. The same pair
// feeds the URLs and twinServers.ports below, so they cannot drift.
const { control: CONTROL_PORT, experiment: EXPERIMENT_PORT } = assignPortsAutomatically({ control: 3020, experiment: 3030 });

// Measured on an 8-core box, warm cache, `--burn 2` (90 units):
//
//   P   wall     clean
//   4    9.9m    90/90   <- here
//   5    9.9m    88/90
//   6   10.0m    82/90
//   8    9.2m    82/90
//
// Speed stops improving at 4 — past it the limit is the containers, not the
// pool — and stability falls off a cliff, always the same repo-picker units
// whose ~20-repo git scan stops fitting in SCAN_TIMEOUT_MS. cores/2 is the shape
// of it: each worker drives two pages against containers that are the
// bottleneck.
const PARALLELISM = Number(process.env.SHAKAPERF_PARALLELISM)
  || Math.max(1, Math.floor(os.cpus().length / 2));

// The tray app's window, as a viewport. tray/main.mjs sizes its page as a share
// of the screen, and tray/window.json holds the default share (the server's
// /api/tray-window reads it too): here, that share of a 1440x900 laptop screen.
// Desktop Chromium at 1x, which is what Electron is.
const TRAY_SHARE = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'tray/window.json'), 'utf8')) as { width: number; height: number };
const TRAY_VIEWPORT = {
  label: 'tray',
  width: Math.round(1440 * TRAY_SHARE.width / 100),
  height: Math.round(900 * TRAY_SHARE.height / 100),
  formFactor: 'desktop' as const,
  deviceScaleFactor: 1,
};

// Narrows the suite to warm-cache.abtest.ts and widens every budget in
// shared.ts to cold-run size.
const WARM_CACHE = process.env.WARM_CACHE === 'true';

// Lighthouse's DESKTOP numbers, not its mobile preset. The subject is a
// localhost dashboard in a container viewed on a desktop, so the mobile
// penalty bought nothing and cost twice: ~4x slower page loads, and a slowed
// CPU makes timings noisier, widening the interval a regression must clear.
// Absolute scores shift, which is fine — every threshold here is
// control-vs-experiment and both sides move together.
const LIGHTHOUSE_CONFIG = {
  throttling: {
    rttMs: 40,
    throughputKbps: 10_240,
    // 0 = don't simulate a network penalty on top of the numbers above.
    requestLatencyMs: 0,
    downloadThroughputKbps: 0,
    uploadThroughputKbps: 0,
    cpuSlowdownMultiplier: 2,
  },
  throttlingMethod: 'simulated' as const,
  logLevel: 'error' as const,
  output: 'html' as const,
  onlyCategories: ['performance'],
  // An unthrottled localhost page that hasn't loaded in 20s is broken, not slow.
  maxWaitForLoad: 20_000,
};

export default defineConfig({
  shared: {
    controlURL: `http://localhost:${CONTROL_PORT}`,
    experimentURL: `http://localhost:${EXPERIMENT_PORT}`,
    // The registry of full viewport definitions. Every label used below must
    // resolve to an entry here; defining one does not run it.
    //
    // 'desktop-tall' (1280x4000, up from the shaka-shared 3000) is registered
    // but is in no default list. One
    // test asks for it by name: period-select.abtest.ts, whose subject sits at
    // the very top of a panel taller than an 800px viewport. At that height
    // shaka-perf scrolls the panel to y=0 to capture it, and .sticky-header
    // (position:sticky, z-index 100) then paints over its first 82px — exactly
    // where the subject is. A viewport the panel fits in means no scroll, so
    // the header stays above it in normal flow.
    // 'phone-tall' (375x3000) is here for the same reason as desktop-tall: one
    // test captures an element taller than the ordinary phone viewport. The
    // ARCHIVE row measures ~793px against phone's 667px, and its
    // `.archive-tooltip` sits ~712px down — 45px past the cut, so the test went
    // green with its own subject missing.
    // 'tray' is the tray app's window; ab-tests/tray-window.abtest.ts asks for it.
    viewportDefinitions: [DESKTOP_VIEWPORT, { ...DESKTOP_TALL_VIEWPORT, height: 4000 }, TABLET_VIEWPORT, PHONE_VIEWPORT, PHONE_TALL_VIEWPORT, TRAY_VIEWPORT],
    // Labels every category runs at unless it names its own (visreg does).
    viewports: ['desktop', 'phone'],
    parallelism: PARALLELISM,
    // Run ONLY the warm-up file during a WARM_CACHE run; run everything EXCEPT
    // it otherwise. The negative lookahead is what keeps the warm-up out of
    // normal suites — ab-tests/warm-cache.abtest.ts also self-guards on the same
    // env var, so neither fence alone can leak it in.
    testPathPattern: WARM_CACHE ? 'warm-cache\\.abtest\\.ts$' : '^(?!.*warm-cache).*\\.abtest\\.ts$',
    retries: 1,
    timeoutMs: 90_000,
    // Applies to EVERY stage; per-category playwrightOptions can override.
    playwrightOptions: {
      browser: 'chromium',
      args: ['--no-sandbox'],
      waitTimeout: 15_000,
    },

    browserConsole: {
      failOn: ['error'],
      allowList: ['Failed to load resource', 'Command failed:'],
    },
    
    beforeNavigate: applyGlobalBeforeNavigate,
  },

  visreg: {
    viewports: ['desktop', 'tablet', 'phone'],
    mismatchThreshold: 0.05,
    maxNumDiffPixels: 50,
    comparePixelmatchThreshold: 0.1,
  },

  perf: {
    numberOfMeasurements: 20,
    regressionThreshold: 50,
    pValueThreshold: 0.05,
    regressionThresholdStat: 'estimator',
    samplingMode: 'simultaneous',
    viewports: ['desktop', 'phone'],
    lighthouseConfig: LIGHTHOUSE_CONFIG,
  },

  audit: {
    viewports: ['desktop', 'phone'],
    lighthouseConfig: LIGHTHOUSE_CONFIG,
  },

  // Twin-servers (Docker A/B infra). `ports` reuses the constants above so the
  // host-port mapping and the URLs visreg/perf hit cannot drift apart.
  twinServers: {
    // This checkout is the experiment side.
    experimentDir: process.cwd(),
    // Baseline: a sibling dir with `-control` appended, so it adapts to whatever
    // the repo is called. `servers build` offers to clone it if missing.
    controlDir: `../${path.basename(process.cwd())}-control`,
    // Local build context; the same relative offset applies under each side.
    dockerBuildDir: '.',
    dockerfile: 'twin-servers/Dockerfile',
    // Procfile/composeFile are resolved relative to this local project dir.
    procfile: 'twin-servers/Procfile',
    composeFile: 'twin-servers/docker-compose.yml',
    ports: {
      control: CONTROL_PORT,
      experiment: EXPERIMENT_PORT,
    },
    // No `setupCommands`: all setup belongs in the Dockerfile so the image is
    // self-contained. They are a last resort for what cannot be baked in.
  },
});
