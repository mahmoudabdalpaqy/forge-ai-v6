# ADR-P8-01: the engine is an open question with the user; the design proposes IndexedDB and records SQLite as a P9 shell decision

> **SUPERSEDED on 2026-12-02 by [ADR-P8-08](ADR-P8-08-sqlite-is-the-engine.md).** The user delegated the choice, the decision
> was SQLite in both layers, and the design was re-planned around it. This file stays as the record of what was argued and why
> the answer was left open; it is no longer the plan. Its Consequences section is the part that turned out to matter most: it
> already said a SQLite answer means "slices 2 to 8 are re-planned, not re-pointed", and that is what happened.

Status: **BLOCKED** on the user's answer (asked through main, 2026-12-02). This is the only ADR not accepted at 692c013: the
acceptance of slice 1 is conditional on this answer, and no P8 code starts before it comes back.

## Context
The V6 spec's P8 asks for "SQLite migrations, repositories and transactions". The first draft of this ADR said a page cannot
open a SQLite file. That is imprecise and the review is right to reject it: a page cannot open a NATIVE SQLite file, and a wasm
build over OPFS is exactly a page opening one. The substitution therefore cannot rest on impossibility; it has to rest on a
trade, stated as one.

## Decision (proposed)
- **IndexedDB** is the proposed engine: the browser's own, already used by `packages/snapshots/idb.js`, no new binary, one
  engine and one durability story, and it satisfies the spec's intent (versioned schema, transactions, repositories).
- **A real SQLite file** (wasm over OPFS) is recorded as a P9 desktop-shell decision: the shell is where a native file, a file
  handle that survives a reload, and an OS sandbox all become possible together.
- The trade, as the design states it in a table: IndexedDB adds no bytes and one engine but meets the spec in intent; wasm
  SQLite meets the letter but adds a multi-megabyte binary, a second engine, a VFS layer, and depends on OPFS being available
  in the context the page runs in - and OPFS is not available from `file://` in every browser, which is where this product
  currently lives.
- **The choice is the user's.** Main has asked him. Until he answers, this ADR stays PROPOSED and slice 2 does not start.
- Whatever the answer, these hold: one schema, one migration runner, one recovery path, and the existing `forge-snapshots`
  database folded in by ADR-P8-07 rather than left beside it.

## Consequences
- The phase cannot be closed on an assumption about the engine; the answer is a recorded product decision, not a builder
  preference.
- If the answer is "a real SQLite file or the phase is not done", P8 cannot be finished in the page-only product as specified,
  and that is a product decision to be taken with the user, not a scope the builder narrows on its own.
- **The answer is not a storage-adapter swap.** An earlier version of this ADR said either engine reuses the same migration
  runner, repositories and recovery matrix, and only the adapter changes. That is too strong, and it would make a SQLite answer
  look cheap: the fault matrix is a fake IndexedDB, the fold in ADR-P8-07 is a two-IndexedDB cutover, the backup lives in
  IndexedDB stores, and the migration runner's steps are written against the store interface IndexedDB provides. If the answer
  is a real SQLite file, **slices 2 to 8 are re-planned**, not re-pointed, and the phase's schedule changes with them.
