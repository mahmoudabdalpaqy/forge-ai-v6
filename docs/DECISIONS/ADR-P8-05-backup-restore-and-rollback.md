# ADR-P8-05: the pre-migration backup lives in the store and as a file the user keeps; it is write-once, retained by rule, and its failure stops the migration

Status: **ACCEPTED** as part of P8 slice 1 at commit 692c013, tag `p8-design-r3` (design acceptance, conditional on the user's engine answer in ADR-P8-01). Nothing is built.

> **Engine note (2026-12-02):** the engine is SQLite (ADR-P8-08). The backup artefact is now one database image plus a
> manifest row, and "the store" below means the SQLite database persisted to OPFS or IndexedDB. The behaviour in this ADR
> (write-once, retention, verified before the question, failure stops the migration) is unchanged.

## Context
The phase exit is "reliable recovery with V5 data intact". The first draft gated the migration on "a backup it wrote in the
same session" and described a backup that read like a user download - which leaves rollback unreachable after a crash or a
reload, and blocks the migration the moment the page reloads. A second pass found three holes the first two drafts left: a
migration or a fold could rewrite the very store rollback depends on; `meta.lastBackup` is a single pointer with no stated
retention, so "the backup is there" had no rule behind it; and a user who declines the download was never told what that
costs, nor what they see when the backup write itself fails.

## Decision
- A backup is one archive: a JSON manifest (schema version, store versions, counts, a checksum per record, the journal head
  hash) plus the artifact bytes.
- **Two copies, two jobs.** (1) In the store, under a `backups` store, written and verified before a migration starts and
  before the first-open question is asked, with its id, time, schema version and checksum recorded in `meta.lastBackup` and in
  the migration's own record. The image on the device survives a reload and a crash, so this is what makes rollback reachable
  after either; the backup is one database file plus a checksum (ADR-P8-08 §4.6), not a manifest with loose blobs.
  (2) As a file offered for download on the confirmation screen, because an origin's data can be evicted and an in-store
  backup dies with it. No upload, no cloud copy, no network call in this path.
- **Invariant 1 - the `backups` store is write-once and out of reach.** No migration step and not the fold may write, rewrite
  or delete in it. The runner refuses a step whose declared write set names `backups`, and the fold's copy set excludes it by
  name. Without this rule a migration that rewrites every store rewrites the thing rollback depends on.
- **Invariant 2 - retention is a rule, not a hope.** The store keeps the **three most recent pre-migration backups**, plus
  **one per schema version the store has ever been at**, so a rollback two versions back still has a backup taken at that
  version. A backup taken outside a migration counts as the newest and does not evict the migration ones. `meta.lastBackup`
  points at the newest; `meta.backups` lists all of them with ids, dates, versions and checksums. Eviction removes the oldest
  entry that is neither the newest nor a version's only backup, and every eviction is journalled, so a rollback that finds its
  backup gone can name the eviction that took it.
- **Invariant 3 - the in-store copy is the only copy when the download is declined, and that is said on the screen.** The
  confirmation screen states it: the backup is on this device, and if the browser evicts this origin's data under storage
  pressure the backup goes with it, and **rollback after eviction is impossible**. Nothing is hidden behind a checkbox. When
  the in-store backup write itself fails (quota), the migration does not start: the screen shows a named reason
  (`backup-quota` - there is not enough space on this device to save a backup, so the upgrade did not start), offers the
  download as the alternative, and leaves the app on its pre-migration path. A failed backup is never a warning followed by a
  migration anyway.
- Restore verifies every checksum and the journal head BEFORE writing anything, restores at the manifest's version, migrates
  forward, and reports counts: restored, migrated, skipped, refused.
- **A restore does not cover the keys the import left in `localStorage`, and it says so.** The ten single keys the key page
  leaves in place (the flags, the settings whose readers still read raw, and `forge.helper.estop`) are not in the backup, so
  after an origin eviction and a restore they hold whatever the device has - a fresh profile's defaults if the eviction took
  everything. Two places state it: the **restore's own report names the keys the backup does not contain**, using the key page's
  `stays put` and `not migrated` rows as its list, and the **panel says settings left in `localStorage` are not covered by a
  restore**. The one that matters is `forge.approval.preset`: a user on `safe-auto` or `full-auto` comes back on `ask-all`,
  because `packages/approvals/preset.js:14` defaults to `ask-all` and `:121` treats anything unrecognised, missing or unreadable
  as `ask-all`. That is the safe direction, so it is not a hazard, but it is a silent reset of a security-relevant setting and
  the design says it happens rather than leaving the user to discover it.
- A restore is refused with a named reason when a checksum fails, when the manifest's schema version is newer than this build
  knows, when the journal head does not match, or when the target holds data the user touched after the backup and has not
  acknowledged replacing it.

## Consequences
- Rollback is a tested operation that works after a crash and after a reload, not a same-session promise, and it cannot be
  invalidated by the migration it protects.
- Eviction is answered by a file the user holds; nothing is uploaded and nothing leaves the device.
- A user who declines the download has one copy, is told so in the same sentence that offers the file, and cannot roll back
  after an eviction - a named limit rather than an implied safety.
- A store with a full quota gets a stopped migration and a download offer, not a silent downgrade of the guarantee.
- A restore that would overwrite newer data stops and asks, so an unattended restore is impossible by design.
