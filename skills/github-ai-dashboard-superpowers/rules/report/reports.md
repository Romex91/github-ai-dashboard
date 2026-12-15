The report about to be asked, by its text view, if it breaks one of the rules below. A code section's text view carries its lines, as the page shows them. Name the report, the rule, and what to change.

# Real evidence: what is shown was built and run, never sketched.
BAD: a decision report whose options were never built: "C: A gear per check — it would look like ⚙ ⚙ ⚙ next to Questions".
GOOD: the judge names it:
  stop-gear: option C is described, not built; build it and screenshot it

# AI-written text is never drawn as a picture.
BAD: a report showed the judge's findings as a console screenshot, "report console --left-output-file findings.txt".
GOOD: the judge names it:
  insight-check: a model's output drawn as a console; show how often it fired as a measurement instead

# Code is shown as a diff, never as a screenshot.
BAD: a report's pair was two screenshots of an editor, before and after the change.
GOOD: the judge names it:
  zoom-fix: code shown as screenshots; use report code with notes

# Steps are what the user does in the app.
BAD: "See it yourself: 1. Run node probe.mjs 2. Read probe.out"
GOOD: the judge names it:
  page-reload: the steps run a script; lead the user through the app (open a report, stop its agent, watch the Pick bar)

# Page speed comes from shaka-perf; any other number says how it was measured.
BAD: "Page loads 30% faster (measured: opened it 3 times)".
GOOD: the judge names it:
  speed-fix: page speed timed by hand; use shaka-perf compare and name the command in how
  (A time that is not page speed, such as seconds until a page turns read-only, timed by a probe the report describes, is fine.)

# Every side has the same setup.
BAD: option A screenshotted on the twin servers' seed data, option B on the live dashboard with other rows.
GOOD: the judge names it:
  rows-look: A and B show different data; same page, viewport and data on every side

# The "before" is the code before the change, captured the same way as the "after".
BAD: the "before" screenshot was taken after the fix, with the fix switched off by hand in the browser.
GOOD: the judge names it:
  fold-fix: the before side is not the base commit; capture it from the base commit or before the change

# Bundle sizes are compared the way the project's own size check compares them.
BAD: "bundle grew 4 KB (brotli)", while the project's CI check compares gzip.
GOOD: the judge names it:
  deps-bump: brotli moves between two builds of the same code; compare gzip, as the CI size check does, and say so in how

# A change that shows on a phone is shown at phone width (390 px).
BAD: a fix to the mobile menu shown in 1600 px desktop screenshots, the menu a speck in the corner.
GOOD: the judge names it:
  mobile-menu: shown at desktop width; screenshot at 390 px

# A CI fix needs only its annotated diff, and steps to see it when the user can follow them.
(The user, 2026-12-15: "simplify the requirements for CI fixes. Report should show annotated code diff with changes on the right and maybe repro steps when applicable.")
A fix to CI (a CI config, a workflow, a compose file a CI job runs, a CI script) is shown by its code diff: the code before on the left, the fix on the right, each change noted with what it does. The failing CI job and the passing one, by name or link, are its evidence. Ask for nothing more: no local reproduction, no measurement, no memory or timing numbers, no same-setup rule between a CI log and a local run.
BAD: a review of `shm_size: 2gb` for CI's Postgres, refused 8 times: for a local run on other data, a build time, the CI machine's peak memory (CircleCI does not report it).
GOOD: the judge lets it through: the compose file's diff with `shm_size: 2gb` on the right, noted "two index builds at once fit in shared memory", and job 4496029 failing next to job 4497719 passing.

Refusal: These reports break the report rules: {found}. Fix each, attach again, then ask again.
