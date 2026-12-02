# P8 - Persistence and Recovery: design (DRAFT r2, for review - nothing built)

Claim wording to use, nothing broader: **P8 design: a transactional browser store with versioned migrations, repositories as
the only writers, an enumerated V5 import, one journal, a content-addressed artifact store with checkpoint manifests, a backup
and restore with a migration preview and a rollback, and recovery proven both by faults cut at named points and by killing
the real browser process.** It is NOT encryption at rest, NOT cross-device sync, NOT a claim that V5's data has already been
migrated in a shipped build, and NOT a SQLite implementation while the engine question is open (ADR-P8-01).

## 0. What this revision changed

Fourteen findings from the design review, each answered in the section named after it:
engine premise (ADR-P8-01, §4.1), the snapshot fold as its own slice with a cutover and a crash rule (§5, ADR-P8-07),
the read path as new work rather than a P1 capability (§4.3), the ownership mapping (§4.3), the inventory measured and every
call site recorded (`docs/P8_V5_KEYS.md`, §4.4), the `_lastW` cache (§4.3), a never-migrate list for credentials (§4.4), the
journal head hash in a manifest (§4.5), the real kill test (ADR-P8-06, §4.7), where a backup lands and what identifies it
across a reload (§4.6), the dry run's own state (§4.2), the open questions answered (§8), the slice 3 gate naming the fake
IndexedDB adapter (§5), and the drift in `docs/REMAINING_P_ITEMS.md` (fixed in that page).

One decision from main is designed in, not argued: **the shipped path migrates automatically on first open, after taking a
verified backup, and rolls back on any failure.** `forge.persistence.migrate` stays for tests only. A flag that ships off
would mean the shipped product never migrates, and the phase's exit - V5 data intact - would be evidenced only by the test
suite.

## 1. Scope, from the spec (section 14, P8 - Persistence & Recovery)

The spec's five items: SQLite migrations, repositories and transactions; an idempotent migration of V5
settings/brains/skills/templates/state; an event journal, an artifact store and checkpoint manifests; backup/restore, a
migration preview and a rollback strategy; kill/restart tests at every critical point with no lost state. Exit: reliable
recovery with V5 data intact.

## 2. What exists today, measured in this tree

| Piece | What it already does | What P8 reuses |
|---|---|---|
| `packages/snapshots/idb.js` | opens `forge-snapshots` v1 with `blobs`, `snapshots`, `journal`, `meta`; a transaction aborted by a quota failure is reported as a rejection, never a silent success | the engine, the store list, the failure vocabulary |
| `packages/snapshots/store.js` | per-step snapshots, `captured`/`not-captured`, per-file 2 MiB, per-snapshot 8 MiB, total 24 MiB, restore refuses a changed or deleted file | the artifact store's shape, the caps, the restore discipline |
| `packages/planning/journal.js` | append-only, hash-chained, torn-tail repair, replay; storage and hash injected | the event journal, unchanged |
| `packages/planning/run.js` | state rebuilt only by replaying the journal | what a checkpoint manifest must name |
| `core/forge-storage.js` | V5 storage helpers with a per-key `_lastW` write cache (lines 8, 160, 181), the memory-only key vault | the V5 keys; the vault stays the only place a key lives |
| `packages/core/state-ownership.js:19` | the twelve in-memory `Forge.state` keys with one owner each | the write gate's vocabulary, not its mapping (see §4.3) |
| `tests/snapshots/idb.test.js` | a fake IndexedDB that fails the way a browser fails: open errors and blocks, quota aborts, a request that succeeds and its transaction that still aborts | the fault injector the recovery matrix needs |

## 3. What is genuinely missing

1. No schema with versioned migrations, and `forge-snapshots` is a second database with no cutover plan.
2. No repositories: V5 writes `localStorage` through many paths (§4.3), so there is no single writer, no transaction, no shape
   validation.
3. No V5 import, and the inventory that was supposed to define it lists six keys and calls itself incomplete; the measured
   list is `docs/P8_V5_KEYS.md` (54 literals, 4 prefix families).
4. No read path that can say whether a value came from the store or from `localStorage`; the facade declares a storage
   namespace (`packages/core/facade.js:47`: `readJson`, `writeJson`, `readText`, `writeText`) with no source field.
5. No backup, no restore of a whole store, no migration preview, no rollback.
6. No recovery evidence of either kind: no fault matrix, no real process kill.

## 4. Design

### 4.1 The engine (ADR-P8-01) - the question is open, and the trade is named

