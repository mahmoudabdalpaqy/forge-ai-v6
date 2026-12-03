# P8 row 7, part 1: the seal in packages/snapshots/idb.js

What it is: one reserved record (`__fold_seal__`) in the old database's `meta` store. Every write or delete through `openSnapshotDb` first reads that record INSIDE its own transaction; if it is there the transaction is aborted (which discards the write) and the call rejects with `code: 'sealed'`. Reads are never refused. The adapter gained `sealed()`, `seal()`, `unseal()`; `all('meta')` and `get('meta', seal id)` hide the record; `put`/`del` of that id are refused (`reserved`).

Inert when unsealed: one extra read per write transaction, nothing else. Evidence: the 12 original adapter tests pass unchanged in meaning (the fake was extended to allow several stores and several requests per transaction, and an abort that rolls back); the seven existing browser probes that use the snapshot store pass on the rebuilt bundle with output identical to the pre-change run except clock text and timings.

Not done / limits, named:
- A tab running code that does not check the seal (an old tab, or anything using raw IndexedDB) can still write; the probe prints this as a LIMIT.
- While sealed, the store's capture and restore throw the typed `sealed` error (a restore writes its undo copy first). The page-level callers' handling of that throw was not probed in the app UI; nothing seals today.
- The fold's real IndexedDB source (readStore, exists, probe, deleteDatabase over the real database) is not built; the fold still runs on the model. Not wired, no cutover.
- Not run: Windows (deferred), the other browser probes.

## Part 2: the fold's source over the real IndexedDB, and the delete's own check

Built: `packages/snapshots/idb-fold-source.js` (readStore, exists, probe, isSealed, writeSeal, clearSeal, isEmptied, deleteDatabase over a real IndexedDB). `deleteDatabase({verify})` opens the database one version higher; inside that EXCLUSIVE version-change step it reads every store, runs the fold's own synchronous check (`changedFromRecords`) and only if nothing changed deletes the object stores, then deletes the database. A write from any tab, even one that never looks at the seal, either committed before that step (and is refused by `verify`) or is queued behind it and finds no store. The fold passes `verify` and, for a source that returns `{changed}`, refuses with `old-database-changed-after-manifest` and keeps the old database. A crash between emptying and deleting leaves an emptied database; after `fold:complete` the fold treats that as a finished copy and finishes the delete; before `fold:complete` an emptied source is refused. New fold hook `before-delete`.

Probe: `tests/browser/fold-real.playwright.mjs` (real Chrome, real IndexedDB, several tabs), 17 checks. Run 5 writes raw into the old database after the fold's last look and before the delete: refused inside the delete, old database kept. With `verify` ignored in the source, run 5 fails (the late write would have been deleted silently).

What this does NOT show, plainly:
- The "kill" is a closed tab (`page.close()`, no unload handler) while the fold is parked at a named hook or between empty and delete. It is not a killed browser process at an arbitrary instruction.
- The new database in the probe is the memory target with its flushed image in localStorage, not the SQL database. The fold has not run against the real SQL engine in a browser.
- `probe()` cannot count open connections (IndexedDB gives no way); it answers 'ok'. An open connection elsewhere shows up as a blocked version change, reported as `blocked`; the blocked request cannot be withdrawn, so it aborts itself if it ever runs. A blocked `deleteDatabase` request stays queued in the browser and runs when the other tab closes; it is only issued after the verified, emptied state.
- The seal still cannot stop code that does not look; only the in-delete check protects the last step.
- The source needs `indexedDB.databases()`; a browser without it gets a typed `fold:source-unsupported`.
- Still not wired, no cutover, Windows deferred.

## Next thing after the panel (not done here)
Something will show the typed `sealed` error to a person: the store's capture and restore throw it while the old database is sealed. The page layer (`packages/snapshots/page.js`, `core/forge-tools-ui.js`) was not probed for what a person sees, and an unhandled rejection is not a message. It needs a plain Fusha line and a probe before any cutover.

## Part 3: the browser target is the key store (3 Dec)

**In the browser the fold moves into the new local store (IndexedDB, the key store). The SQL database is for the desktop build (node:sqlite). The page has no SQL database, and nothing in these notes says it does.** Embedding the SQLite loader is forbidden, so a real SQL target in a browser is not built and not planned.

- `key-store.js` gained one call, `apply({set, remove})`: one IndexedDB transaction, all or nothing. The memory store models a failed apply (`failApply(n)`: nothing written). The unavailable store refuses it.
- `keyStoreTarget(kv)` (snapshot-fold-targets.js) keeps rows as JSON under `fold:t:<table>:<pk>`. A transaction buffers, reads its own writes, lands with one `apply` only if the callback returns.
- Cost: one JSON string per row in one object store, no paging, one get per row when a table is read. Not measured on a large snapshot yet; no number claimed.
- Evidence: fold tests run on memory, sqlite and keystore targets; real Chrome `tests/browser/fold-kv.playwright.mjs` runs the whole fold from the old snapshot database into a real IndexedDB key store.
- Not done: the browser cannot kill the process at an arbitrary instruction (a closed tab is the kill); a partial apply is not caught by the fold's own sweep (the key-store unit test catches it); Windows is deferred.

