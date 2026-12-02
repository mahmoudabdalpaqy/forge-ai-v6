# ADR-P8-08: the engine is SQLite in both layers, embedded as a base64 asset, with a coalesced flush

Status: **ACCEPTED** 2026-12-02, by the main agent's decision (relayed to the builder 10:36 EET), after the user delegated the
choice with "أعمل الصح" (`wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUMyQUIxMEFFODEzNkJGNzZDQjE4NzAyNUFEQzg0RjIA`, 10:32 EET).
**Supersedes ADR-P8-01**, which left the engine open and proposed IndexedDB. That ADR's own Consequences section said a SQLite
answer means "slices 2 to 8 are re-planned, not re-pointed"; this ADR is that re-plan, and the review that wrote the sentence
was right.

## Context

The V6 spec's P8 asks for "SQLite migrations, repositories and transactions". ADR-P8-01 recorded the honest trade: IndexedDB
adds no bytes and one engine but meets the spec in intent, while wasm SQLite meets the letter and adds a multi-megabyte binary,
a second engine, a VFS layer, and a dependency on OPFS that does not hold from `file://`. The user delegated the choice rather
than naming a route, and the decision is SQLite in both layers: one data model, one set of statements, and no conversion step
when the Windows build arrives.

This ADR records the three implementation choices that the decision alone does not settle, each with the measurement behind it,
so the next person reads a decision and not a gap.

## Decision

### 1. Real SQLite in the page, native SQLite in the Windows build, one schema and one set of statements

