# P8 - Persistence and Recovery: design (DRAFT r3, for review - nothing built)

Claim wording to use, nothing broader: **P8 design: a transactional browser store with versioned migrations, repositories as
the only writers, an enumerated V5 import, one journal, a content-addressed artifact store with checkpoint manifests, a backup
and restore with a migration preview and a rollback, and recovery proven both by faults cut at named points and by killing
the real browser process.** It is NOT encryption at rest, NOT cross-device sync, NOT a claim that V5's data has already been
migrated in a shipped build, and NOT a SQLite implementation while the engine question is open (ADR-P8-01).

## 0. What this revision changed

Seven findings from the second review, plus one decision from main that changes the migration's shape.

| finding | what changed, and where |
|---|---|
| the key inventory's numbers were wrong | `docs/P8_V5_KEYS.md` is rewritten from a re-run scan that includes `packages/`: 58 literals, 9 of them not keys, 44 single keys + 5 families, 19 accessor-literal keys (reproducing the reviewer's 19). The three non-keys are dropped, the prefixes move to a family section only, `forge.approval.preset` is classified as a P7 setting that stays put. §4.4 |
| two gate tests were missing | slice 2's gate now names "scratch preview agreeing with the run" (`migrations.test.js`); slice 4's gate names the read-path `source` field test (`read-path.test.js`). §5 |
| per key or per store | decided: **per key**. The store-owner table stays as a coarse outer gate. Slice 3 gets a test that a repository write by a non-owner is refused. The `persistence.ts`-style phrasing is gone. §4.3, ADR-P8-03 |
| ADR-P8-07 lost a write in the clean path | the fold is now **copy, cut over both consumers to dual-write, verify again, mark, delete**, so the window where a write can reach only the old database is empty by construction. The mark means "copy verified, delete pending" and the folded-and-cleaned record comes after the delete. §5, ADR-P8-07 |
| the fold had no record mapping | store-by-store mapping added: `blobs` (namespace prefix, checksum verified against the rewritten keys), `snapshots` (references rewritten in the same transaction), `journal` (restore records, its own store, explicitly NOT the event journal), `meta` (named destination). ADR-P8-07 |
| the kill test was a tautology | the method is stated: a page writing in a loop, a kill at a random offset, N repeats, each reopen asserting old-or-new and never a mixture. ADR-P8-06 |
| three backup invariants were missing | the backups store is write-once and untouchable by migrations and the fold; `meta.lastBackup` gets a retention rule; declining the download leaves only the in-store copy, and a backup that fails on quota says so and stops the migration. §4.6, ADR-P8-05 |
| main's change: the first open asks once | the shipped path is **preview summary, one confirmation, then run**, with the verified backup already taken before the question is asked. The preview summary lives in the first-run path, not in slice 7's panel. §4.2, ADR-P8-02 |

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
   list is `docs/P8_V5_KEYS.md` (58 literals, 9 non-keys, 44 single keys + 5 families, 19 accessor-literal keys).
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
a native file and an OS sandbox both become possible. **The engine question is with the user, asked through main, and slice 2
does not start until the answer comes back.** If the answer is "a real SQLite file or the phase is not done", the phase cannot
be finished in the page-only product as specified, and that is a product decision, not a builder one.

Whatever the answer, these hold: one schema, one migration runner, one recovery path, and the existing `forge-snapshots`
database folded in by ADR-P8-07 rather than left beside it.

### 4.2 Migrations: forward-only, previewed against a copy, and confirmed once on first open (ADR-P8-02)

A migration is a named step: a version, a precondition, an `up(store)` safe to run twice, and a checksum of what it wrote. The
runner reads the stored version, runs every step above it in order, and records the new version last; a failed precondition
stops the run with a named reason and leaves the version untouched. There is no `down()`: rollback is the backup (§4.6).

The preview shares the implementation but not the state, which is the earlier finding: with writes suppressed, a step that
reads what an earlier step wrote sees a store that the run would never see, and can invent or miss a conflict. So the preview
runs against a **scratch database seeded from a read of the live one**: same starting data, real writes, discarded afterwards.
It reports every step, every key read, every record written and every conflict, and the live store is untouched because the
writes went to the scratch database. The rule that comes with it: a step may read only what exists at its start or what it
wrote itself, and a step that reads another step's output is a review reject, because a preview that cannot reproduce the
run is not a preview. The test that pins it is named in slice 2: **the scratch preview's report and the run's report are
compared field by field on the same seed**, so a preview that drifts from the run fails a gate.

