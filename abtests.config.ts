import * as path from 'node:path';
import { defineConfig, assignPortsAutomatically, DESKTOP_VIEWPORT, TABLET_VIEWPORT, PHONE_VIEWPORT } from 'shaka-shared';

// Auto-assign the control/experiment host ports from a required preferred pair.
// If either port is in use, BOTH shift up by 1 together — preserving their gap —
// until the first free pair is found; the pair is then remembered per project
// (in ~/.shaka-perf/ports.json) so it stays stable across runs. Set
// SHAKAPERF_CONTROL_PORT / SHAKAPERF_EXPERIMENT_PORT to override entirely. The
// same pair feeds the URLs and twinServers.ports below, so they can't drift.
const { control: CONTROL_PORT, experiment: EXPERIMENT_PORT } = assignPortsAutomatically({ control: 3020, experiment: 3030 });

export default defineConfig({
  shared: {
    controlURL: `http://localhost:${CONTROL_PORT}`,
    experimentURL: `http://localhost:${EXPERIMENT_PORT}`,
    viewports: [DESKTOP_VIEWPORT, TABLET_VIEWPORT, PHONE_VIEWPORT],
    parallelism: 4,
    // One retry: under load the heaviest tab's real AI stream can miss the
    // settle window on a cold proxy cache; the first attempt warms the shared
    // gh/claude cache so the retry settles fast.
    retries: 1,
    // Per-test budget — settleAi drives the REAL claude stream to completion on
    // every visible row. Warm (cached) runs finish in seconds; this covers a
    // cold run sharing the host proxy's capped concurrency. Exceeds settleAi's
    // own 240s wait.
    timeoutMs: 300000,
  },

  visreg: {
    viewports: ['desktop', 'tablet', 'phone'],
    defaultMisMatchThreshold: 0.1,
    maxNumDiffPixels: 50,
    comparePixelmatchThreshold: 0.1,
    engineOptions: {
      browser: 'chromium',
      args: ['--no-sandbox'],
    },
  },

  perf: {
    numberOfMeasurements: 20,
    regressionThreshold: 0.1,
    pValueThreshold: 0.05,
    regressionThresholdStat: 'estimator',
    samplingMode: 'simultaneous',
    lighthouseTimeoutMs: 45_000,
    viewports: ['desktop', 'phone'],
  },

  audit: {
    lighthouseTimeoutMs: 45_000,
    viewports: ['desktop', 'phone'],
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
