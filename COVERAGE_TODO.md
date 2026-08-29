# COVERAGE_TODO — what needs a human decision

UI that no A/B test can reach without changing data the test agents aren't
allowed to touch (GitHub, your local checkouts, or the containers' `data/`).

**Coverage: 53.2% → 71.5%** (347/652 → 467/653 statements) across this pass,
6 tests → 16. That 71.5% is a floor — the highest-coverage test failed on
contention during the measuring run.

---

## Needs you (ranked by what I'd do first)

**1. Stop the test rig writing to `data/`.** `settleAi` drives the real AI
stream, and the server persists from inside it — `onMarkUnimportant`,
`onAutoUnarchive`, `onResetUnimportant` all `writeFileSync` with no request
involved, so no test-side stub can intercept them. The two containers then
accumulate the same items in *different orders* and the popup screenshots diff.
Currently worked around by sorting in the test.

*Fix shape:* **not** "skip the writes" — there is no in-memory layer to fall back
on. `readUnimportant()` / `readArchive()` are fresh `readFileSync` calls on every
access (`server.js:264, 336, 393, 395, 404, 408`), so the file *is* the state.
Skipping the write discards the map immediately and auto-triage stops working.

Instead, under `TWIN_SERVERS` load the maps into module-level variables at boot
(from the seeded fixture in item 2) and have the read/write helpers use those
instead of disk. One indirection, not four gated call sites. Gives all three
properties at once: both containers start byte-identical, in-run changes stay
visible to the UI so auto-triage is still under test, and nothing outlives the
process so the next run starts identical again. Same idiom as the
`buildCloneIndex` memo. Lets the sort workaround be deleted.

**2. Seed the triage popups from a fixture.** `correspondence-archive.json` and
`correspondence-unimportant.json` live only in each container's `data/`. When
absent, the server renders the whole div `display:none`, so `manage` can never be
clicked. The unimportant one repopulates itself from the AI stream — which means
**the two popup tests fail on a freshly-built container and pass on one that has
already served a run.** Order-dependent across runs.

*Needs:* both files seeded identically into both containers at build/stage time,
with at least one entry inside the current correspondence window. Seeding lives
in the container volume, outside this repo.

**1 and 2 are one change, not two.** Seeding alone moves the drift to run 2;
memory-backing alone starts from an empty map and the popups never render. The
seed supplies the boot state that item 1's module-level maps load from — do
either half on its own and it doesn't work.

**3. Stage clones in varied git states.** `renderCloneRow()` has four endings;
the staged checkouts only ever produce one (`Checkout branch`). Need one clone
on the PR branch and clean, one dirty, one diverged. The mount is read-only by
design, so only staging can do it. *Unlocks ~10 statements and four dialog
states a user actually sees.*

**4. Make the container repo behind/ahead of origin.** The whole update overlay,
update popup, UPDATE AVAILABLE and unpushed-commits buttons only render when
`checkForUpdates()` sees `behind > 0` / `ahead > 0`. Container's `~/app` is at
origin. *Unlocks a modal nobody has ever screenshotted.*

**5. One PR whose branch is checked out in a staged clone.** Would let a test
wait on that row's badge and cover `drainScanQueue()`'s success path (~20
statements) — the background-scan route to decorations that `Repo picker
checkout result` currently reaches only via explicit checkout.

**6. Rulings, not work** — say "leave uncovered" and I'll stop tracking these:
- `No local clone found` — needs a PR from a deliberately unstaged repo; any
  specific PR breaks the day it merges.
- `updateInlineActions()` stale-clone cleanup — needs two PRs sharing one clone.
- Auto-triage (`autoArchive`, `auto-unarchive`, `reset-unimportant`) — needs live
  GitHub activity. I won't stub the SSE stream; a screenshot of a stub is a
  screenshot of a stub.

---

## App bugs found

**FIXED today**

- **Single enqueue slot.** One module-level `enqueueAIItems` shared by every
  client; each new stream overwrote it and each close nulled it, so a second
  dashboard tab silently broke the first — `/api/ai-enqueue` answered
  `{"ok":true}` and enqueued nothing. Now a `Map` keyed per page.
- **Control never released failed rows.** `onSSE(eventSource, 'ai-error', () => {})`
  never ran (onSSE short-circuits on payloads carrying `error`), so a failed row
  kept `.status-loading` forever. Ported experiment's `releaseRow` to control.

**OPEN — worth your attention**

- **B0. Enqueue race, introduced by the fix above.** The page generates
  `AI_STREAM_ID` synchronously, opens the EventSource *asynchronously*, then
  POSTs 50ms later (`dashboard.js:247,539`). If the server hasn't handled the SSE
  connection yet, `/api/ai-enqueue` 500s with *"No open AI stream"*. **This hits
  real users** — any page slow to establish its stream gets rows that never
  start. *Fix: await the stream's `open`, or have the server briefly hold an
  enqueue for an unregistered sid.*

- **B1. The "important" button is unreachable on a phone.**
  `#archive-popup .archive-item` is a flex row whose `<a>` has
  `word-break: break-all` (`dashboard-html.js:345-347`), so a long PR title wraps
  across `.unarchive-btn` and takes its pointer events. Phone fails outright,
  tablet is on the edge, desktop is fine. A thumb opens the PR instead of
  restoring the item. *Fix: `flex-shrink: 0` on the button, `min-width: 0` on the
  `<a>`.* The test runs desktop-only rather than force-clicking past the overlap.

- **B2. `copyCmd()` is dead code.** `dashboard.js:132-140` reads `data-cmd` off
  `.checkout-cmd` — nothing renders that element. Only four orphan CSS rules and
  `bin/anonymize.js:48` reference it. Deleting it takes 6 unreachable statements
  out of the denominator.

---

## One thing to look at that isn't a coverage gap

**Exactly one row fails, in 16 of 33 test-viewport units** — always exactly one,
never more. That's not flakiness, that's one specific item failing reproducibly.
It's invisible because `allowList: ['Failed to load resource', 'Command failed:']`
swallows the message.

Consequence: **about half the captures contain a row reading "failed — see dev
console"** instead of a real claude status. Both sides agree, so visreg stays
green — but a green diff of two identically-broken pages is weaker evidence than
it looks. Coverage data can count the failures but can't name the row. Worth
opening one capture and deciding whether that's acceptable.

---

## Deliberately uncovered (no action needed)

`explainErrorBanner()` calls `alert()`, which freezes the automation session.
`window.onerror` / `unhandledrejection` and both "stream connection lost"
handlers require a `console.error`, which fails the test correctly.
`changePeriod()` ends in `location.reload()` — the reloaded page is already
captured. Guard clauses. `restoreFoldState()` on load, because
`clearPersistedUiState()` wipes localStorage per document on purpose — our own
isolation guard, not a data problem.