**The shipped first open (main's decision, relayed 2026-12-02 08:27).** The user opens the app on a store that needs
migrating. The order is fixed:

1. **Back up first.** The verified pre-migration backup is written and verified in the store before the user is asked
   anything, and its id and checksum are recorded (`meta.lastBackup`, §4.6). A backup that fails (quota) stops here with a
   named reason and no migration runs.
2. **Preview, then one question.** The first-run path runs the scratch preview and shows the user its summary in the same
   screen: the schema version moving from A to B, how many projects and files will be carried, how many records, what will be
   left in place (the `not-migrated` and `never-migrate` classes from `docs/P8_V5_KEYS.md`), and the line that a verified
   backup exists and that they can keep a copy as a file. One button confirms; the same screen offers the download. Declining
   leaves everything as it is, with the app on its pre-migration path, and the question returns on the next open (a decline is
   recorded with its date so the app does not re-ask in the same session).
3. **Run, verify, roll back on failure.** On confirmation the runner runs against the live store, verifies the result
   (counts and checksums against the preview's own report), and on any failure restores from the backup it took in step 1.

So it is automatic in the sense that nobody has to find a hidden setting, and explicit in the sense that the user sees what
will happen and says yes once. `forge.persistence.migrate` stays for tests only. A flag that ships off would mean the shipped
product never migrates; a migration that touches his data with no screen would mean the product rewrites a project he did not
agree to change. Neither ships.

The preview summary is **part of the first-run path (slice 4)**, not a later panel: slice 7's panel renders the same summary
component for a manual re-run, and it is the same function in both places, so the two cannot drift.

### 4.3 Repositories are the only writers, the gate is per key, and the write path is new work (ADR-P8-03)

One repository per store, `get`/`list`/`put`/`delete`, one transaction each, and nothing outside `packages/persistence` holds
the database object.

**The read path is new work, not a P1 capability.** `packages/core` has no `localStorage` access; the only facade artifact is
the declared namespace at `packages/core/facade.js:47`, four methods with no read-source field. So a slice delivers: a
`storage` implementation behind that namespace, a `source` field on every read result (`'store'` or `'v5'`), and the
compatibility rule - a migrated key is served from the repository, an unmigrated one from `localStorage`, and the caller can
see which. Slice 4's gate names the test that pins the field (`tests/persistence/read-path.test.js`): every key read through
the namespace reports its source, a migrated key reports `store`, an unmigrated one reports `v5`, and a key present in both
reports `store` with the `v5` value still readable through the raw path.

**The ownership gate is per key.** P1's registry (`packages/core/state-ownership.js:19`) enforces ownership per key - one
owner per `Forge.state` key, and a write from anyone else is refused. The design keeps that granularity rather than taking the
coarser option, because a per-store gate lets any writer of a store write every key in it, which is exactly the hole the
finding names. Two pieces, both data:

- **Per key, at write time:** the repository's `put` resolves the storage key to its state key through the mapping table and
  asks P1's own ownership check. A key with no state owner is refused unless it is declared `not-state` in that table.
- **Per store, as a coarse outer gate:** each repository declares one store and one owning module, and the persistence package
  refuses a write to a store from a module that is not its owner. This is the outer gate, not the decision - it catches a
  module reaching into the wrong store, and the per-key check catches the case the outer gate cannot see: two modules that
  legitimately write the same store.

Slice 3 delivers the `STATE_KEY -> [storage keys]` table with a test that every one of the twelve declared state keys maps to
at least one storage key **or is recorded as having none** (the honest answer for keys that live only in memory), and that
every migrated storage key maps to exactly one state key or is declared `not-state`. Its gate also names the test the finding
asks for: **a repository write by a non-owner is refused** - write a key owned by `cfg` from the `files` module and assert
the refusal comes from the per-key check with the key named, then write the same key from its owner and assert it lands.
Until that table and that test exist, no gate is claimed.

**The `_lastW` cache is a real hazard and is named.** `core/forge-storage.js` keeps a per-key cache and returns early when the
string is unchanged (line 8 declares it, lines 160 and 181 are the early returns). A repository write installed behind
`writeJson`/`writeText` after that check is silently skipped for a repeated value. The seam goes **before** the cache check,
and slice 4 ships the test that pins it: write the same value twice through `Forge.storage.writeJson` with the seam
installed, and assert both the store and `localStorage` hold it.

### 4.4 The V5 import: measured, not inventoried (ADR-P8-03)

The input is `docs/P8_V5_KEYS.md`, re-measured in this revision with `packages/` in scope: **58 `forge.*` literals**, of which
**9 are not storage keys** (each proven by its own line: a schema id, the facade namespace and its properties, a `Symbol.for`
registry key, an object property, a decider identity string, a schema name and a sentence tail, and a comment placeholder),
leaving **44 single keys and 5 prefix families**. **19 keys** are passed directly as a literal to an accessor - the same 19
the reviewer measured - and that is the set a seam can cover without moving a call site.

The classes and what each one means for the import:

- **Never migrate, by name:** `forge.helper.token` (`core/forge-helper-client.js:5`) and `forge.model.onlineKey`
  (`core/forge-model-port.js:17`), plus anything the key vault holds. The import reports them `never-migrate` and does not read
  them; copying a credential into a second store would contradict §6 and outlive the memory-only vault.
- **Raw-only, excluded until its reader moves:** `forge.fx`, a quality-tier preference read by `visuals.js` through
  `localStorage` directly, and **`forge.approval.preset`**, the approvals preset P7 shipped (`packages/approvals/preset.js:16`,
  read at `:127`, shipped in `core/forge-v6-tools.bundle.js:136`). Both are listed `not-migrated` with that reason: a migrated
  setting whose reader still reads it raw is two sources of truth for one switch, and this phase does not rewrite readers.
- **Mixed, dual-written with a test:** `forge.mem` is reached through both `J()/S()` and `writeText`. The import writes the
  repository and keeps the raw write during the transition, and a test asserts a write through the raw path is visible to the
  store.
- **Prefix families** are enumerated from the registries the app already reads (`Forge.brains.registry`, `Forge.roles`, the
  tool registry, the hardening switch list), never from literals, and each is reported `enumerated-from:<registry>`.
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

**The practical import ceiling is the source's, not the store's.** The 24 MiB per-project cap is store-side. Before migration
`forge.files` lives in `localStorage`, whose quota is a few MiB in every browser this product runs in, so what can be imported
is bounded by what `localStorage` already holds - the import can never carry more than the source had. The design says this
where the caps are stated, and the import reports the source size it found, so the number in the panel is measured rather than
assumed. A project that already exists near the source's quota imports fine and then grows into the store's larger cap; a
project that could not be saved in V5 was never there to import.

### 4.5 Journal, artifacts, manifests (ADR-P8-04)

The journal is `packages/planning/journal.js` with a store-backed adapter; its blind spots are quoted wherever it is cited (a
rollback to an earlier prefix, a replay of an older valid chain, a fully re-hashed forgery are NOT detected). Artifacts are
content-addressed by sha256, sharing the blob store with a namespace prefix written into the schema from slice 2. A checkpoint
manifest names **the journal sequence and the journal head hash**, the artifact hashes the run needs, and the schema version:
a sequence alone can be satisfied by a truncated chain, which is exactly the case the journal cannot see.

The word "journal" is used for two different things in this product and the design keeps them apart: the **event journal**
(`packages/planning/journal.js`, hash-chained) and the **restore log** that the snapshot store keeps in its own `journal`
store (`packages/snapshots/store.js:449-450`, one record per restore). The fold maps the second to its own store and never
into the first (ADR-P8-07).

### 4.6 Backup, restore, preview, rollback - where the backup lives, and three invariants (ADR-P8-05)

A backup is one archive: a JSON manifest (schema version, store versions, counts, per-record checksums, journal head) plus the
artifact bytes. Two copies, two jobs:

- **In the store**, under a `backups` store, written and verified before a migration starts and before the first-open question
  is asked. This is what makes rollback reachable after a crash or a reload: IndexedDB survives both, so the migration's
  backup is still there when the page comes back. Its identity is a backup id plus a checksum recorded in `meta`
  (`lastBackup = {id, at, schemaVersion, checksum}`), and the migration records which id it took.
- **As a file the user keeps**, offered as a download on the same screen that asks for the confirmation, because an origin's
  data can be evicted and an in-store backup dies with it. No upload, no cloud copy, no network call.

Three invariants, each with the failure it prevents:

1. **The `backups` store is write-once, and no migration step and not the fold may touch it.** The runner refuses a step whose
   declared write set names `backups`, and the fold's copy set excludes it by name. Without this, a migration that rewrites
   every store rewrites the thing rollback depends on, and the rollback restores the backup of the backup.
2. **Retention is stated, because `meta.lastBackup` is one pointer.** The store keeps the **three most recent pre-migration
   backups** (a backup taken outside a migration counts as the newest and does not evict the migration ones), plus **one per
   schema version it has ever been at**, so a rollback to a version two steps back still has a backup taken at that version.
   `meta.lastBackup` points at the newest; `meta.backups` lists all of them with their ids, dates, versions and checksums, and
   eviction removes the oldest entry that is neither the newest nor a version's only backup. Eviction is journalled, so a
   rollback that finds its backup gone can say which eviction took it.
3. **Declining the download leaves only the in-store copy, and that is said plainly.** The confirmation screen says it: the
   backup exists on this device, and if the browser evicts this origin's data - which it may do under storage pressure - the
   backup goes with it, and **rollback after eviction is impossible**. Nothing about that is hidden behind a checkbox. When
   the in-store backup write itself fails (quota), the migration does not start: the screen shows a named reason
   (`backup-quota`: "there is not enough space on this device to save a backup, so the upgrade did not start"), offers the
   download as the alternative, and keeps the app on its pre-migration path. A failed backup is never a warning followed by a
   migration anyway.

Restore verifies every checksum and the journal head before writing anything, restores into a store at the manifest's version,
migrates forward, and reports counts. It is refused when a checksum fails, when the manifest's schema version is newer than
this build knows, when the journal head does not match, or when the target holds data the user touched after the backup and
has not acknowledged replacing it.

### 4.7 Recovery: the fault matrix AND a real kill, with a stated method (ADR-P8-06)

The first draft said a real process kill is not available in a browser test. That was wrong, and the reviewer measured it:
Chrome with a persistent profile, 20 records in 20 transactions, `SIGKILL` of the whole process tree, relaunch on the same
profile, count 20; then 500 records, kill, reopen, count 500. A count-only test proves the store reopens, though, and not
that a write was not half-applied, which is the claim that matters. So the method is stated:

- **The page writes in a loop.** It appends a numbered record, each in its own transaction, each record carrying its number,
  its length and a checksum over its body; the page reports the highest number it acknowledged through a channel the test
  reads.
- **The kill lands at a random offset.** The test waits a random delay in a window that starts before the first write and ends
  after the last, then `SIGKILL`s the whole browser process tree. The offset is logged, so a run that found something can be
  replayed by pinning it.
- **N repeats, N stated.** N = 20 runs per critical point (after a commit, between two transactions, during a migration's
  steps), each with a fresh profile and its own random offset. The number is in the test and in the phase report; it is a
  sample, not a proof of all timings, and the report says so.
- **Every reopen asserts three things, not one:** the store opens and the schema version is one this build knows; every record
  present verifies its own checksum and its stated length (no torn record); and the set of records is **a prefix of the written
  sequence** - numbers 1..k present with no gap, k at least the last acknowledged number and at most the number attempted. That
  is what "old or new, never a mixture" means concretely: no gap, no torn record, no record after a gap.
- **The fault matrix stays** for what a process kill cannot reach deterministically: inside a transaction before the commit,
  during the version record, during a manifest write, during a blob write, each cut in the fake IndexedDB, never in production
  code.

The phase report says which points were killed, at which offsets, how many repeats, which were cut, and which were not
covered.

## 5. Slices, in order

| Slice | What it delivers | Gate |
|---|---|---|
| 1 | this design, ADR-P8-01..07, and `docs/P8_V5_KEYS.md` | reviewer acceptance before any code |
| 2 | `packages/persistence`: schema with the blob namespace prefix, migration runner, scratch-seeded preview, repositories with a store-owner table and the per-key gate; no app wiring | named tests for version ordering, double-run idempotence, conflict refusal, transaction abort, **and the scratch preview agreeing with the run field by field on the same seed** (`migrations.test.js`); a mutation table |
| 3 | the V5 import per `docs/P8_V5_KEYS.md`: shapes, checksums, `refused`/`never-migrate`/`not-migrated` reporting, per-file rows for `forge.files`, dual-write for `forge.mem`, the `STATE_KEY -> storage keys` mapping table, and the per-key ownership check | tests on the **fake IndexedDB adapter** (not a plain object) using the real key names; the preview's report compared field by field; **a repository write by a non-owner is refused** (per-key check names the key, then the owner's write lands) |
| 4 | the compatibility read path behind the facade with a `source` field, the `_lastW` seam with its repeat-write test, and the first open: verified backup, preview summary, one confirmation, run, verify, roll back on failure; the flag for tests only | the seam test; **the read-path source-field test** (`read-path.test.js`: migrated key reports `store`, unmigrated reports `v5`, a key in both reports `store` with the raw value still readable); a first-open test that a failure mid-migration lands back on the pre-migration state; a test that declining leaves the store untouched and the app working |
| 5 | journal + artifact store + checkpoint manifests (head hash and sequence) | content-addressing, manifest/restore agreement, eviction journalled |
| 6 | the `forge-snapshots` fold: copy, cut over both consumers to dual-write, verify again, mark, delete, with the crash rule and the store-by-store mapping | the cutover test with a write landing in the copy-to-delete window (it must reach the new store, not only the old one), a kill between copy and delete, and a kill between delete and the cleaned mark |
| 7 | backup/restore/preview in the panel, and rollback | round trip, a tampered blob refused, rollback landing exactly on the pre-migration state, retention evicting the right entry |
| 8 | the recovery suite (real kill + fault matrix) and the P8 phase report | every row a named test; the phase report names what was not covered |

The snapshot fold is its own slice, not a line inside slice 2, because it changes two live consumers and has its own failure
mode (ADR-P8-07).

## 6. Non-goals

No encryption at rest; no cross-device sync; no upload or cloud backup of any kind; no migration of keys outside
`docs/P8_V5_KEYS.md`; no `down()` migrations; no rewriting of V5 call sites that read `localStorage` raw; no credential ever
written to the store; no change to V5 behaviour before the first-open gate passes.

## 7. Test strategy (named)

`tests/persistence/migrations.test.js` (ordering, idempotence, unknown version, conflict, torn version record, **scratch
preview agreeing with the run**), `tests/persistence/repositories.test.js` (transactional writes, the per-key ownership gate
including a non-owner refusal, the store-owner outer gate, shape validation), `tests/persistence/v5-import.test.js` (every
`data` key in `docs/P8_V5_KEYS.md`, refused/never-migrate reporting, a second run changing nothing, the dual-write visibility
test, the enumeration test that a V5 key absent from this page's table fails), `tests/persistence/read-path.test.js` (source
field, migrated vs unmigrated keys), `tests/persistence/storage-seam.test.js` (the `_lastW` repeat write),
`tests/persistence/first-open.test.js` (backup before the question, decline leaves the store untouched, confirmation runs,
failure rolls back), `tests/persistence/artifacts.test.js` (content addressing, manifest agreement),
`tests/persistence/snapshot-fold.test.js` (copy/cutover/verify/mark/delete, the crash windows, the rewritten blob keys),
`tests/persistence/backup-restore.test.js` (round trip, tampered blob refused, rollback, retention), `tests/persistence/recovery.test.js`
(fault matrix), `tests/browser/kill-restart.playwright.mjs` (the real kill: loop-writing page, random offset, 20 repeats,
prefix assertion), plus a panel probe once slice 7 lands. A mutation table per slice.

## 8. Open questions, answered

1. **`forge.files` chunking.** One record per file plus one manifest record per project; per-file ceiling 2 MiB and a project
   cap of 24 MiB, matching the snapshot store's own caps; a file above the ceiling is reported `not-migrated:file-too-large`
   and left in `localStorage`. This is in the schema at slice 2, because it decides the record shape.
2. **Blob sharing.** The namespace prefix goes into the schema at slice 2; whether artifacts and snapshot blobs share the
   table is decided in slice 5, with sharing as the default.
3. **`forge.fx` and `forge.approval.preset`.** Both preferences, both read raw by call sites this phase does not move: listed
   `not-migrated` with that reason.
4. **Artifact retention.** Bytes with a cap, matching the snapshot store, eviction journalled so a restore can say an artifact
   was evicted.
5. **The import ceiling.** The store's 24 MiB per-project cap is store-side; the practical ceiling before migration is
   `localStorage`'s quota, a few MiB, because that is what the source can hold. The import reports the source size it measured,
   and the panel never claims a capacity the source could not fill.

## 9. Risks

- Claiming the spec's SQLite item as done because the store is transactional. It is not done, and the engine question is open
  with the user; every document says so in the same sentence.
- A migration that runs on load is the fastest way to lose a user's data. That is why the shipped path takes a verified
  backup before it asks anything, shows the preview summary it will run, asks once, verifies the result, and rolls back on any
  failure.
- Two stores drifting apart would double every recovery path; the fold (slice 6) is what prevents it, and it is a slice with
  its own gate rather than a footnote.
