# ADR-P8-07: the snapshot database is folded in one way, by its own slice, behind a seal, with a store-by-store mapping and progress recorded in the target

Status: **ACCEPTED** as part of P8 slice 1 at commit 692c013, tag `p8-design-r3`, and **rewritten 2026-12-02 (r7)** when the
engine decision landed (ADR-P8-08). Nothing is built.

This file is a rewrite, not an annotation. The version accepted at r3 described a **two-IndexedDB cutover with a dual-write
window**, and that window no longer exists: the target is SQLite (ADR-P8-08 §1), so the fold reads one IndexedDB and writes SQL.
Every paragraph below is the one-way fold. The dual-write text is gone from this file on purpose; leaving it as a note under a
superseded heading is how a reader ends up implementing a window that was retired.

## Context

`forge-snapshots` is a live database with two live consumers: `core/forge-tools-ui.js:336-341` (ensureSnapshots opens it and
builds the page's store) and `packages/tool-runtime/browser-entry.js:18` (imports the adapter, the store and the limits). After
the fold there is one database and one recovery path; before it, two, which is why the fold is a slice and not a line inside
another one.

It cannot be one transaction. The source is an IndexedDB database and the target is a SQLite image: no transaction spans them,
so the fold is a **sequence** with a record after each step and a resume that re-derives what is true instead of trusting what it
wrote last time.

The r3 version's "copy, verify, mark, delete" lost writes in a dual-write window: between the copy and the delete the panel's
writes went to the old database while the mark claimed the fold was complete, so a resume never picked them up. The one-way fold
removes that window rather than policing it: after the cutover the old store is **sealed** and nothing writes to it, so there is
no interval in which a write can reach only the side about to be deleted.

## Decision

- **The fold is its own slice**, with its own gate, its own tests, and a named cutover that switches BOTH consumers in the same
  commit. A consumer left pointing at the old database is a review reject.
- **The fold's precondition is that the migration is complete** (slice-1 acceptance condition 5, check named
  `fold-precondition`). Without it, a user who declined the migration at slice 4 has a store at the base schema with the backup
  record and no migrated data, and the fold would then copy, cut over, verify and delete against that store: the pre-migration
  backup predates the fold and does not contain the snapshot data, so a rollback after the fold would restore a store without the
  folded snapshots while their only other copy is gone; the snapshot panel would read a store holding fold data and no migrated
  user data, a state no document describes; and a later "yes" would run the migration against a store that already holds fold
  records, with the preview's counts including them. So the fold refuses to start unless `meta.migration.state` is `complete`,
  and refuses on a declined migration.
- **The fold is one-way:** read the old IndexedDB, write SQL, verify, seal-check, delete the old database. There is no dual-write
  branch, no "failed new-side write aborts the fold" rule, and no delete gated on a clean dual-write pass, because there is no
  second write path to fail.
- **The seal makes "one-way" enforceable.** A one-way fold is only one-way if nothing writes to the old store after the cutover.
  The cutover version writes a **seal** record into `forge-snapshots` at its first SQL write: the version that no longer reads
  the old store marks the old store read-only from that moment. Two tests pin the property:
  1. **a write to the old store after the seal is refused** with a named error, so a stray old code path cannot resurrect
     dual-write by accident, and
  2. **a fold that finds any open connection to the old database refuses to start.** IndexedDB cannot tell a reader from a
     writer, so "an open writer" is not an observable state; what is observable is that `versionchange` and `deleteDatabase`
     block while ANY connection is open. The probe therefore holds a plain connection open and asserts the fold refuses with its
     named state. This is also what protects against a second tab still running the pre-cutover version, which the seal cannot
     cover because that tab never reads the seal.

  This is also what satisfies the slice-1 acceptance condition 3, renamed: "nothing writes the old store after the cutover" is a
  different claim from "the dual-write window was clean", and unlike the old one it is testable.
- **Progress is recorded in the store it is copying into.** Each store's step writes its rows and its own progress record
  (`meta.fold.<store> = {copied, verified, checksum, at}`) in the same transaction, so a store is either copied with its record
  or neither. There is no separate progress file and no progress state that can outrun the data.
- **The checksum is defined, not gestured at.** Two canonicalisations of the same data give different hashes, and a verification
  that cannot be reproduced is not a verification:
  - **per record:** sha256 over the record key, then the canonical JSON of the record with keys sorted, then the blob bytes in
    their stored order;
  - **per store:** sha256 over the sorted list of that store's record checksums.

  Both sides call the same function (it lives next to the fold code and in `tests/snapshots/`), so a disagreement is a data
  difference and not a formatting one.
