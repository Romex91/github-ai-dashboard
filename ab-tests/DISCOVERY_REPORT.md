# Discovered AB Tests — GitHub Status dashboard

The dashboard is a **single-page app**: one route (`/`) with client-side tabs
(Pull Requests / Issues / Correspondence / Checkouts). Coverage is therefore a
snapshot per tab plus the safe client-side interactions, captured in the app's
pristine **server-rendered** state.

## Tests

| File                                  | Tests | Status | Notes                                                        |
| ------------------------------------- | ----- | ------ | ------------------------------------------------------------ |
| `ab-tests/pull-requests.abtest.ts`    | 3     | PASS   | PRs tab, Fold all, Repo picker dialog. Repo-picker is desktop-scoped. |
| `ab-tests/issues.abtest.ts`           | 1     | PASS   | Issues tab. |
| `ab-tests/correspondence.abtest.ts`   | 1     | PASS   | Correspondence tab. |
| `ab-tests/checkouts.abtest.ts`        | 1     | PASS   | Checkouts tab. |

Shared helpers live in `ab-tests/_shared.ts` (not a test file).

Tests:
1. **PRs tab** — `My Open PRs`, `PRs Waiting for My Review`, repo/title/days, action buttons.
2. **Issues tab** — `Issues Assigned to Me`, `Issues I Created`.
3. **Correspondence tab** — period `<select>`, mentioned/commented PR & Issue sections, (disabled) ARCHIVE buttons.
4. **Checkouts tab** — the 23 discovered local clones with their `~/checkouts/…` paths, branches, and clean/dirty/diverge chips.
5. **Fold all sections** (PRs file) — safe client-side interaction: clicks "Fold all", asserts sections collapse (`▶`).
6. **Repo picker dialog (read-only open)** (PRs file) — clicks a PR's "checkout" button, which only runs a **read-only** `/api/repo-scan`, and snapshots the resulting modal. Inner Checkout/Pull/Clone buttons are **never** clicked.

Statuses:
- **PASS** — control and experiment identical (0 diff). Both sides run the same branch, so every test is a clean 0-diff baseline.

Total: 4 files, 6 tests (6 passing, 0 A/B diffs, 0 needs-review).
Output: `./ab-tests/`
Run: `shaka-perf compare --categories visreg`

## How determinism + safety are achieved

The page renders server-side via `/api/status`, then an **AI stream**
(`/api/ai-stream`) and **repo scans** asynchronously rewrite the status/branch/CI
cells with non-deterministic `claude` output and per-second "Running for Ns"
timers. Each test's `onBefore` intercepts every `/api/*` endpoint except
`/api/status` with a **benign mock response** (and mocks the AI stream as an
empty event-stream). This:
- keeps the page in its pristine, server-rendered state — identical on both sides and stable to screenshot;
- **guarantees no test can fire a state-mutating request** — a mocked request never reaches the server, so even an accidental click can't touch a local file.

Loading animations are frozen (`animation:none`) and the `.loading` pulse class
is stripped before capture.

## Coverage decisions

### UI elements deliberately NOT clicked (would alter local files / spawn procs)

Per the brief, these were classified by reading the code and excluded:

| Element                          | Handler → endpoint                         | Why excluded                                         |
| -------------------------------- | ------------------------------------------ | ---------------------------------------------------- |
| Repo-picker "Checkout branch" / "Pull latest" | `repo-picker.js` → `POST /api/repo-sync` | `git checkout` / `git pull` on a local clone         |
| Repo-picker "New clone… → Clone" | → `POST /api/chat` (action `clone`)        | `gh repo clone` + checkout                           |
| "chat" (checkouts/PR rows)       | `inlineChat` → `POST /api/chat`            | git ops + writes a prompt file + launches a terminal |
| IDE buttons                      | `inlineIDE` → `POST /api/open-ide`         | spawns an external editor (also: none present in-container) |
| "ARCHIVE" / unarchive / mark-important | → `POST /api/correspondence-*`       | writes JSON under `data/`                            |
| Period `<select>`                | `onchange` → `POST /api/period`            | writes `data/period.json` and reloads                |

The repo-picker's **"checkout" opener** is included (it only triggers a
read-only `/api/repo-scan`); the dialog is snapshotted without touching its
destructive inner buttons.

### Not present in this environment

- **"manage" archive/unimportant popups** — only render when archived/unimportant items exist; the container starts with empty `data/`, so they're absent.
- **"UPDATE AVAILABLE" / unpushed-commits buttons** — gated on the self-update check, which is disabled under `TWIN_SERVERS`.

## Responsive (A8)

The table reflows to a stacked layout below 900px (`@media (max-width:900px)`);
the nav-tabs and all sections remain present at every viewport, so no
viewport-specific selectors vanish. All tab tests run at desktop/tablet/phone;
the repo-picker dialog is desktop-scoped (viewport-independent content).

## Known flakiness (not a test defect)

`/api/status` fatals the whole render if **any** of its ~10 `gh` calls hits a
transient error (the app's KISS error model), leaving the loading screen up.
When that happens a test times out and the engine retries (up to 3×); the
loading screen's timing-dependent logs differ between the two sides, so it can
never false-pass. Final runs are green, but individual runs may retry and be
slow. Root fix would be per-call resilience in `/api/status` — out of scope here.