Correction of the first draft's premise: a page **cannot open a native SQLite file**, but it **can** open one through a wasm
build over OPFS, so "impossible" was wrong and the substitution cannot rest on it. The real trade:

| | IndexedDB (proposed default) | wasm SQLite over OPFS |
|---|---|---|
| new bytes in the build | none - the engine is the browser's | a wasm binary in the multi-MB range, plus a loader and a VFS shim |
| engines in the product | one | two: the wasm engine and the browser's, with two durability stories |
| schema story | the spec's intent (versioned schema, transactions, repositories) on the browser's engine | the spec's letter: SQL migrations, `BEGIN`/`COMMIT`, a real file |
| failure modes | quota aborts, origin eviction | the same, plus a wasm heap, a VFS layer, and a file handle whose availability depends on OPFS support |
| fits the product | yes, today, from `file://` and a static host | OPFS is not available from `file://` in every browser, and the shell-less page is where this product lives |

The design proposes IndexedDB for P8 and records a real SQLite file as a P9 desktop-shell decision, because the shell is where
a native file and an OS sandbox both become possible. **Main has asked Mahmoud for the engine answer, and slice 2 does not
start until it comes back.** If the answer is "a real SQLite file or the phase is not done", the phase cannot be finished in
the page-only product as specified, and that is a product decision, not a builder one.

Whatever the answer, these hold: one schema, one migration runner, one recovery path, and the existing `forge-snapshots`
database folded in by ADR-P8-07 rather than left beside it.

### 4.2 Migrations: forward-only, previewed against a copy of the real store (ADR-P8-02)

A migration is a named step: a version, a precondition, an `up(store)` safe to run twice, and a checksum of what it wrote. The
runner reads the stored version, runs every step above it in order, and records the new version last; a failed precondition
stops the run with a named reason and leaves the version untouched. There is no `down()`: rollback is the backup (§4.6).

The preview shares the implementation but not the state, which is the finding: with writes suppressed, a step that reads what
an earlier step wrote sees a store that the run would never see, and can invent or miss a conflict. So the preview runs
against a **scratch database seeded from a read of the live one**: same starting data, real writes, discarded afterwards. It
reports every step, every key read, every record written and every conflict, and the live store is untouched because the
writes went to the scratch database. The rule that comes with it: a step may read only what exists at its start or what it
wrote itself, and a step that reads another step's output is a review reject, because a preview that cannot reproduce the
run is not a preview.

### 4.3 Repositories are the only writers, and the write path is new work (ADR-P8-03)

One repository per store, `get`/`list`/`put`/`delete`, one transaction each, and nothing outside `packages/persistence` holds
the database object.

**The read path is new work, not a P1 capability.** `packages/core` has no `localStorage` access; the only facade artifact is
the declared namespace at `packages/core/facade.js:47`, four methods with no read-source field. So a slice delivers: a
`storage` implementation behind that namespace, a `source` field on every read result (`'store'` or `'v5'`), and the
compatibility rule - a migrated key is served from the repository, an unmigrated one from `localStorage`, and the caller can
see which. That is a deliverable with its own tests, not a reuse of something that exists.

**The ownership gate needs a mapping, and it does not have one.** `packages/core/state-ownership.js:19` declares twelve
in-memory keys - `cfg`, `files`, `hist`, `snaps`, `mem`, `run`, `queue`, `checkpoints`, `modelStats`, `heldPatch`, `ui`,
`ide` - and the import carries `forge.*` storage keys. There is no table joining the two, so a gate applied to storage keys
would either refuse keys the import is supposed to carry or allow everything. The design resolves it with data, in two
pieces: repositories declare an owner per store (`persistence.ts`-style table, gated at write time), and slice 3 writes the
`STATE_KEY -> [storage keys]` mapping as a data table with a test that every declared state key maps to at least one storage
key **or is recorded as having none** (which is the honest answer for keys that live only in memory), and that every migrated
storage key maps to exactly one state key or is declared "not state". Until that table exists, the gate is not claimed.

**The `_lastW` cache is a real hazard and is named.** `core/forge-storage.js` keeps a per-key cache and returns early when the
string is unchanged (line 8 declares it, lines 160 and 181 are the early returns). A repository write installed behind
`writeJson`/`writeText` after that check is silently skipped for a repeated value. The seam goes **before** the cache check,
and slice 4 ships the test that pins it: write the same value twice through `Forge.storage.writeJson` with the seam
installed, and assert both the store and `localStorage` hold it.

### 4.4 The V5 import: measured, not inventoried (ADR-P8-03)

