# P8 - Persistence and Recovery: design (DRAFT r1, for review - nothing built)

Claim wording to use, nothing broader: **P8 design: a transactional browser store with versioned migrations, repositories as
the only writers, an event journal, an artifact store and checkpoint manifests, a backup/restore with a migration preview and
a rollback that restores the pre-migration backup, and recovery proven by injected faults at every critical point.** It is
NOT a SQLite implementation, NOT encryption at rest, NOT cross-device sync, and NOT a claim that V5's data has already been
migrated - the migration is behind a flag that is off by default and its dry run is the first thing built.

## 1. Scope, from the spec (section 14, P8 - Persistence & Recovery)

The spec's five items, verbatim in intent: SQLite migrations, repositories and transactions; an idempotent migration of V5
settings/brains/skills/templates/state; an event journal, an artifact store and checkpoint manifests; backup/restore, a
migration preview and a rollback strategy; kill/restart tests at every critical point with no lost state. Exit: reliable
recovery with V5 data intact.

## 2. What exists today, measured in this tree

| Piece | What it already does | What P8 can reuse |
|---|---|---|
| `packages/snapshots/idb.js` | opens `forge-snapshots` v1 with four object stores (`blobs`, `snapshots`, `journal`, `meta`); a transaction that aborts on a quota failure is reported as a rejection, never a silent success | the engine, the store list, the failure vocabulary |
| `packages/snapshots/store.js` | per-step snapshots with status `captured`/`not-captured`, a cap, per-file size limits, `refused` reasons, restore that refuses a changed or deleted file | the artifact store's shape and the restore discipline |
| `packages/planning/journal.js` | append-only, hash-chained, torn-tail repair, replay; storage and hash injected; pure | the event journal, unchanged |
| `packages/planning/run.js` | state rebuilt only by replaying the journal; resume semantics | checkpoint manifests' proof of what a run needs |
| `core/forge-storage.js` | V5's own storage helpers, sanitisation, memory-only key vault | the V5 keys and their shapes; the vault stays the only place a key lives |
| `packages/core` facade + `forge.v6.ownedState` | ownership and a mediated write path for the twelve V5 state keys | the seam the repositories can be installed behind |
| `tests/snapshots/idb.test.js` | a fake IndexedDB that fails the way a browser fails: open errors and blocks, quota aborts, a request that succeeds and its transaction that still aborts | the fault injector the recovery tests need |

## 3. What is genuinely missing

1. No schema with versioned migrations: `forge-snapshots` is v1 and nothing migrates it, and there is no general store for
   V5's own data.
2. No repositories: V5 writes `localStorage` directly (keys `forge.cfg`, `forge.files`, `forge.mem`, `forge.fx`,
   `forge.brains.registry`, and more behind the `J()`/`S()` helpers), so there is no single writer, no transaction, and no
   place to enforce a shape.
3. No idempotent V5 import: nothing has ever read those keys into a store, so "V5 data intact after a migration" is unproven
   and untested.
4. No backup, no restore of the whole store, no migration preview and no rollback.
5. No recovery evidence: nothing kills a write at a named point and proves the store comes back consistent.

## 4. Design

### 4.1 The engine: IndexedDB, one database, versioned schema (ADR-P8-01)

The product is a page. A page cannot open a SQLite file, and shipping a wasm SQLite would add a large binary and a second
storage engine to a build that has one. So the engine is IndexedDB, and the spec's "migrations, repositories, transactions"
are met by a real versioned schema over it. A real SQLite file is a P9 desktop-shell decision, recorded as such; P8 does not
pretend to have one. The existing `forge-snapshots` database is folded into the same schema by a migration (4.2), so the
product ends with ONE database and not two.

### 4.2 Migrations: forward-only steps, each idempotent, each reversible by backup (ADR-P8-02)

A migration is a named step with a version, an `up(store)` that is safe to run twice, and a recorded checksum of what it
wrote. The runner: reads the schema version, runs every step above it in order inside the store's own transaction, records
the version last, and refuses to run when a step's precondition does not hold. There is no `down()` that mutates data: the
rollback is the pre-migration backup (4.6), because a hand-written down-migration is a second untested program that only runs
when something has already gone wrong.

The migration preview is the same runner in dry-run mode: it reports every step it would run, every key it would read, every
record it would write and every conflict it would hit, and it writes nothing. A conflict (a record that exists with a
different shape, a V5 key that fails validation, a store at a version this build does not know) stops the preview with a
named reason.

### 4.3 Repositories are the only writers (ADR-P8-03)

One repository per store, each exposing `get`, `list`, `put`, `delete` and nothing else, each opening its own transaction.
Nothing outside `packages/persistence` touches the database object. V5 code keeps reading its own keys until its key is
migrated, and the compatibility facade (P1) is the seam: a migrated key is served from the repository, an unmigrated one from
`localStorage`, and the read path says which it used so a bug is visible instead of silent. Every write through a repository
is gated by the P1 ownership table, so a module that may not write a key still may not write it.

### 4.4 The V5 import: enumerated, checksummed, idempotent (ADR-P8-03)

