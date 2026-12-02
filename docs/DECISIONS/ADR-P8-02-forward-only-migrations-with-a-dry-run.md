# ADR-P8-02: migrations are forward-only steps with a dry run, and rollback is the pre-migration backup

Status: PROPOSED (design draft, nothing built).

## Context
A store that gains a schema gains the problem of changing it. The usual answers are up/down pairs, or up-only with a backup.
A `down()` is a second program that only runs when something has already gone wrong, so it is the least tested code in the
product at the moment it matters most. And a migration that runs automatically on load is the fastest way to destroy a
user's data before he has seen a preview.

## Decision
- A migration is a named step: a version, a precondition, an `up(store)` that is safe to run twice, and a checksum of what it
  wrote. The runner reads the stored schema version, runs every step above it in order inside one transaction, and records the
  new version last. A step whose precondition fails stops the run with a named reason and leaves the version untouched.
- There is no `down()`. Rollback is "restore the backup the migration took" (ADR-P8-05), and the runner refuses to start
  without a backup it wrote in the same session.
- The migration preview is the same runner with writes suppressed: it lists every step, every key it would read, every record
  it would write and every conflict, and it writes nothing. A conflict - a record with a different shape, a V5 key that fails
  validation, an unknown store version - stops the preview with its reason.
- The migration is behind `forge.persistence.migrate`, off by default. The shipped app behaves exactly as it does today until
  a person turns it on and has read the preview.

## Consequences
- Two code paths (preview and run) share one implementation, so the preview cannot describe something the run does not do.
- A failed migration leaves the store at its old version with the old data, and the rollback is a restore, which is exercised
  in the same test suite as any other restore.
- The cost is that a schema change can never be undone in place; the backup is the only route back, and that is deliberate.