The input is `docs/P8_V5_KEYS.md`: 54 `forge.*` literals with their first sites, four prefix families built at runtime
(`forge.brain.mem.`, `forge.hard.*`, `forge.role.*`, `forge.tool.*`), and the decisions that follow from the measurement:

- **Never migrate, by name:** `forge.helper.token` (`core/forge-helper-client.js:5`) and `forge.model.onlineKey`
  (`core/forge-model-port.js:17`), plus anything the key vault holds. The import reports them `never-migrate` and does not read
  them; copying a credential into a second store would contradict §6 and outlive the memory-only vault.
- **Raw-only, excluded until its reader moves:** `forge.fx`, a quality-tier preference read by `visuals.js` through
  `localStorage` directly. It is not a cache, and its call sites are not rewritten by this phase, so it is listed
  `not-migrated` with that reason.
- **Mixed, dual-written with a test:** `forge.mem` is reached through both `J()/S()` and `writeText`. The import writes the
  repository and keeps the raw write during the transition, and a test asserts a write through the raw path is visible to the
  store.
- **Prefix families** are enumerated from the registries the app already reads (`Forge.brains.registry`, `Forge.roles`), not
  from literals.
- **Flags are settings, not data** (`forge.broker.enforce`, `forge.policy.enforce`, `forge.model.enforce`,
  `forge.helper.trust`, `forge.toolruntime.enforce`, `forge.ui.lang`, `forge.seen`, ...): the default is to leave them where
  they are, because a migrated flag the V5 reader still reads raw would be two sources of truth for one switch.
- **The pair** `forge.brains.registry` and `forge.brains.registry.checksums` (`core/forge-brains.js:11`) migrates as one unit
  or not at all.

Each record is written with its key name and a checksum of its value; a second run skips every record whose checksum matches
and counts it `unchanged`, so idempotence is structural. A key that fails validation is reported `refused` with its reason and
left in `localStorage`. **`forge.files` is one record per file plus one manifest record per project** (see §8): per-file rows
make the import idempotent per file and let a large project migrate incrementally, where one monolithic record would rewrite
everything on every save.

### 4.5 Journal, artifacts, manifests (ADR-P8-04)

The journal is `packages/planning/journal.js` with a store-backed adapter; its blind spots are quoted wherever it is cited (a
rollback to an earlier prefix, a replay of an older valid chain, a fully re-hashed forgery are NOT detected). Artifacts are
content-addressed by sha256, sharing the blob store with a namespace prefix written into the schema from slice 2. A checkpoint
manifest names **the journal sequence and the journal head hash**, the artifact hashes the run needs, and the schema version:
a sequence alone can be satisfied by a truncated chain, which is exactly the case the journal cannot see.

### 4.6 Backup, restore, preview, rollback - where the backup lives (ADR-P8-05)

A backup is one archive: a JSON manifest (schema version, store versions, counts, per-record checksums, journal head) plus the
artifact bytes. Two copies, two jobs:

- **In the store**, under a `backups` store, written and verified before a migration starts. This is what makes rollback
  reachable after a crash or a reload: IndexedDB survives both, so the migration's backup is still there when the page comes
  back. Its identity is a backup id plus a checksum recorded in `meta` (`lastBackup = {id, at, schemaVersion, checksum}`), and
  the migration records which id it took.
- **As a file the user keeps**, offered as a download after the automatic backup, because an origin's data can be evicted and
  an in-store backup dies with it. No upload, no cloud copy, no network call.

Restore verifies every checksum and the journal head before writing anything, restores into a store at the manifest's version,
migrates forward, and reports counts. It is refused when a checksum fails, when the manifest's schema version is newer than
this build knows, when the journal head does not match, or when the target holds data the user touched after the backup and
has not acknowledged replacing it.

### 4.7 Recovery: the fault matrix AND a real kill (ADR-P8-06)

The first draft said a real process kill is not available in a browser test. That was wrong, and the reviewer measured it:
Chrome with a persistent profile, 20 records in 20 transactions, `SIGKILL` of the whole process tree, relaunch on the same
profile, count 20; then 500 records, kill, reopen, count 500. So P8 ships both:

- **The real kill test**, with `launchPersistentContext` and a kill of the browser process, at the points a page can be killed
  between: after a transaction commits, between two transactions, and during a migration's steps. It is cheap, it is the
  spec's own item, and it is the claim that goes in the phase report.
- **The fault matrix**, in the fake IndexedDB, for the points a process kill cannot reach deterministically: inside a
  transaction before the commit, during the version record, during a manifest write, during a blob write. Each asserts the
  store reopens, the version is one the code knows, and the data is the old state or the new one, never a mixture.

The phase report says which points were cut, which were killed, and which were not covered.

