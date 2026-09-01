# GitHub Status Dashboard

## Server Restart

Use `bash restart.sh` to restart the server after code changes.

## Error Handling

**Principle: KISS.** Handlers only contain happy-path code. Every error ends at
`console.error`, which `public/error-banner.ts` has patched to also raise the
sticky "There are errors in dev console" banner. No inline error rendering, no
retry buttons, no per-handler error logic.

EXTREMELY IMPORTANT: no try-catch-swallow blocks!!!

**Backend:** All external commands (git, gh, claude) go through `runCmd()` in
`server/lib/helpers.ts`. POST endpoints use `handlePost()`, which catches errors and
returns `{ error: message }` as HTTP 500. The AI stream reports a failed row with
an `ai-error` event, which `stream-patch.ts` turns into a fixed cell text plus a
`streamError` signal carrying the detail.

**Frontend:** there is no frontend error code. `public/error-banner.ts` is the
whole of it, and everything routes through `console.error`:

1. `console.error` is patched to also show the sticky `#_err` banner. So anything
   that reaches the console reaches the user.
2. `window.onerror` and `unhandledrejection` feed into it, which covers every
   uncaught throw and every rejected `@post`.
3. A CAPTURE-phase `error` listener catches a `<script>` that fails to LOAD —
   those fire on the element, do not bubble, and never reach `window.onerror`.
   Without it, a 404 on the datastar bundle renders a page where nothing works
   and the banner stays hidden.

The server puts things IN the console the same way: it patches a signal and a
one-line `data-effect` in `dashboard-html.ts` logs it. That is why the
`streamError` signal exists — a patch can change the DOM, but it cannot write to
the console, and the failed cell tells the user to look there.

## Datastar

The UI layer is Datastar 1.0.3, vendored at `public/vendor/`. The rule is simple
and worth keeping: **the browser runs no code of its own.** The server renders
every fragment (`server/render/`), streams changes as `datastar-patch-elements`
frames, and every interaction is a `data-*` expression — `@post` / `@get` for
anything the server owns, a signal write for anything the page owns.

`public/` holds exactly one file, `error-banner.ts`, and it is there only because
patching `console.error` and listening in the capture phase cannot be expressed
in an attribute. Adding a second file needs the same standard of proof.

Consequences worth knowing before you change something:

- **Coverage is near-empty on purpose.** Datastar expressions are compiled by
  `Function()` and istanbul cannot see them. `shaka-perf audit
  --categories=code_coverage` still runs and must keep running, but do not read
  the percentage as a signal about this app. See `server/lib/coverage.ts`.
- **`el`, not `$el`,** inside a `data-on:` expression. `$el` parses as a signal
  named "el", evaluates to undefined, and fails silently.
- **Every URL that carries an `index` must carry `${query}`** — the page's
  `sid` plus the run's `test_run_id`. An index is a position in a SNAPSHOT, and
  the write endpoints resolve their data directory from the run id. Omit it and
  the request 500s in ~20ms and patches nothing, which presents as a timeout.
- `bin/check-invariants.mjs` asserts these and a dozen other silent traps. Run it.

## Commit messages
Commit messages will be shown to users in the auto-update feature.
So make them small and relevant to changes in behavior and not in code base.
People should quiclky understand what changed without all the internal kitchen.

## AB tests (shaka-perf)

**Wait for the prefetch sweep BEFORE warming, after any rebuild or restart.**
The service prefetches AI statuses, so a page rendered once the sweep has settled
carries its statuses in the HTML and needs no stream at all. A page rendered
DURING the sweep has `loading` baked in instead, and from then on only the stream
can fill it — one page-load's timing decides whether a test needs zero AI calls
or twenty. Poll until it stops falling:

    curl -s localhost:3033/ | grep -c 'loading\.\.\.'

Settled is **1, not 0**: one PR's `gh pr diff` exceeds GitHub's 300-file cap, so
that row never resolves. Skipping this wasted a full 10-minute warm pass, and the
failure reads as `settleAi: 18 rows still loading ... no ai-done is arriving`,
which looks exactly like a broken app rather than a page captured too early.

**Then warm the cache before running any suite:** `WARM_CACHE=true shaka-perf compare --categories=visreg`,
then run what you actually wanted. Every other test's time budget assumes a warm
gh/claude proxy cache. Which subcommand to run for build/start/stop:
`.claude/skills/ab-servers/SKILL.md`. Failure triage:
`.claude/skills/setup-docker-servers-for-ab-tests/references/troubleshooting.md`.
How to write a test that isn't a false PASS: `../shakaperf/writing-good-ab-tests.md`.

### Start the host cmd-proxy yourself, once

```
node twin-servers/host-cmd-proxy.mjs
```

### NEVER restart the twin-servers app — rebuild instead

**Prohibited:** `shaka-perf servers start-servers`, `start-containers`, or anything
that bounces the app process while leaving the volumes in place.
**Use instead:** `shaka-perf servers build`, which recreates the containers.

`restart.sh` is for the plain local dev server only. It has nothing to do with
twin-servers, and must not be used to "fix" a twin-servers side.

Two reasons, both cost real time when ignored:

1. **A restart under an open page ruins that page's run.**
   A page is bound to the server state it rendered against, and a restart throws
   that away underneath it.

   On the **control** side (pinned to an older commit) this is silent: its
   `pendingPRData` is only ever set by `/api/status` and never cleared, so it is
   null *only* on a freshly started server. The reconnecting stream gets
   `ai-error {"error":"No PR data available. Reload the page."}`, and the page
   never reloads, never fails, and sits at `queued…` until `settleAi` expires —
   a guaranteed ten-minute wait rather than an interruption.

   The **servicified** server fails loudly instead: a page quotes back the
   snapshot id it rendered against (`?sid=`), a restart empties the snapshot
   store, and `/api/ai-stream` answers 400 `No PR data for sid=…`. That is a
   fatal stream error, so the `data-on:datastar-fetch` handler in
   `dashboard-html.ts` raises the banner and the run fails fast. Better, but still a lost run.

2. **A restart preserves each side's `data/`, and those two volumes drift.**
   `control_volume` and `experiment_volume` are separate
   (`twin-servers/docker-compose.yml:9,26`), so `data/ai-cache` and the
   correspondence maps are per-container. Any run that ends asymmetrically — a
   timeout, a kill, a bounce — leaves one side holding entries the other lacks,
   and a restart carries that forward forever. A rebuild wipes both, so both
   sides start byte-identical.

