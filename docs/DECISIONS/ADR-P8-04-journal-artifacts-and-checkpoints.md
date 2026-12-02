# ADR-P8-04: one hash-chained journal, a content-addressed artifact store, and checkpoint manifests that name what a restore needs

Status: PROPOSED (design draft, nothing built).

## Context
The spec asks for an event journal, an artifact store and checkpoint manifests. The tree already has a journal that meets the
description - append-only, hash-chained, torn-tail repair, replay, pure, with storage and hash injected
(`packages/planning/journal.js`) - and a per-step snapshot store with a blob table (`packages/snapshots/store.js`). Writing a
second journal would give the product two histories to reconcile.

## Decision
- The event journal IS `packages/planning/journal.js`, given a store-backed storage adapter. Its limits stay its limits and are
  quoted wherever it is cited: it detects a changed byte, a removed, reordered or duplicated line, a sequence gap, a tampered
  `prevHash`; it does NOT detect a rollback to an earlier prefix, a replay of an older valid chain, or a fully re-hashed
  forgery.
- The artifact store is content-addressed: a blob is keyed by the sha256 of its bytes, so writing the same artifact twice costs
  one row, and a restore can prove it restored the bytes it says it did. Blobs share the store's blob table with a namespace
  prefix, so two lifetimes (a snapshot's and an artifact's) do not need two engines.
- A checkpoint manifest names the journal sequence it corresponds to and the artifact hashes a run needs, with the schema
  version it was written at. A restore reads the manifest, not a guess.
- Eviction is by bytes with a cap, the way the snapshot store already caps itself, and eviction is journalled so a later
  restore can say "this artifact was evicted" instead of failing silently.

## Consequences
- One history, one artifact space, one restore path.
- The journal's known blind spots are inherited, not fixed; a rollback to an earlier prefix is exactly what the backup exists
  for, and the phase report says so.
- Content addressing means an artifact's identity is its bytes, so a manifest can be verified without trusting a filename.
