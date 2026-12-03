# P8 slice 5: journal, artifacts, manifests (what is built, what is not)

Built: `packages/persistence/run-record.js`, tested by `tests/persistence/run-record.test.js` (21 tests; memory key store, real sha256, real hash chain).

- Journal: `packages/planning/journal.js` over the key store. Appends are visible at once and written through in order; one failed write is a named state that refuses further appends. A second journal on the same store object and key is refused until the first is closed.
- Artifacts: text, named by sha256, one copy per content, read back after the write, verified on read, capped by bytes. `put` is serialised on one queue per store object. A put that cannot keep its pinned artifacts under the cap is refused before anything is written or removed. Eviction takes the oldest unpinned; each eviction is journalled and flushed to the store BEFORE the bytes are removed; a removal that fails afterwards is journalled as `artifact-evict-failed` and the eviction is treated as retracted; a failed put removes its own new bytes.
- Manifests: journal sequence AND head hash, artifact hashes, schema version, own hash, number taken from a stored counter inside the same queue. `check` names a cut-back journal, a different chain of the same length, an altered manifest, and altered, missing or evicted artifacts. An evicted artifact makes the check NOT ok, because a run missing an artifact must not be restored from.

## What the reviewer found in e7f5d95, and what changed
Seven breaks, each reproduced as a failing test before the fix (stale index read evicting a pinned artifact; a refused put that had already removed artifacts; eviction not durable before removal; removal failing after the journal said removed; concurrent puts losing index entries; evicted reported as ok; two writers on one key). All seven tests were red on e7f5d95 and are green now. Three mutants then survived the first fix (the retraction record, the rollback of a failed put's new bytes, the manifest write's queue) and each has its own test now.

## Where this departs from the accepted design, in plain terms
ADR-P8-08 (accepted) says the product's store is a SQLite database inside the page. This tree does not have one: no SQL engine runs in the page, and the spec forbids bundling the SQLite loader, so none can be added without the user's say. Slice 5 was therefore built on the browser's simpler key store, which is NOT what the accepted decision says. An earlier version of this note cited ADR-P8-01, which was superseded; that citation was wrong.
What the product cannot do yet because of it: its journal, saved files and checkpoints are not in the single database the design describes, they are not wired into any run, and nothing the user sees uses them. The design's snapshot move into one database cannot be done in the page either.
What would have to change: the user decides whether the SQLite loader may be embedded (it is a multi-megabyte file the spec currently rules out), or the design is changed to keep the key store. Until then this slice is tested code that the product does not call.

## Not claimed
- Not wired into the app: no run writes a journal, no screen shows it.
- Not tested in a browser or on real IndexedDB, only on the memory key store; no real kill mid-write.
- The queue and the journal's second-instance refusal cover writers that share one store object in one page. Two tabs hold separate connections and can still overwrite each other; the instance lock the design asks for is not built.
- A flush that fails after the bytes were already removed by something else is not recovered by this code.
- A fully re-hashed forged chain with a forged manifest is not detected.
- Artifacts are text only. Rows 6 to 8 are unbuilt.
