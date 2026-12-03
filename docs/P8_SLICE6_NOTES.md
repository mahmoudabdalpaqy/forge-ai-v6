# P8 slice 6: the snapshot fold (what is built, what is not)

**What this slice is for, in one sentence:** it is a careful mover that can copy the old snapshot database into the new one and prove the copy, but nothing in the app calls it and the old database is still the one the app uses, so it changes nothing a user can touch.

Built: `packages/persistence/snapshot-fold.js` (the fold, the mapping, the checksum, the rollback check), `packages/persistence/snapshot-fold-targets.js` (a memory target, a SQL target over any driver, and a model of the old database), `tests/persistence/snapshot-fold.test.js` (82 tests, every behaviour run on the memory target and on node:sqlite with the real schema).

## What it does, in order
Precondition (migration complete, same instance lock, no open connection to the old database) -> copy the four stores, `blobs` first -> cut over (a callback the caller supplies) and write the seal -> verify with fresh passes until one finds nothing to redo -> the fold's own backup -> `fold:complete` -> delete the old database -> `fold:cleaned`.
- Each store is copied together with its own progress record in ONE transaction, and flushed.
- A restart trusts no record: every store is re-read from the source and compared with the destination by checksum, including after `fold:complete` and before the delete. A changed store is redone, a record the source no longer has is removed from the destination.
- The checksum is defined in code and pinned by a test that recomputes it independently: per record the key, the canonical JSON (keys sorted) and the blob bytes, each length-prefixed; per store the sorted record checksums.
- The mapping follows ADR-P8-07: blobs to `artifacts` under `snapshot:`, snapshots to `snapshots` with `blobKey` on captured entries, the restore records to `restoreLog` (never the event journal), meta under `snapshot:`. A blob whose id, hash and bytes disagree, or a snapshot naming a blob the destination does not hold, stops the fold before that store is written.
- The backup is write-once (an existing id with different content stops the fold), is read back, and is stored in `meta` under `backup:`. `checkRollback` refuses a backup taken at or before the fold's start with `rollback-predates-fold` and offers the fold's own backup.

## What this costs, in plain terms (option A, ruled by main)
The design says the snapshot database moves into the single SQL database. This slice builds and tests the mover, but the app does not use it. The two files that open the old database (`core/forge-tools-ui.js` lines 336-341 and `packages/tool-runtime/browser-entry.js` line 18) are untouched, so no snapshot has moved, no consumer reads the new database, and the old database is never sealed or deleted by anything the user runs. The SQL engine decision (ADR-P8-08) was made inside the build, not by the user, and is his to overturn; the fold is written so that it does not depend on the engine (it needs a target with the small interface at the top of the file).

## Not claimed
- Not wired. No cutover of the two consumers, so the "both consumers in one commit" part of ADR-P8-07 is NOT done and the seal is not enforced by any code the app runs.
- The seal refusing a write is proven on a MODEL of the old database in the tests, not on `packages/snapshots/idb.js`, which does not check a seal. The real adapter has to be changed in the cutover commit.
- No real IndexedDB, no browser, no wasm engine: the source is a model, the targets are memory and node:sqlite. No real kill: a "crash" is an exception thrown at a named point, and "kill" on the memory target means dropping what was not flushed. `flush` on the SQL target is whatever the caller passes in.
- Two tabs: the lock is an input (`lock.mode`); this slice does not take it. The open-connection refusal is checked through the source's `probe()`, which the real IndexedDB source has to implement by attempting an upgrade or delete.
- The key `migration` in `meta` (`{"state":"complete"}`) is this slice's reading of "`meta.migration.state`"; slice 4 has not defined it, so it must match when slice 4 lands.
- The whole of one store is read and written in one pass and one transaction. There is no paging, so a very large old database is not covered.
- `cutover` must be safe to run twice: a crash between the cutover and the seal runs it again.
- `fold:unstable` after five verification passes leaves everything as it is: nothing completed, nothing deleted, no backup.
- Backup retention (slice 7) is not built; the fold only adds its backup and sets `lastBackup`. The per-key ownership table is not extended to the fold's keys.
- A clock that goes backwards could make a rollback check read a user backup as later than the fold; the tie case reads the safe way.
- The "ACCEPTED" status lines in the ADR files are text in this repository. They are not evidence that the user approved anything.
