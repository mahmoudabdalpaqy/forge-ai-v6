# ADR-P8-01: IndexedDB is P8's storage engine; a SQLite file belongs to the P9 desktop shell

Status: PROPOSED (design draft, nothing built). Needs the design review before any code.

## Context
The V6 spec's P8 asks for "SQLite migrations, repositories and transactions". The product is a page: it runs from `file://`
or a static host, with no Node process and no native module. A page cannot open a SQLite file. The options are: ship a wasm
SQLite, add a second engine beside IndexedDB, or meet the spec's intent - a versioned schema, transactions, repositories -
on the engine the browser already has.

## Decision
- The engine is IndexedDB. `packages/snapshots/idb.js` already proves the shape: one database, named object stores, a
  transaction whose abort is reported as a rejection and never as a silent success.
- P8 grows that into ONE database with a versioned schema, and folds the existing `forge-snapshots` stores into it by
  migration, so the product never has two databases with two recovery paths.
- A real SQLite file is recorded as a P9 desktop-shell decision: it becomes possible when there is a shell, and P8 does not
  claim it. Every document that describes P8 says "IndexedDB, not SQLite" in the same sentence, so the spec item is not read
  as done when it is not.
- The wasm-SQLite option is rejected: a multi-megabyte binary, a second storage engine, and a wasm heap to keep consistent
  with the browser's own durability guarantees, for a capability the phase does not need.

## Consequences
- The spec's P8 wording is met in intent, not in letter, and that is stated wherever P8 is cited. P9 inherits the decision
  about a native file and can revisit it with a shell in hand.
- Durability is IndexedDB's: a transaction that commits survives a reload, and the browser may still evict a whole origin's
  data under storage pressure. The backup in ADR-P8-05 is the answer to eviction, and the phase report says so plainly.
- One schema means one migration runner and one recovery path, which is the property the phase's exit gate actually needs.
