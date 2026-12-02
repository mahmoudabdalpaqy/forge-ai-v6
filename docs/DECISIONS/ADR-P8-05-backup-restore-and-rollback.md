# ADR-P8-05: a backup is one verified archive; restore verifies before it writes; rollback is a restore

Status: PROPOSED (design draft, nothing built).

## Context
The phase's exit is "reliable recovery with V5 data intact". IndexedDB can be evicted by the browser under storage pressure,
a migration can fail halfway, and a user can restore an old backup over new data. Each of those needs one operation that is
safe to run and that says what it did.

## Decision
- A backup is one archive: a JSON manifest (schema version, store versions, record counts, a checksum per record, the journal
  head) plus the artifact bytes.
- Restore verifies every checksum and the journal head BEFORE it writes anything, then restores into a store at the
  manifest's version, runs migrations forward to the current version, and reports counts: restored, migrated, skipped,
  refused.
- The migration runner refuses to start without a backup it wrote itself in the same session (ADR-P8-02). Rollback is
  therefore "restore that backup", and it is the same code path as any other restore, so it is tested every time a restore is
  tested.
- A restore is refused, with a named reason, when: a checksum does not match, the manifest's schema version is newer than this
  build knows, the journal head does not match the manifest, or the target store holds data the user touched after the
  backup and has not acknowledged replacing.
- No backup leaves the device. There is no upload, no cloud copy and no network call in this path; the user's spec excludes it
  and the phase report states it.

## Consequences
- "Rollback" is a tested operation rather than a documented intention.
- A restore that would overwrite newer data stops and asks, which means an unattended restore is impossible by design.
- The archive is a file the user can keep; its size is bounded by the artifact cap, and the cap is reported with it.