The import reads the keys `docs/V5_FEATURE_INVENTORY.md` lists, validates each against a declared shape, writes it through
its repository with the key name and a checksum of the value, and records the import in `meta`. Running it twice changes
nothing the second time: a record whose checksum already matches is skipped and counted as `unchanged`. A key that fails
validation is not dropped and not guessed at: it is recorded as `refused` with its reason, stays in `localStorage`, and the
preview lists it. The whole import is behind `forge.persistence.migrate`, off by default, so the shipped app behaves exactly
as it does today until a person turns it on.

### 4.5 Journal, artifact store, checkpoint manifests (ADR-P8-04)

The event journal is `packages/planning/journal.js` with a store-backed storage adapter: hash-chained, torn-tail repaired,
replayed. The artifact store is content-addressed: a blob is keyed by the sha256 of its bytes, so the same artifact written
twice costs one row and a restore can prove it restored the right bytes. A checkpoint manifest names, for one point in time,
the journal sequence it corresponds to and the artifact hashes a run needs, so a restore can answer "what exactly does this
checkpoint consist of" without guessing.

### 4.6 Backup, restore, preview, rollback (ADR-P8-05)

A backup is one archive: a JSON manifest (schema version, store versions, record counts, per-record checksums) plus the
artifact bytes. Restore verifies every checksum before it writes anything, restores into a store at the manifest's version,
runs the migrations forward to the current version, and reports what it did. The migration runner refuses to start without a
backup it wrote itself in the same session, which is what makes "rollback" a real operation rather than a promise: rollback is
"restore the backup the migration took".

### 4.7 Recovery is proven by injected faults (ADR-P8-06)

A real process kill is not available in a browser test, so the proof is a store wrapper that fails at a NAMED point: after the
first write of a transaction, after the last write but before the commit, during the migration's version record, during a
restore's blob write. Each test asserts the same three things: the store reopens, it is at a version the code knows, and the
data is either the old state or the new one and never a mix. The fake IndexedDB in `tests/snapshots/idb.test.js` already
fails the way a browser fails; P8 extends it with named cut points. This is a fault-injection proof, not a crash proof, and
it says so wherever it is cited.

## 5. Slices, in order

| Slice | What it delivers | Gate |
|---|---|---|
| 1 | this design and ADR-P8-01..06 | reviewer acceptance of the design before any code |
| 2 | `packages/persistence`: schema + migration runner + preview + repositories over the existing IndexedDB adapter, pure and injected; no app wiring | named tests for version ordering, double-run idempotence, conflict refusal, transaction abort; a mutation table |
| 3 | the V5 import: key enumeration, shapes, checksums, idempotent re-run, `refused` reporting; behind `forge.persistence.migrate` | tests on a fake store with the real key names; the preview's report compared field by field |
| 4 | journal + artifact store + checkpoint manifests, wired to the snapshot store already in place | content-addressing tests, manifest/restore agreement tests |
| 5 | backup, restore, migration preview in the app, rollback | a round-trip test with a tampered blob refused, and a rollback test that lands exactly on the pre-migration state |
| 6 | recovery suite at every critical point + the P8 phase report | the fault matrix, every row a named test, plus the phase report |

## 6. Non-goals

No SQLite binary or wasm; no encryption at rest (the memory-only key vault stays the only place a key lives, and keys are
never written to the store); no cross-device sync; no upload or cloud backup of any kind (the user's spec excludes it); no
migration of V5 keys that are not in the inventory; no `down()` migrations; no change to V5 behaviour while the flags are off.

## 7. Test strategy (named)

`tests/persistence/migrations.test.js` (ordering, idempotence, unknown version, conflict, torn version record),
`tests/persistence/repositories.test.js` (transactional writes, ownership gate, shape validation),
`tests/persistence/v5-import.test.js` (every inventoried key, a refused key stays put, a second run changes nothing),
`tests/persistence/artifacts.test.js` (content addressing, manifest agreement),
`tests/persistence/backup-restore.test.js` (round trip, tampered blob refused, rollback lands on the pre-migration state),
`tests/persistence/recovery.test.js` (the fault matrix), and a browser probe for the panel-visible parts once slice 5 lands.
A mutation table per slice, as P4-P7 had.

## 8. Open questions

1. `forge.files` can hold a whole project's file map; is one record per project enough, or does the import need chunking with
   a size ceiling? The snapshot store's per-file limit is the precedent, and the answer changes the schema.
2. Does the artifact store share `blobs` with the snapshot store, or keep its own store? Sharing saves space and couples two
   lifetimes; the design leans to sharing with a namespace prefix, and says so in slice 4.
3. Is `forge.fx` (V5 effects/preferences) worth migrating at all, or is it a cache that should be rebuilt? Default: migrate
   nothing that is provably a cache, and list it as `not-migrated` with the reason.
4. What is the retention rule for artifacts - count, bytes, or age - and who owns eviction? Slice 4 proposes bytes with a cap,
   matching the snapshot store's own cap.

## 9. Risks

- The biggest risk is claiming the spec's SQLite item as done because the store is transactional. It is not done: it is
  IndexedDB, and the SQLite file belongs to P9. Every document that mentions it must say so.
- A migration that runs on load is the fastest way to lose a user's data; the flag is off by default and the preview is the
  first thing built, for that reason.
- Two stores (snapshots and the new one) that drift apart would double every recovery path; folding `forge-snapshots` into the
  one schema in slice 2 is what prevents it.
