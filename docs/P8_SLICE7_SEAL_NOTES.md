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
