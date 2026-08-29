# GitHub Status Dashboard

## Server Restart

Use `bash restart.sh` to restart the server after code changes.

## Error Handling

**Principle: KISS.** Handlers only contain happy-path code. All errors go to `showError()` which does `console.error` + shows a sticky banner "There are errors in dev console". No inline error rendering, no retry buttons, no per-handler error logic.

EXTREMELY IMPORTANT: no try-catch-swallow blocks!!!

**Backend:** All external commands (git, gh, claude) go through `runCmd()` in `helpers.js`. POST endpoints use `handlePost()` which catches errors and returns `{ error: message }` as HTTP 500. SSE streams send errors via `ai-error` / `fatal` events with `{ error: message }`.

**Frontend:** Two layers catch everything:
1. `onSSE` wrapper — parses JSON, checks `d.error`, calls handler. If `d.error` exists or handler throws, calls `showError`. Individual SSE handlers are pure happy path.
2. Global `unhandledrejection` / `window.onerror` — catches fetch rejections and any uncaught throws. Fetch `.then()` chains throw on `d.error` responses, converting them to unhandled rejections.

## Commit messages
Commit messages will be shown to users in the auto-update feature.
So make them small and relevant to changes in behavior and not in code base.
People should quiclky understand what changed without all the internal kitchen.

## AB tests (shaka-perf)

**Warm the cache before running any suite:** `WARM_CACHE=true shaka-perf compare --categories=visreg`,
then run what you actually wanted. Every other test's time budget assumes a warm
gh/claude proxy cache. Full procedure and failure triage:
`.claude/skills/run-abtests/SKILL.md`.

### NEVER restart the twin-servers app — rebuild instead

**Prohibited:** `shaka-perf servers start-servers`, `start-containers`, or anything
that bounces the app process while leaving the volumes in place.
**Use instead:** `shaka-perf servers build`, which recreates the containers.

`restart.sh` is for the plain local dev server only. It has nothing to do with
twin-servers, and must not be used to "fix" a twin-servers side.

Two reasons, both cost real time when ignored:

1. **A restart under an open page silently converts that run into a timeout.**
   `pendingPRData` (`server.js:110`) is only ever set by `/api/status` and is never
   cleared, so it is null *only* on a freshly started server. Restart under a live
   page and its reconnecting EventSource gets
   `ai-error {"error":"No PR data available. Reload the page."}` — the page never
   reloads, never fails, and sits at `queued…` until `settleAi` expires. The run
   is not interrupted; it is turned into a guaranteed ten-minute wait.

2. **A restart preserves each side's `data/`, and those two volumes drift.**
   `control_volume` and `experiment_volume` are separate
   (`twin-servers/docker-compose.yml:9,26`), so `data/ai-cache` and the
   correspondence maps are per-container. Any run that ends asymmetrically — a
   timeout, a kill, a bounce — leaves one side holding entries the other lacks,
   and a restart carries that forward forever. A rebuild wipes both, so both
   sides start byte-identical.

**After any rebuild the proxy cache is cold** (it is in-memory and dies with the
`shaka-perf servers` session — observed going 357 → 2 entries). Run the warm-up
suite before drawing any conclusion from timings.