- **The order, and what each step's record means:**
  1. **Copy** every record into the new schema, keyed and idempotent, one read-only source transaction per store.
  2. **Cut over** in one commit: both consumers point at the SQL-backed store, and the seal is written.
  3. **Verify**: a fresh pass over every store, source count and checksum against destination count and checksum. Anything that
     differs is copied and verified again, and the pass repeats until a pass finds nothing.
  4. **Write `fold.complete`**, only after that fresh pass, in its own transaction.
  5. **Delete** the old database. Idempotent: an absent old database is a success, not an error.
  6. **Write `fold.cleaned`**, and remove the seal check's permissive path if there is one.
- **Resume re-verifies instead of trusting.** On start the fold reads the progress records, re-reads each completed store from the
  source, and compares count and checksum before skipping it. A store whose source changed since it was copied is redone, not
  skipped. A record is a memory of a past verification, never a licence to skip one.
- **Every crash window has a defined next step.** Before a store's record: that store is redone (idempotent by checksum). After
  the record, before the next store: resume skips it after re-verification. Between verification and `fold.complete`: the
  verification is re-run. Between `fold.complete` and the delete: resume sees `fold.complete` and deletes. After the delete,
  before `fold.cleaned`: resume finds the old database absent and writes `fold.cleaned` with the note that it was absent.
- **A blocked open is handled, not ignored.** `onblocked` fires when another connection holds the old database open at an older
  version, and then the delete or upgrade cannot proceed. The fold stops with a named state ("close the other window") instead of
  hanging or reporting success. `tests/snapshots/idb.test.js` carries a fake that models the block, so the handling is tested
  without a second browser.
- **The fold takes the same exclusive instance lock as migration** (ADR-P8-08 §3), so a fold and a second tab cannot interleave,
  and it forces a flush before it starts and after each step's commit.
- **The fold takes its own backup before it deletes the old database.** It is destructive and has its own rollback need, so it
  writes a `backups` entry (`kind: 'pre-fold'`) covering the new database's snapshot and restore-log rows while the old database is
  still present, and records its id in `meta.lastBackup` like any other backup. A rollback whose chosen backup predates the fold
  then either includes the fold (archive taken after it) or **refuses with `rollback-predates-fold`**, because restoring a
  database from before the fold would silently drop the folded snapshots whose source is already deleted. The panel offers the
  fold's own backup in that case.

**The store-by-store mapping** (all four stores, since "copy every record" is not a mapping):

| old store | new destination | key change | what "verified" means |
|---|---|---|---|
| `blobs` (rows `{id, sha256, text, bytes}`, `packages/snapshots/store.js:181`) | the artifact table, under the artifact namespace prefix | key `sha` becomes `snapshot:<sha>`; the `sha256` column keeps the content hash | the bytes stored at the new key hash to the row's `sha256`, and the new key equals `snapshot:` + `sha256`. The checksum is verified **against the rewritten key**, not the old one |
| `snapshots` (id = step id, `:211`) | the `snapshots` table | each file entry gains `blobKey = 'snapshot:' + entry.sha256` (`:372,382` read blobs by that field); `sha256` is kept for verification | every entry's `blobKey` exists in the artifact table and its content hashes to the entry's `sha256`; a row naming a missing blob aborts the fold with `fold:missing-blob` rather than copying a dangling reference |
| `journal` (restore records `{id, stepId, at, scope, restored, removed, refused, dropped, returned, before}`, `:449-450`) | a **`restoreLog`** table of its own | ids unchanged | each record copied and checksum-compared. This store holds restore records, not a hash chain, so it is **not** the event journal and is never merged into it; the event journal stays `packages/planning/journal.js` |
| `meta` (row `{id:'usage', bytes, order}`, `:52-53`) | the `meta` table under the `snapshot:` key prefix | `usage` becomes `snapshot:usage` | `bytes` and `order` equal the source; the fold's own records live under `fold:` and the backups under `backup:`, so no key collides |

## Consequences

- One database, one recovery path, and a fold that can be interrupted at any of its steps without corrupting either side.
- The write-loss window is closed by construction rather than by assertion: after the cutover the old store is sealed, so there
  is no interval in which a write reaches only the side about to be deleted. The worst case for a crash is a duplicate record,
  which the keyed copy collapses.
- The cutover is a reviewable commit: two consumer files, one commit, both pointing at the SQL-backed store, plus the seal write.
- The cost is a re-verification on resume, a pre-delete backup, and a seal that has to be tested in both directions.
- **The gate names seven tests**: a write after the seal is refused; a fold with any open connection to the old database
  refuses; a kill
  between copy and delete re-verifies and finishes; a kill between delete and `fold.cleaned` records the honest state; a store
  whose source changed after it was copied is redone; the fold refuses to start on a declined migration (`fold-precondition`);
  and a rollback to a backup taken before the fold refuses with `rollback-predates-fold` and offers the fold's own backup.
- `restoreLog` is a table in the new schema, so it lands at slice 2 with the rest of the DDL, not at slice 6.
- A declined migration and the fold cannot meet: the precondition is `meta.migration.state === 'complete'`, so the "declined,
  base schema, no migrated data" state never receives fold records, and a user who declines keeps a store that no destructive
  step touches.
