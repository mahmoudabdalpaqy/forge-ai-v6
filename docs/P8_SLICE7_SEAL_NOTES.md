# P8 row 7, part 1: the seal in packages/snapshots/idb.js

What it is: one reserved record (`__fold_seal__`) in the old database's `meta` store. Every write or delete through `openSnapshotDb` first reads that record INSIDE its own transaction; if it is there the transaction is aborted (which discards the write) and the call rejects with `code: 'sealed'`. Reads are never refused. The adapter gained `sealed()`, `seal()`, `unseal()`; `all('meta')` and `get('meta', seal id)` hide the record; `put`/`del` of that id are refused (`reserved`).

Inert when unsealed: one extra read per write transaction, nothing else. Evidence: the 12 original adapter tests pass unchanged in meaning (the fake was extended to allow several stores and several requests per transaction, and an abort that rolls back); the seven existing browser probes that use the snapshot store pass on the rebuilt bundle with output identical to the pre-change run except clock text and timings.

Not done / limits, named:
- A tab running code that does not check the seal (an old tab, or anything using raw IndexedDB) can still write; the probe prints this as a LIMIT.
- While sealed, the store's capture and restore throw the typed `sealed` error (a restore writes its undo copy first). The page-level callers' handling of that throw was not probed in the app UI; nothing seals today.
- The fold's real IndexedDB source (readStore, exists, probe, deleteDatabase over the real database) is not built; the fold still runs on the model. Not wired, no cutover.
- Not run: Windows (deferred), the other browser probes.
