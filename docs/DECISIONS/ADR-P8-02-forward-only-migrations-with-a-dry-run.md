# ADR-P8-02: forward-only migrations, previewed against a scratch copy, gated on a verified backup

Status: PROPOSED (design draft, nothing built).

## Context
A store with a schema has to change it. Up/down pairs put the least-tested code in the product at the moment it matters most,
and a migration that runs automatically on load can destroy data before anyone has seen it. Two review findings shape this
ADR: the preview cannot share the run's state (a write-suppressed store is a different store, so a step that reads an earlier
step's output invents or misses conflicts), and "a backup in the same session" is meaningless if a reload loses it.

## Decision
- A migration is a named step: version, precondition, `up(store)` safe to run twice, and a checksum of what it wrote. The
  runner reads the stored version, runs every step above it in order, and records the new version last. A failed precondition
  stops with a named reason and leaves the version untouched.
- There is no `down()`. Rollback is the backup (ADR-P8-05), and the runner refuses to start without a backup it wrote and
  verified in this database, recorded in `meta.lastBackup` with its id and checksum - so the backup survives a reload and the
  requirement is still checkable after a crash.
- **The preview runs against a scratch database seeded from a read of the live one.** Same starting data, real writes,
  discarded afterwards; the live store is untouched because the writes went elsewhere. The accompanying rule: a step may read
  only data present at its start or written by itself, and a step that reads another step's output is a review reject.
- **The shipped path migrates automatically on first open** (main's decision, 2026-12-02): verified backup, migrate, verify,
  and roll back on any failure. `forge.persistence.migrate` remains for tests only. A flag that ships off would mean the
  shipped product never migrates, and the phase exit would be evidenced only by tests.

## Consequences
- Preview and run cannot disagree about the data they see, because they see the same data.
- A migration failure lands back on the pre-migration state through the same restore path every other rollback uses.
- The cost is a scratch copy of the store at migration time; it is bounded by the store's own caps and discarded immediately.
