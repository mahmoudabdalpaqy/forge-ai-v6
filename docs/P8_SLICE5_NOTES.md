# P8 slice 5: journal, artifacts, manifests (what is built, what is not)

Built: `packages/persistence/run-record.js`, tested by `tests/persistence/run-record.test.js` (11 tests, memory key store, real sha256 and real hash chain).

- Journal: `packages/planning/journal.js` over the key store. Appends are visible at once and written through in order; one failed write is a named state that refuses further appends.
- Artifacts: text, named by sha256, one copy per content, read back after the write, verified on read, capped by bytes. Eviction takes the oldest unpinned, is journalled before the bytes go, and a pinned set that fills the cap refuses the put.
- Manifests: journal sequence AND head hash, artifact hashes, schema version, own hash. `check` reports a cut-back journal, a different chain of the same length, an altered manifest, and altered or missing artifacts; an evicted artifact is reported as evicted.

Not done, and not claimed:
- Not wired into the app: nothing in the product calls it yet (no run writes a journal, no UI).
- Not on SQLite: the tree's engine is the IndexedDB key store; the r6 design's SQLite image is not built. Durability unit is one key write.
- Not tested in a browser or against real IndexedDB; only the memory key store. Not killed mid-write (row 8).
- A fully re-hashed forged chain, with a forged manifest, is not detected.
- Artifacts are text only. Rows 6 to 8 are unbuilt.