## 5. Slices, in order

| Slice | What it delivers | Gate |
|---|---|---|
| 1 | this design, ADR-P8-01..07, and `docs/P8_V5_KEYS.md` | reviewer acceptance before any code |
| 2 | `packages/persistence`: schema with the blob namespace prefix, migration runner, scratch-seeded preview, repositories with a store-owner table, over the existing IndexedDB adapter; no app wiring | named tests for version ordering, double-run idempotence, conflict refusal, transaction abort; a mutation table |
| 3 | the V5 import per `docs/P8_V5_KEYS.md`: shapes, checksums, `refused`/`never-migrate`/`not-migrated` reporting, per-file rows for `forge.files`, dual-write for `forge.mem`, and the `STATE_KEY -> storage keys` mapping table with its test | tests on the **fake IndexedDB adapter** (not a plain object) using the real key names; the preview's report compared field by field |
| 4 | the compatibility read path behind the facade with a `source` field, the `_lastW` seam with its repeat-write test, and the automatic first-open migration (verified backup, migrate, verify, roll back on failure), the flag for tests only | the seam test; a first-open test that a failure mid-migration lands back on the pre-migration state |
| 5 | journal + artifact store + checkpoint manifests (head hash and sequence) | content-addressing, manifest/restore agreement, eviction journalled |
| 6 | the `forge-snapshots` fold: copy, verify, mark, delete, with the cutover of both live consumers and the crash rule | the cutover test with a write landing in the copy-to-delete window, and a kill between copy and delete |
| 7 | backup/restore/preview in the panel, and rollback | round trip, a tampered blob refused, rollback landing exactly on the pre-migration state |
| 8 | the recovery suite (real kill + fault matrix) and the P8 phase report | every row a named test; the phase report names what was not covered |

The snapshot fold is its own slice, not a line inside slice 2, because it changes two live consumers and has its own failure
mode (ADR-P8-07).

## 6. Non-goals

No encryption at rest; no cross-device sync; no upload or cloud backup of any kind; no migration of keys outside
`docs/P8_V5_KEYS.md`; no `down()` migrations; no rewriting of V5 call sites that read `localStorage` raw; no credential ever
written to the store; no change to V5 behaviour before the automatic migration's own gate passes.

## 7. Test strategy (named)

`tests/persistence/migrations.test.js` (ordering, idempotence, unknown version, conflict, torn version record, scratch
preview agreeing with the run), `tests/persistence/repositories.test.js` (transactional writes, store-owner gate, shape
validation), `tests/persistence/v5-import.test.js` (every key in `docs/P8_V5_KEYS.md`, refused/never-migrate reporting, a
second run changing nothing, the dual-write visibility test), `tests/persistence/read-path.test.js` (source field, migrated
vs unmigrated keys), `tests/persistence/storage-seam.test.js` (the `_lastW` repeat write), `tests/persistence/artifacts.test.js`
(content addressing, manifest agreement), `tests/persistence/snapshot-fold.test.js` (copy/verify/mark/delete, the crash
window), `tests/persistence/backup-restore.test.js` (round trip, tampered blob refused, rollback), `tests/persistence/recovery.test.js`
(fault matrix), `tests/browser/kill-restart.playwright.mjs` (the real kill), plus a panel probe once slice 7 lands. A mutation
table per slice.

## 8. Open questions, answered

1. **`forge.files` chunking.** One record per file plus one manifest record per project; per-file ceiling 2 MiB and a project
   cap of 24 MiB, matching the snapshot store's own caps; a file above the ceiling is reported `not-migrated:file-too-large`
   and left in `localStorage`. This is in the schema at slice 2, because it decides the record shape.
2. **Blob sharing.** The namespace prefix goes into the schema at slice 2; whether artifacts and snapshot blobs share the
   table is decided in slice 5, with sharing as the default.
3. **`forge.fx`.** A preference (quality tiers, read by `visuals.js`), not a cache, with raw call sites this phase does not
   move: listed `not-migrated` with that reason.
4. **Artifact retention.** Bytes with a cap, matching the snapshot store, eviction journalled so a restore can say an artifact
   was evicted.

## 9. Risks

- Claiming the spec's SQLite item as done because the store is transactional. It is not done, and the engine question is open
  with the user; every document says so in the same sentence.
- A migration that runs on load is the fastest way to lose a user's data. That is why the shipped path takes a verified
  backup first and rolls back on any failure, and why the preview runs against a copy of the real store.
- Two stores drifting apart would double every recovery path; the fold (slice 6) is what prevents it, and it is a slice with
  its own gate rather than a footnote.
