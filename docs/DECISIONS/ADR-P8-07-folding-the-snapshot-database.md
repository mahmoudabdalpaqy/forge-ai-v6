# ADR-P8-07: the snapshot database is folded in by its own slice, with dual-write at the cutover, a store-by-store mapping, and marks that mean what they say

Status: **ACCEPTED** as part of P8 slice 1 at commit 692c013, tag `p8-design-r3` (design acceptance, conditional on the user's engine answer in ADR-P8-01). Nothing is built.

> **Engine note (2026-12-02):** the engine is SQLite (ADR-P8-08 §5). The fold is one-way: the old IndexedDB is the source, the
> SQLite database is the target, there is no dual-write window, and what replaces conditions 3 and 5 is progress recorded in
> the target, resume by re-verification, a proof of completion before the delete, and the fold's own backup as the floor.

## Context
`forge-snapshots` is a live database with two live consumers: `core/forge-tools-ui.js:336-341` (ensureSnapshots opens it and
builds the page's store) and `packages/tool-runtime/browser-entry.js:18` (imports the adapter, the store and the limits). Two
databases would mean two recovery paths, two backup stories and two ways for the panel to be half-restored. But the fold
cannot be a line inside another slice, and it cannot be one transaction: an IndexedDB transaction cannot span two databases.

The second review found three holes in the previous version. Its "copy, verify, mark, delete" sequence lost writes: between
the copy and the delete, the panel's snapshot writes went to the old database while the mark claimed the fold was complete, so
a resume never picked them up. It had no record mapping, so "copy every record" hid the fact that `blobs` is keyed by content
hash and the new schema prefixes those keys, that `snapshots` rows reference those keys, that the old `journal` store holds
restore records rather than the event journal's hash chain, and that `meta` had no named destination.

## Decision
- The fold is **its own slice**, with its own gate, its own tests, and a named cutover that switches BOTH consumers in the same
  commit. A consumer left pointing at the old database is a review reject.
- **The fold's precondition is that the migration is complete (acceptance condition 5).** Without it a user who declined the
  migration at slice 4 has a store at the base schema with the backup record and no migrated data, and the fold would then
  copy, cut over, verify, mark and delete against that store: the pre-migration backup predates the fold and does not contain
  the snapshot data, so a rollback to it after the fold would restore a store without the folded snapshots while their only
  other copy is gone; the idea 3 snapshot panel would read a store holding fold data and no migrated user data, a state no
  document described; and a later "yes" would run the migration against a store that already holds fold records, with the
  preview's counts including them. So the fold refuses to start unless `meta.migration.state` is `complete` (its own dedicated
  precondition check, named `fold-precondition`, reported like any other refusal).
- **The fold takes its own backup before it deletes the old database.** It is destructive and it has its own rollback need, so
  it writes a `backups` entry (the same archive shape, `kind: 'pre-fold'`) covering the new store's snapshot and restore-log
  records with the old database still present, and records its id in `meta.lastBackup` like any other backup. A rollback whose
  chosen backup predates the fold then either **includes the fold** (when the archive was taken after it) or **refuses with a
  named reason** (`rollback-predates-fold`), because restoring a store from before the fold would silently drop the folded
  snapshots whose source is already deleted. The panel offers the fold's own backup as the one to use in that case.
- **The order, so no write can reach only the old database:**
  1. **Copy** every record into the new schema while the old database is still the live one. The copy is keyed and idempotent.
  2. **Cut over, with dual-write.** The same commit points both consumers at the fold-aware adapter: reads from the new
     schema, and **writes go to both stores** (deletes too). From this commit on, a record cannot exist only in the old
     database.
  3. **Verify again.** Re-read the old database, compare every record against the new one, copy and verify anything that
     differs, and repeat until a pass finds nothing. This pass is what closes the copy-to-cutover interval.
  4. **Mark `copy verified, delete pending`** in `meta.fold`, with counts, the verified set's checksum, the old database's
     version and the time, written in its own transaction after the verification pass.
  5. **Delete** the old database.
  6. **Mark `folded and cleaned`**, and remove the dual-write branch in the same slice so no dead path stays behind.
- **The mark means exactly what it says:** `delete-pending` is "the copy is verified and the source still has to go", never
  "the fold is complete". A resume that finds `delete-pending` re-verifies before deleting - it does not trust the mark alone,
  because the mark records a past verification and the source may have changed since. If the old database is already gone
  under `delete-pending` (a crash between delete and the cleaned mark), the resume records `folded and cleaned` with the note
  that the old database was absent, which is the only honest reading of that state.
- **The store-by-store mapping** (all four stores, since "copy every record" is not a mapping):

| old store | new destination | key change | what "verified" means |
|---|---|---|---|
| `blobs` (rows `{id, sha256, text, bytes}`, `packages/snapshots/store.js:181`) | the artifact store, under the artifact namespace prefix | key `sha` becomes `snapshot:<sha>`; the `sha256` field keeps the content hash | the bytes stored at the new key hash to the row's `sha256`, and the new key equals `snapshot:` + `sha256`. The checksum is verified **against the rewritten key**, not the old one |
| `snapshots` (id = step id, `:211`) | the `snapshots` store | each file entry gains `blobKey = 'snapshot:' + entry.sha256` (`:372,382` read blobs by that field); `sha256` is kept for verification | every entry's `blobKey` exists in the new blob store and its content hashes to the entry's `sha256`; a row naming a missing blob aborts the fold with `fold:missing-blob` rather than copying a dangling reference |
| `journal` (restore records `{id, stepId, at, scope, restored, removed, refused, dropped, returned, before}`, `:449-450`) | a new **`restoreLog`** store of its own | ids unchanged | each record copied and checksum-compared. This store holds restore records, not a hash chain, so it is **not** the event journal and is never merged into it; the event journal stays `packages/planning/journal.js` |
| `meta` (row `{id:'usage', bytes, order}`, `:52-53`) | the `meta` store under the `snapshot:` key prefix | `usage` becomes `snapshot:usage` | `bytes` and `order` equal the source; the fold's own records live under `fold:` and the backups under `backup:`, so no key collides |

- **Dual-write is not atomic, and the fold does not pretend it is (acceptance condition 3).** A write can succeed on the old
  side and fail on the new one, which would leave a record only in the database about to be deleted - the same loss the previous
  version had, moved later. So: the new side is authoritative and **a failed new-side write aborts the fold** (the record is
  reported, the mark is not advanced, and the delete does not happen); the delete is additionally gated on **no dual-write
  failure since the last verification pass**, and that pass is what clears the gate. The dual-write branch must also tolerate the
  old database being **absent**, because a crash after the delete and before the code change removes the branch would otherwise
  make every snapshot write throw until the next deploy: a missing old database is treated as "already folded", not an error.
  And the behaviour change is named for the panel: dual-write doubles quota pressure, so `not-captured: quota` can now fire
  because of the **old** database while the new one has room, and the panel must say which store refused rather than implying the
  new one is full.
- **Crash rules, stated rather than called impossible:** a crash before the cutover resumes by re-running the copy (idempotent,
  nothing that matters was written to the new schema); a crash after the cutover and before the mark resumes by re-running the
  verify, and loses nothing because dual-write was already in effect; a crash under `delete-pending` re-verifies, then
  deletes; a crash after the delete records `folded and cleaned` with the old database absent.
- The old database is deleted only after a verification pass reports every record present and equal.

## Consequences
- One database, one recovery path, and a fold that can be interrupted at any of its steps without corrupting either side.
- The write-loss window is closed by rule, not by assertion: after the cutover a write reaches both stores, a failed new-side
  write aborts the fold, and the delete waits for a verification pass with no dual-write failure behind it. The worst case for a
  crash is a duplicate record, which the keyed copy collapses.
- The cutover is a reviewable commit: two consumer files, one commit, both pointing at the fold-aware adapter.
- The cost is one extra verification pass, a pre-delete backup and a temporary dual-write branch, removed in the same slice. The
  gate names five tests: a write landing after the cutover reaches the new store; a kill between copy and delete re-verifies and
  finishes; a kill between delete and the cleaned mark records the honest state; the fold refuses to start on a declined
  migration (`fold-precondition`); and a rollback to a backup taken before the fold refuses with `rollback-predates-fold` and
  offers the fold's own backup.
- `restoreLog` is a new store name in the schema, so it lands at slice 2, not at slice 6.
- A declined migration and the fold cannot meet: the fold's precondition is `meta.migration.state === 'complete'`, so the
  "declined, base schema, no migrated data" state never receives fold records, and a user who declines keeps a store that no
  destructive step touches.
