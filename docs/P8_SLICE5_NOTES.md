# P8 slice 5: journal, artifacts, manifests (what is built, what is not)

Built: `packages/persistence/run-record.js`, tested by `tests/persistence/run-record.test.js` (37 tests; memory key store, real sha256, real hash chain).

- Journal: `packages/planning/journal.js` over the key store. Appends are visible at once and written through in order; one failed write is a named state that refuses further appends. A second journal on the same store object and key is refused until the first is closed.
- Artifacts: text, named by sha256, one copy per content, read back after the write, verified on read, capped by bytes. `put` is serialised on one queue per store object. A put that cannot keep its pinned artifacts under the cap is refused before anything is written or removed. Eviction takes the oldest unpinned; each eviction is journalled and flushed to the store BEFORE the bytes are removed; a removal that fails afterwards is journalled as `artifact-evict-failed` and the eviction is treated as retracted; a failed put removes its own new bytes.
- Manifests: journal sequence AND head hash, artifact hashes, schema version, own hash, number taken from a stored counter inside the same queue. `check` names a cut-back journal, a different chain of the same length, an altered manifest, and altered, missing or evicted artifacts. An evicted artifact makes the check NOT ok, because a run missing an artifact must not be restored from.

## What the reviewer found in e7f5d95, and what changed
Seven breaks, each reproduced as a failing test before the fix (stale index read evicting a pinned artifact; a refused put that had already removed artifacts; eviction not durable before removal; removal failing after the journal said removed; concurrent puts losing index entries; evicted reported as ok; two writers on one key). All seven tests were red on e7f5d95 and are green now. Three mutants then survived the first fix (the retraction record, the rollback of a failed put's new bytes, the manifest write's queue) and each has its own test now.

## Second review (b4ef23f) and what changed
- A store call that never settles no longer freezes the queue: every queued step and every journal write has a deadline (10 s, `STEP_TIMEOUT_MS`) and ends with the named error `timed-out`; the abandoned step's store handle is cut off so it cannot write after the next step began. What an abandoned step already wrote before it was cut off is NOT known and not repaired; the next put re-reads the index, and the artifact bytes it may have left are unindexed.
- A failed put leaves the store as it found it: the cap rule first, then new bytes, read-back and index entry, then journalled evictions flushed, then removals. Any failure from the first byte on removes the new bytes, puts back victims already removed, restores the index, and journals `artifact-evict-failed` for each announced eviction. The undo is best effort: if putting a victim back also fails, that artifact is gone and the journal says so.
- A closed journal instance refuses every append and flush (`closed`), and close() waits for its queued writes before the key is released. `rewrite` is only called while the journal opens, so it has no closed-instance guard because it cannot run on one.
- A re-put refreshes the artifact's place in the eviction order.
- Known and recorded: a failed retraction can leave the journal saying evicted for an artifact that is present; present wins at check, so a restore is still right.

## Third review (96ef718): when the disk stalls, the app stops writing and checks
A deadline can give up waiting for a store call, but it cannot take the call back: the call may still land later, on top of newer data. So after any call that timed out, the store is treated as suspect. Every later write on it (saving an artifact, writing a manifest, adding to the journal, flushing the journal, and any undo) is refused with the named error `store-suspect`; reading still works. The only way out is `reconcile()`: it waits until no abandoned call is still running (and refuses with `in-flight` if one is), then compares the index with the bytes actually stored, drops and reports entries whose bytes are missing or changed, adopts valid bytes the index lost, deletes nothing, and only then allows writes again. In plain words: after a stall the app does not know what reached the disk, so it stops writing and checks instead of carrying on over a guess. It is the same idea as the saved-copy repair, applied to a different failure.
- The undo of a step that was cut off, or that runs on a suspect store, writes nothing, journal included. A retraction (`artifact-evict-failed`) is written only for an eviction that did not stay; a victim that was removed and could not be put back keeps its "evicted".
- A put of an artifact the index lists but whose bytes are gone or changed writes the bytes again, or refuses; it never answers "stored" for bytes that are not there.
- The reconcile is not called by anything yet, because nothing in the app uses this module. When it is wired, boot must call it.
- Not fixed, by design: the layers that refuse writes on a suspect store overlap (the early check, the store handle, the undo's own check, the journal's check). Each alone is redundant, so a mutation of one alone is not caught; removing them together is caught.

## Where this departs from the accepted design, in plain terms
ADR-P8-08 says the product's store is a SQLite database inside the page. That decision was made inside the build (by the build lead, under the user's standing delegation to finish the work). It is NOT something the user approved, and it is his to overturn when he is told. This tree does not have one: no SQL engine runs in the page, and the spec forbids bundling the SQLite loader, so none can be added without the user's say. Slice 5 was therefore built on the browser's simpler key store, which is NOT what the accepted decision says. An earlier version of this note cited ADR-P8-01, which was superseded; that citation was wrong.
What the product cannot do yet because of it: its journal, saved files and checkpoints are not in the single database the design describes, they are not wired into any run, and nothing the user sees uses them. The design's snapshot move into one database cannot be done in the page either.
What would have to change: the user decides whether the SQLite loader may be embedded (it is a multi-megabyte file the spec currently rules out), or the design is changed to keep the key store. The choice to build on the key store instead was also made inside the build, not by him. Until then this slice is tested code that the product does not call.

## Not claimed
- Not wired into the app: no run writes a journal, no screen shows it.
- Not tested in a browser or on real IndexedDB, only on the memory key store; no real kill mid-write.
- The queue and the journal's second-instance refusal cover writers that share one store object in one page. Two tabs hold separate connections and can still overwrite each other; the instance lock the design asks for is not built.
- A step cut off by its deadline leaves unknown state (see above); the deadline makes the failure visible, it does not clean up.
- A flush that fails after the bytes were already removed by something else is not recovered by this code.
- A fully re-hashed forged chain with a forged manifest is not detected.
- Artifacts are text only. Rows 6 to 8 are unbuilt.
