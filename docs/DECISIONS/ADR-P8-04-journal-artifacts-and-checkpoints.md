# ADR-P8-04: one hash-chained journal, content-addressed artifacts, and manifests that name the journal head

Status: **ACCEPTED** as part of P8 slice 1 at commit 692c013, tag `p8-design-r3` (design acceptance, conditional on the user's engine answer in ADR-P8-01). Nothing is built.

## Context
The spec asks for an event journal, an artifact store and checkpoint manifests. The tree already has a journal that meets the
description (`packages/planning/journal.js`) and a blob table behind the snapshot store. A second journal would give the
product two histories to reconcile. And a manifest that names only a sequence number can be satisfied by a chain truncated
back to that sequence, which is exactly the tampering the journal cannot detect.

## Decision
- The journal IS `packages/planning/journal.js` with a store-backed adapter. Its limits are quoted wherever it is cited: it
  detects a changed byte, a removed, reordered or duplicated line, a sequence gap, a tampered `prevHash`; it does NOT detect a
  rollback to an earlier prefix, a replay of an older valid chain, or a fully re-hashed forgery.
- A checkpoint manifest names **the journal sequence AND the journal head hash**, the artifact hashes the run needs, and the
  schema version it was written at. A restore compares both, so a truncated chain fails the manifest check instead of passing it.
- Artifacts are content-addressed by sha256 and share the blob store under a namespace prefix written into the schema from
  slice 2. Eviction is by bytes with a cap, and eviction is journalled, so a later restore can say an artifact was evicted
  rather than failing silently.

## Consequences
- One history, one artifact space, one restore path.
- The journal's blind spots are inherited and are answered by the manifest's head hash and by the backup, not by pretending
  the chain is stronger than it is.
- An artifact's identity is its bytes, so a manifest can be verified without trusting a filename.
