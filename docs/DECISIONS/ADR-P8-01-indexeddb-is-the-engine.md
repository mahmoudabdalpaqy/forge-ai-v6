# ADR-P8-01: the engine is an open question with the user; the design proposes IndexedDB and records SQLite as a P9 shell decision

Status: PROPOSED, and BLOCKED on the user's answer (main asked him on 2026-12-02). No P8 code before it is answered.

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
- Either engine reuses the same migration runner, repositories and recovery matrix; only the storage adapter changes.