## Part 4: gate fixes on 4f2854d (3 Dec)

1. **Unknown stores.** The delete's own check now refuses when any object store outside the fold's four holds a record (it names the store). An unknown store that is empty is deleted with the rest. Browser run8 and the reviewer's two probes (store with a record; store added and filled at `before-delete`).
2. **A failed listing is an error.** `keys()` on the real key store threw nothing before: a transaction that could not start or a request that errored answered `[]`, and the key-store target's `all()` is built on it, so a backup could be taken with zero rows and still pass every checksum. `keys()` now throws `KeyStoreError('read-failed')`. Other callers: `import-run` already catches it, `run-record` reconcile now fails instead of treating a failed listing as "no artifacts" (a behaviour change, intended).
3. **The product path must not block the fold.** Wiring rule, written now: **the cutover closes the app's snapshot adapter before the fold runs, and the fold is not started while the app's own connection is open.** The fold source takes `appConnectionOpen()`; while it is true `probe()` says blocked and the fold refuses with `open-connection` before anything is written (browser run7). Added in `idb.js`: the adapter closes its connection on `versionchange`, so an adapter in another tab lets go instead of blocking (run6); its calls then reject, they do not hang. If the panel starts a fold, the panel closes the adapter first. **Residual:** a connection that does not listen for a version change (an old cached bundle) still blocks; a blocked version change stays queued in the browser, and a third tab opening the database waits behind it until the holder closes. Nothing in the page can withdraw it (run4 shows the blocked answer and the clean resume).
4. **True costs and a leaking test hook.** The seal comment said "one extra read". It is: every write transaction also spans `meta`, so writes to different stores no longer overlap; measured by the reviewer at about +0.06 ms per write (1500 sequential puts: 286 ms vs 192 ms raw single-store transactions; 600 overlapping: 90 ms vs 70 ms). `failApply(n)` stayed armed if never consumed; `disarm()` and `armed()` added.

**Named residual, not fixed.** After the delete, an old cached bundle in a tab can open `forge-snapshots` at version 1, which creates an empty database, and write into it. The seal cannot help: the seal record went with the database. It is data the new database never sees. Nothing here prevents it; the fix belongs to the release (the old bundle must not be served), not to this layer.

## Part 5: gate 2 (after 823dcf4)

- **Adapter reopen.** After another tab's version change the adapter reopens through `ready()` only if `databases()` still lists the database at the same version with the four stores. Otherwise every call rejects with `code: 'moved'`, and the page says so in words (`snap.moved`). A caller's own `close()` gives `'closed'`. Browser runs 6 and 9 in fold-kv. Written before its tests.
- **keepUnknown is opt-in.** The engine never sets `keepUnknown` itself; only the person's answer to the unknown-store sentence does.
- **Unknown store.** A store with records that the fold does not know refuses with `{reason: 'unknown-store', stores}` and deletes nothing. With `keepUnknown` only the four fold stores are deleted, and the note `kept-unknown-stores` is recorded. The panel draws the refusal in Arabic and English with the store names isolated and one button; the app has no fold launcher yet, so the button's callback is not wired to a fold run. That wiring is not done.
- **sweepStage** returns `{swept, reason}`; a failed listing is a reason, not `0`. Written before its tests.
- **Reconcile.** `run-record.js` is byte-identical to 4f2854d. "reconcile now fails" is a consequence of `keys()` throwing on a failed read, not a file change.
- **Sealed sentences.** A sealed store rethrows at capture; the page layer says `snap.refused.sealed` (restore, undo) or `snap.refused.sealedBegin` (begin). The earlier "sealed mislabelled as quota" was only reachable through a race between the blob put and the snapshot put. `tellFailure` in core/forge-tools-ui.js got its test after its code and passed on first run; mutants on it are killed.
- **Panel.** Settings block `step-backups`: a damaged backup has no button and shows its reason; rollback shows only after a finished fold.
- **Cost of JSON rows.** The key-store target keeps rows as JSON strings, so each row is parsed and serialised on every read and write; no measurement of the added time is recorded here.
- **Browser vs desktop.** No SQL database in the browser and the SQLite loader is not bundled; the SQL target belongs to the desktop layer (node:sqlite).
- **Residual.** An old cached bundle can recreate an empty `forge-snapshots` at version 1 after the delete and write into it. Not fixed.