The page runs SQLite compiled to WebAssembly. The Windows build runs native SQLite. Both use the same DDL, the same statements,
the same schema version marker (`PRAGMA user_version`, set inside the migration's own transaction) and the same repository
contract. Nothing in the schema may assume the wasm build's in-memory file system: `TEXT` is UTF-8, artifacts are `BLOB`, and
no statement depends on a MEMFS path or on a journal mode that only one driver supports.

Driver: **sql.js 1.17.0**, which carries **SQLite 3.54.1** (read from the binary, not assumed), MIT wrapper over public-domain
SQLite. Alternatives measured and not taken: `@sqlite.org/sqlite-wasm` 3.54.1-build1 (879,084 B wasm plus a 656,872 B loader),
`wa-sqlite` 1.0.0 (558,343 B sync, 1,139,398 B async).

### 2. The wasm is vendored as a base64 asset loaded as a script. There is no runtime fetch

Measured in the real browser at 380x800, four trials, a database written before a reload and read back after it:

| origin | wasm | OPFS | IndexedDB | survives reload |
|---|---|---|---|---|
| `http://127.0.0.1` | fetched ok | write + read ok | write + read ok | OPFS rows=3, IDB rows=3 |
| `http://127.0.0.1` | embedded ok | write + read ok | write + read ok | OPFS rows=3, IDB rows=3 |
| `file://` | **FAILED** | SecurityError | write + read ok | IDB rows=3 |
| `file://` | embedded ok | SecurityError | write + read ok | IDB rows=3 |

A fetched wasm does not load from `file://`: Chrome aborts with "both async and sync fetching of the wasm failed". `dist` is
built to run from `file://` (check-dist exists to keep it that way, and build-app strips `crossorigin` for it), and the page a
user downloads and opens is the most likely first contact with this product. A fetched wasm would silently remove the database
in exactly that mode.

So the image is embedded: one generated script asset, `vendor/sqlite/sqlite-wasm-b64.js`, loaded with a `<script>` tag and
decoded to a `Uint8Array` passed to the loader as `wasmBinary`. Consequences, all of them wanted:

- `file://` keeps working, and so does a static host.
- "Never fetches anything at runtime" stays literally true: there is no new `fetch(` call site, so the P5 execution-surface
  census gains no egress row.
- No new file type enters the repo, so no gate has to learn one.
- Cost: 917,730 B of script (896 KB, about 330 KB gzipped) against a `vendor/` directory that is already 18 MB. The binary
  itself is 688,280 B.

The asset is generated, never hand-edited. `scripts/vendor-sqlite-wasm.mjs` pins the npm version, records the sha256 of the
binary it embedded, and refuses to write an asset whose hash does not match the pin recorded in `vendor/sqlite/PIN.json`. The
pin and the hash live in the repo so the bytes are auditable without re-downloading anything.

### 3. One storage interface: OPFS where it works, IndexedDB otherwise

`persist.js` owns a two-method interface, `readImage()` and `writeImage(bytes)`, with two implementations. The choice is made
once at open by capability, and the probe wraps it in `try/catch` because `file://` does not report OPFS as absent, it throws
`SecurityError` when it is used. The measurement above is why both exist: OPFS works at a static host and cannot work from
`file://`, and IndexedDB works at both.

### 4. Durability is a flush, and the promise says so

sql.js is a whole database in wasm memory. Transactions are real inside it, but nothing reaches the device until the image is
exported and written. The durability unit is therefore the flush, not the transaction, and this is the one place the engine
decision changes a promise the design makes.

- A write transaction schedules a flush. Flushes coalesce over **250 ms**.
- A flush runs immediately on `pagehide` and on `visibilitychange` to `hidden`.
- A flush runs immediately at every checkpoint and before any migration or fold starts.
- A failed flush is recorded and surfaced as a named failure. It is never a silent success.
- The stated loss window on a hard kill is **at most 250 ms of writes**. The phase report says that, and does not claim
  per-transaction durability.

Per-transaction durability was available at the cost of `wa-sqlite` with its OPFS VFS: an async storage interface through every
repository, plus a second VFS path for the fallback. Not taken. The journal, the checkpoint manifests and the backup already
cover the case that matters, and the 250 ms window is smaller than the interval in which a user could notice.

### 5. The `forge-snapshots` fold is one-way, resumable, and proves it finished

The fold (ADR-P8-07) was a two-IndexedDB cutover with a dual-write window, and two of the design's acceptance conditions exist
only because of that window. With SQL on the new side there is one writer, so the fold is one-way: read the old IndexedDB,
insert into SQL, verify, mark, delete. What a one-way fold needs in exchange is a restart story, because a crash mid-fold
leaves the old database readable and the new one half written.

- **Progress is recorded in the store it is copying into.** Each store's step writes its rows and its own progress record
  (`meta.fold.<store> = {copied, verified, checksum, at}`) in the same transaction, so a store is either copied with its
  record or neither.
- **Resume re-verifies instead of trusting.** On start the fold reads the progress records, re-reads each completed store from
  the source, and compares count and checksum before skipping it. A store whose source changed since it was copied is redone,
  not skipped.
- **Done is proved, not assumed.** A `fold.complete` record is written only after a fresh verification pass over every store
  (source count and checksum against destination count and checksum), and only then is the old database deleted. The delete is
  idempotent: an absent old database is a success, not an error.
- **Every crash window has a defined next step.** Before a store's record: that store is redone (idempotent by checksum). After
  the record, before the next store: resume skips it after re-verification. Between verification and delete: resume sees
  `fold.verified` and deletes. After delete, before `fold.cleaned`: resume finds the old database absent and writes
  `fold.cleaned`.
- **The backup is the floor.** The fold takes its own backup (image plus checksum) before the delete, and a rollback to a backup
  taken before the fold is refused with `rollback-predates-fold` and offers the fold's own backup, as ADR-P8-07 already said.
- The fold still refuses to start unless `meta.migration.state` is `complete`, and still refuses on a declined migration.

## What this changes in the design

- **ADR-P8-01** is superseded by this one. It stays in the tree as history; its "IndexedDB is the proposed engine" section is
  no longer the plan.
- **§4.1** of `docs/P8_DESIGN.md` is replaced by sections 1 to 3 above.
- **§4.2** keeps its runner shape (a named step with a version, a precondition, an idempotent `up`, a checksum, version
  recorded last, no `down()`), but a step is `up(db)` running SQL, and the scratch preview is an exported image of the live
  database rather than a seeded second object store.
- **§4.6** keeps its behaviour and changes its artefact: a backup is one database image plus a checksum and a manifest row, so
  the copy the user keeps is a single file.
- **§4.7** keeps the real-kill method and replaces the fault set: wasm load failure, OPFS absent or throwing, quota on the
  flush, a torn image write, a transaction abort inside the wasm. The prefix assertion is about the persisted image, so it is
  stated against the last acknowledged flush, and the 250 ms window is named rather than hidden.
- **Slice 2** is rewritten around the SQL engine: schema, `user_version`, the runner, the repositories, the flush and the
  reload probe.
- **Slice 6** is the resumable one-way fold above, with its own gate: a crash between any two steps resumes and finishes, and
  a store whose source changed after it was copied is redone.
- **Slice 8** covers the new fault set and the flush, including a kill inside the 250 ms window asserting a prefix of flushed
  writes and no torn image.
- **Conditions 3 and 5** of the slice-1 acceptance (the fold's dual-write and its delete gated on a clean dual-write pass)
  collapse with the dual-write window. What replaces them is this ADR's section 5: progress recorded in the target, resume by
  re-verification, proof before delete, and the fold's own backup as the floor.
- **The threat model** gains one line at slice 2: the wasm engine is code the page executes, it is the same actor as page code
  (the P5 T1 shape), it adds no egress, and the new effect root is classified in the execution-surface census with its test.
  No row is added to the gated P5/P6/P7 documents without a test that pins it.

## Consequences

- The migration behaviour promised to the user survives unchanged in shape: verified backup first, then the preview summary,
  then one confirmation, then run, verify, and restore from the backup on failure. Only the backup artefact changes, and it
  gets better for him: one database file he can keep instead of a JSON manifest with loose blobs.
- The phase can no longer be accused of claiming the spec's SQLite item without implementing it, and the claim to avoid is the
  reverse one: "the engine is SQLite" does not mean "the storage layer is finished".
- Two engines become one: the browser's IndexedDB stops being the engine and becomes one of two ways the image reaches the
  device.
- The cost is a 896 KB generated asset, a 250 ms loss window that is stated, and a fold that has to be restartable.
