# ADR-P8-02: forward-only migrations, previewed against a scratch copy, confirmed once on first open after a verified backup

Status: **ACCEPTED** as part of P8 slice 1 at commit 692c013, tag `p8-design-r3` (design acceptance, conditional on the user's engine answer in ADR-P8-01). Nothing is built.

## Context
A store with a schema has to change it. Up/down pairs put the least-tested code in the product at the moment it matters most,
and a migration that runs automatically on load can destroy data before anyone has seen it. Three constraints shape this ADR:
the preview cannot share the run's state (a write-suppressed store is a different store, so a step that reads an earlier
step's output invents or misses conflicts); "a backup in the same session" is meaningless if a reload loses it; and the
shipped behaviour is not the builder's to choose - main relayed the product decision on 2026-12-02 08:27: **the first open
shows the migration's preview summary and asks once before it runs, with the verified backup already taken.** Automatic means
nobody has to find a hidden setting. It does not mean touching the user's data with no screen.

## Decision
- A migration is a named step: version, precondition, `up(store)` safe to run twice, and a checksum of what it wrote. The
  runner reads the stored version, runs every step above it in order, and records the new version last. A failed precondition
  stops with a named reason and leaves the version untouched.
- There is no `down()`. Rollback is the backup (ADR-P8-05).
- **The preview runs against a scratch database seeded from a read of the live one.** Same starting data, real writes,
  discarded afterwards; the live store is untouched because the writes went elsewhere. The accompanying rule: a step may read
  only data present at its start or written by itself, and a step that reads another step's output is a review reject. The gate
  is `tests/persistence/migrations.test.js` comparing the scratch preview's report with the run's report field by field on the
  same seed, so a preview that drifts from the run fails a test rather than being noticed later.
- **The shipped first open, in this order:**
  1. write and verify the pre-migration backup in the store, recording its id and checksum in `meta.lastBackup` (ADR-P8-05).
     A backup that fails (quota) stops here with a named reason; no migration runs and the app stays on its pre-migration path.
  2. run the scratch preview and render its summary **in the first-run path**: version A to B, projects and files carried,
     records carried, what is left in place (the `not-migrated` and `never-migrate` classes from `docs/P8_V5_KEYS.md`), that a
     verified backup exists, and that it can be downloaded now.
  3. one confirmation button on that screen runs the migration; the same screen offers the download. Declining leaves the store
     untouched, records the decline with its date so the app does not re-ask in the same session, and the question returns on
     the next open.
  4. the run verifies its own result against the preview's report (counts and checksums) and, on any failure, restores from
     the backup taken in step 1.
- **The declined state is named (acceptance condition 4).** The decline record lives in `sessionStorage`
  (`forge.p8.migration.declined = {at, fromVersion, toVersion}`), not in `meta`: a record in `meta` would survive the reload, so
  "does not re-ask in this session" and "the question returns on the next open" could not both be true, and a user who declined
  once would be stuck on the old path with no way to say yes. While it is declined the store exists at its base schema version
  with the verified backup record and no migrated user data (the backup is taken before the question, so the database exists
  either way); the app runs entirely on its V5 path, every read reports `v5`, and **no P8 feature is reachable** - the P8 panel
  entry is hidden while `meta.migration.state` is `declined`. The phase report states that the shipped migrated path is
  consent-gated, so its evidence is the test suite and a clean-extract gate, not the user's own machine.
- `forge.persistence.migrate` remains for tests only. A flag that ships off would mean the shipped product never migrates; a
  migration with no screen would mean rewriting a project the user did not agree to change. Neither ships.
- The preview summary is a component of the first-run path (slice 4), and slice 7's panel renders the same component for a
  manual re-run. One implementation, so the two screens cannot disagree.

## Consequences
- Preview and run cannot disagree about the data they see, because they see the same data, and a test compares their reports.
- A migration failure lands back on the pre-migration state through the same restore path every other rollback uses.
- The user sees one screen and one question, once per store version, and the backup exists before the question is asked.
- The cost is a scratch copy of the store at migration time, bounded by the store's own caps and discarded immediately, plus a
  first-run screen that has to be kept in step with the panel (which the shared component handles).
