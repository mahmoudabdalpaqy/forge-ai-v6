# ADR-P8-05: the pre-migration backup lives in the store and as a file the user keeps; restore verifies before it writes

Status: PROPOSED (design draft, nothing built).

## Context
The phase exit is "reliable recovery with V5 data intact". The first draft gated the migration on "a backup it wrote in the
same session" and described a backup that read like a user download - which leaves rollback unreachable after a crash or a
reload, and blocks the migration the moment the page reloads.

## Decision
- A backup is one archive: a JSON manifest (schema version, store versions, counts, a checksum per record, the journal head
  hash) plus the artifact bytes.
- **Two copies, two jobs.** (1) In the store, under a `backups` store, written and verified before a migration starts, with its
  id, time, schema version and checksum recorded in `meta.lastBackup` and in the migration's own record. IndexedDB survives a
  reload and a crash, so this is what makes rollback reachable after either. (2) As a file offered for download after the
  automatic backup, because an origin's data can be evicted and an in-store backup dies with it. No upload, no cloud copy, no
  network call in this path.
- Restore verifies every checksum and the journal head BEFORE writing anything, restores at the manifest's version, migrates
  forward, and reports counts: restored, migrated, skipped, refused.
- A restore is refused with a named reason when a checksum fails, when the manifest's schema version is newer than this build
  knows, when the journal head does not match, or when the target holds data the user touched after the backup and has not
  acknowledged replacing it.

## Consequences
- Rollback is a tested operation that works after a crash and after a reload, not a same-session promise.
- Eviction is answered by a file the user holds; nothing is uploaded and nothing leaves the device.
- A restore that would overwrite newer data stops and asks, so an unattended restore is impossible by design.
