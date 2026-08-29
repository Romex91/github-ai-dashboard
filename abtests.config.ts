import * as os from 'node:os';
import * as path from 'node:path';
import { defineConfig, assignPortsAutomatically, installRequestBlocking, DESKTOP_VIEWPORT, TABLET_VIEWPORT, PHONE_VIEWPORT } from 'shaka-shared';
import { blockDynamic } from './ab-tests/_shared';

// Auto-assign the control/experiment host ports from a required preferred pair.
// If either port is in use, BOTH shift up by 1 together — preserving their gap —
// until the first free pair is found; the pair is then remembered per project
// (in ~/.shaka-perf/ports.json) so it stays stable across runs. Set
// SHAKAPERF_CONTROL_PORT / SHAKAPERF_EXPERIMENT_PORT to override entirely. The
// same pair feeds the URLs and twinServers.ports below, so they can't drift.
const { control: CONTROL_PORT, experiment: EXPERIMENT_PORT } = assignPortsAutomatically({ control: 3020, experiment: 3030 });

const PARALLELISM = Math.max(1, Math.floor(os.cpus().length / 2));

const LIGHTHOUSE_CONFIG = {
  throttling: {
    rttMs: 150,
    throughputKbps: 1638.4,
    requestLatencyMs: 562.5,
    downloadThroughputKbps: 1474.56,
    uploadThroughputKbps: 675,
    cpuSlowdownMultiplier: 4,
  },
  throttlingMethod: 'simulated' as const,
  logLevel: 'error' as const,
  output: 'html' as const,
  onlyCategories: ['performance'],
  maxWaitForLoad: 60_000,
};

export default defineConfig({
  shared: {
    controlURL: `http://localhost:${CONTROL_PORT}`,
    experimentURL: `http://localhost:${EXPERIMENT_PORT}`,
    // The registry of full viewport definitions. Every label used below must
    // resolve to an entry here; defining one does not run it.
    viewportDefinitions: [DESKTOP_VIEWPORT, TABLET_VIEWPORT, PHONE_VIEWPORT],
    // Labels every category runs at unless it names its own (visreg does).
    viewports: ['desktop', 'phone'],
    parallelism: PARALLELISM,
    // One retry: under load the heaviest tab's real AI stream can miss the
    // settle window on a cold proxy cache; the first attempt warms the shared
    // gh/claude cache so the retry settles fast.
    retries: 1,
    // Per-test budget — settleAi drives the REAL claude stream to completion on
    // every visible row, and settleDashboard alone allows 120s for the
    // container's /api/status render. The framework default (120s) cuts both
    // short. Exceeds settleAi's own 240s wait.
    timeoutMs: 300_000,
    // Browser-launch options for EVERY stage (visreg, perf, audit, a11y and the
    // code_coverage re-run). `visreg.playwrightOptions` / `perf.playwrightOptions`
    // can override per key.
    playwrightOptions: {
      browser: 'chromium',
      args: ['--no-sandbox'],
      waitTimeout: 60_000,
    },

    browserConsole: {
      failOn: ['error'],
      allowList: ['Failed to load resource', 'Command failed:'],
    },
    
    beforeNavigate: async ({ context }) => {
      await installRequestBlocking(context, ['/recaptcha/']);
      await blockDynamic(context);
    },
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

  // Twin-servers (Docker A/B testing infra). `ports` reuses the constants
  // above so the host-port mapping, the URLs visreg/perf hit, and
  // `servers notify-server-started` all stay in sync. Run `shaka-perf servers`
  // to build + start both sides. If you don't use twin-servers, delete this.
  twinServers: {
    // This checkout is the experiment side. Use `process.cwd()` when running
    // twin-servers from inside the experiment repo (the common case).
    experimentDir: process.cwd(),
    // Baseline (control) checkout: a sibling dir named after this one with
    // `-control` appended, so it adapts to whatever the repo is called rather
    // than a hardcoded name. `servers build` offers to clone it here if missing.
    controlDir: `../${path.basename(process.cwd())}-control`,
    // Local build context. The same relative offset is applied under
    // experimentDir/controlDir when building those images.
    dockerBuildDir: '.',
    dockerfile: 'twin-servers/Dockerfile',
    // Procfile/composeFile are resolved relative to this local project dir.
    procfile: 'twin-servers/Procfile',
    composeFile: 'twin-servers/docker-compose.yml',
    ports: {
      control: CONTROL_PORT,
      experiment: EXPERIMENT_PORT,
    },
    // No `setupCommands` by default: do all setup (install, build, migrate,
    // seed) in the Dockerfile so the image is self-contained. They're a last
    // resort for what can't be baked into an image — chiefly starting an
    // embedded service daemon — and run in both containers at start.
  },
});
