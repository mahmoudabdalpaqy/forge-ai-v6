# ADR-P8-08: the engine is SQLite in both layers, embedded as a base64 asset, with a coalesced flush

Status: **ACCEPTED** 2026-12-02, by the main agent's decision (relayed to the builder 10:36 EET), after the user delegated the
choice with "أعمل الصح" (`wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUMyQUIxMEFFODEzNkJGNzZDQjE4NzAyNUFEQzg0RjIA`, 10:32 EET).
**Supersedes ADR-P8-01**, which left the engine open and proposed IndexedDB. That ADR's own Consequences section said a SQLite
answer means "slices 2 to 8 are re-planned, not re-pointed"; this ADR is that re-plan, and the review that wrote the sentence
was right.

**Revised at r7 (2026-12-02)** after the independent review of r6: the eight review items are folded into sections 1 to 5 and
mapped item by item in section 6. Two numbers in the first draft were wrong and are corrected in place, not annotated: the
gzipped asset size and what `file://` actually pays.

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

**Integer policy, because one schema now serves two drivers.** SQLite's `INTEGER` is 64-bit; JavaScript's `number` is exact only
to 2^53. A value written by one layer and read by the other must survive the round trip, so:

- Identifiers are `TEXT`, never `INTEGER`, in both layers.
- No `INTEGER` column stores a value above 2^53. Timestamps are epoch milliseconds, which stay under it until the year 287396.
- Every value bound from JS into a statement is asserted to round-trip (`String(n) === String(Number(n))` for integer-shaped
  values) at the one boundary where binding happens, so a lossy value fails at write time and not at read time.

**The Windows driver is `node:sqlite`**, which is in Node's standard library, so the Windows build adds no dependency. It is a
different SQLite build from the wasm one, and version skew between two engines with one schema is a real failure mode, so:
`sqlite_version()` is asserted to be **3.54.1** at open on both drivers, and the version the driver reported is written into the
migration record. A mismatch refuses to open rather than running DDL against an engine nobody tested. Both the DDL and that
assertion land in slice 2, before any repository code, and the gate runs the same DDL through both drivers and diffs the
resulting `sqlite_master`.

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
- "Never fetches anything at runtime" stays true of the database path, but **not because the census stays clean**: the base64
  asset carries no `fetch(`, and the loader it needs does. `vendor/sqlite/sql-wasm.js` carries 2 `fetch(` and 2 `XMLHttpRequest`
  calls, and the census reads every non-bundle script named in `index.html` against an exact baseline. The route is recorded in
  section 6 (item 6): four baseline rows with a threat-model line and a test that the only init call passes `wasmBinary`. Do not
  bundle the loader to dodge them; bundles are excluded from the census by name, which hides the egress the census exists for.

The route, so nobody re-opens it: the census baseline lists those four call sites by file and line, the threat model carries one
line saying the loader's fetch path is unreachable in our configuration, and a test asserts that the **only** call into the
loader's init passes `wasmBinary`, which is the parameter that makes the loader skip its own fetch. If that test fails, the
baseline is no longer describing our execution and the census fails closed. The generated base64 asset is excluded from the
census **by name**, with the exclusion recorded next to the pin, and the pin is what controls the asset's bytes.
- No new file type enters the repo, so no gate has to learn one.
- Cost, corrected after the r6 review measured it, and re-measured on the generated asset at r7: the base64 payload is
  **917,708 B** exactly (which is what the page parses), and the generated file is 918,011 B with its header. Gzipped, the
  payload is **423,911 B** with `gzip -9` and the whole file **424,215 B**; the review's 424,144 B is the same measurement under
  its own gzip settings, so the figure is "about 424 KB" and the exact bytes are those. None of that is what `file://` pays: the
  primary mode does not gzip, so it pays 917,708 B of script parse plus 688,280 B of wasm compile. The binary is 688,280 B,
  sha256 `6918fd54c1192011b85af0365a819411285bb5579b9ae6a7308778a1750a2765`, verified against the npm tarball at r7.

The asset is generated, never hand-edited, and the contract has one owner per fact (corrected after the r6 review, which
caught the first version contradicting itself: a script that writes the pin cannot refuse on a mismatch with it):

- `vendor/sqlite/PIN.json` is **committed data the script only reads**: the npm package version, the wasm's byte size, its
  sha256, and the asset's byte size and sha256.
- `scripts/vendor-sqlite-wasm.mjs` reads the pin. On a mismatch it **exits non-zero and writes nothing**. Updating the pin is a
  separate explicit flag that prints the old and the new hash before it writes, so a pin change is always a visible act.
- A gate **re-hashes the committed asset against the pin**, so the refusal is tested on the bytes that ship, not on the path
  that regenerates them.

### 3. One storage interface: OPFS where it works, IndexedDB otherwise

`persist.js` owns a two-method interface, `readImage()` and `writeImage(bytes)`, with two implementations. The choice is made
once at open by capability, and the probe wraps it in `try/catch` because `file://` does not report OPFS as absent, it throws
`SecurityError` when it is used. The measurement above is why both exist: OPFS works at a static host and cannot work from
`file://`, and IndexedDB works at both.

**One instance at a time.** Two tabs writing the same image is the same bug the dual-write window was, one layer up: each tab
holds its own database in wasm memory, so the second tab's flush silently overwrites the first tab's writes. The fix is an
exclusive named lock (`navigator.locks.request` on a fixed name) taken at open and **held for the session**, not a flag read at
start. A second tab opens in a read-only state that says so in the UI in both languages ("هذا التطبيق مفتوح في نافذة أخرى" /
"the app is open in another window"), and it **waits** on the lock and takes over when the other tab closes, so the user's second
window becomes the real one instead of staying a corpse. The lock is the same one migration and the fold take, so a fold cannot
run while a second tab is mid-write either.

`navigator.locks` is absent from `file://` in some engines. There the second instance is detected by a heartbeat row in the
image itself (the same named state, one write every few seconds), which costs one flush per beat and is only paid when the
lock API is missing.

### 4. Durability is a flush, and the promise is bounded and stated

sql.js is a whole database in wasm memory. Transactions are real inside it, but nothing reaches the device until the image is
exported and written. The durability unit is therefore the flush, not the transaction, and this is the one place the engine
decision changes a promise the design makes.

**A flush never runs inside a transaction.** `export()` is refused while a write transaction is open, and the flush is sequenced
after the commit: the transaction commits in wasm memory, then the export reads the committed image. `pagehide` therefore
exports the **last committed** image, and a transaction still in flight at that moment is lost by rule rather than by race. That
rule is what makes the flush's output always a consistent database instead of a half-applied one.

**What triggers a flush:**

- A **timer of 250 ms** while the tab is visible, coalescing a burst of writes into one export and one write.
- A **write-count trigger**: after N writes or M dirty bytes (whichever comes first) since the last flush, the next commit
  schedules a flush without waiting for the timer. This is what bounds loss in a **hidden tab**, where the browser throttles
  timers to about once a minute and the 250 ms timer is not a bound at all.
- `pagehide` and `visibilitychange` to `hidden`, both **best effort**: the browser may not give the handler time to finish a
  write. They reduce loss; they do not promise it.
- Every checkpoint, and before any migration or fold starts.

**The stated loss window, honestly:** in a visible tab, at most 250 ms of writes plus the flush in progress. In a hidden tab, at most the write-count
trigger's worth of writes, with no timer guarantee. On a hard kill, everything after the last **completed** flush. The phase
report says exactly that, and does not claim per-transaction durability.

**What a flush costs, measured** (the r6 review's numbers, on this tree): 5.3 ms at a 225 KB image, 5.4 ms at 2.2 MB, 10.8 ms at
10.8 MB. So the 250 ms window is a small fraction of a visible tab's time at our sizes, and a flush at 10 MB is short enough to
fit between frames but not free. That is why the window is not lowered: below about 100 ms the coalescing stops buying anything
and the export starts competing with rendering. The device-side write is not measured; it is the other half of the cost and it
lands in slice 8's fault set.

**A failed flush is a state, not an event.** When a flush fails (quota, a `SecurityError`, a storage handle gone), the layer:

- refuses further writes with that named reason instead of queueing more into a memory database that cannot land,
- stops the panel claiming durability, and says the work is not saved in both languages,
- offers a backup export, because the image in memory is still good and the user's work is still in it,
- requires **2x headroom** against the image size before a write is attempted, so a database that has grown into its quota fails
  while there is still room to write the backup out.

**The `file://` quota, measured, and what it decides (r8).** `tests/browser/quota-probe.playwright.mjs` opens the harness from
`file://` and measures three things:

| measurement | result in this environment's headless Chrome |
|---|---|
| `navigator.storage.estimate()` | quota **10 GiB** (10,737,418,240 B), usage 0 |
| largest single `put` that landed | **64 MB** landed, **128 MB** refused (`UnknownError`, transaction aborted) |
| 1 MB chunks written one after another | **512 MB** landed with no failure (the loop's own cap) |

The third row is the one that decides the design: the 128 MB refusal is a **per-put** limit, not the storage limit. A whole
image in one put therefore caps the database at 64 MB, and with the 2x headroom rule that meant an image of at most **32 MB** -
below a project at the 24 MiB cap once journal, snapshots and artifacts are on top. Chunked, the same environment accepted at
least 512 MB, so the ceiling is the quota and not the write size.

**So the write shape is decided by the measurement, not deferred:** the image is written as **content-addressed chunks under a
new generation, with a one-put pointer flip** (the torn-image shape the review described). A flush writes only the chunks whose
hash changed, so the space a flush needs is the image plus the dirty chunks, not twice the image; the 2x rule is retired with
the single put it belonged to and replaced by that bound. The consequence for the product: a project at the 24 MiB cap with
snapshots on top **fits on `file://`** in this environment - 512 MB of chunked writes is far above it - and the constraint that
remains is the advertised quota on the user's own machine, which the probe prints so the phase report can quote it.

**The state when storage is short is still named**, because a quota can be exhausted by other origins and by the browser's own
eviction policy: a flush that cannot land refuses further writes with `storage-too-small`, the panel says the work is not saved
in both languages, and the backup export is offered. The check happens at open (a small write to prove the device accepts one)
rather than at the first flush, so the user learns before doing the work.

**A torn image is matched to the write shape, not hoped away.** If the image goes to the device in **one put**, a torn write
leaves the previous image intact, because the put either landed or it did not; the checksum stays as detection, not as the
correctness argument. If the image must be **chunked** (a single put over the implementation's limit), the write is
generational: chunks go under a new generation, then a one-put pointer flip makes it current, and a reader only ever reads the
generation the pointer names. Which shape is used is a slice-2 fact, and the fault test asserts against the shape that ships.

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

**The seal, so "one-way" is enforced and not merely intended.** A one-way fold is only one-way if nothing writes to the old
database afterwards. The cutover version writes a **seal** record into `forge-snapshots` at its first SQL write (the version
that no longer reads the old store, marking the old store as read-only from then on). Two tests pin it:

1. a write to the old store after the seal is refused with a named error, so a stray old code path cannot resurrect dual-write
   by accident, and
2. a fold that finds **any open connection** to the old database refuses to start, because deleting a store under a live
   connection is how the
   fold loses the rows it just verified.

**The checksum is defined, not gestured at.** Two different canonicalisations of the same data give different hashes, and a
verification that cannot be reproduced is not a verification:

- **Per record:** sha256 over the record key, then the canonical JSON of the record with keys sorted, then the blob bytes in
  their stored order.
- **Per store:** sha256 over the sorted list of that store's record checksums.

That definition lives next to the fold code and in `tests/snapshots/`, and both sides compute it from the same function, so a
disagreement is a real data difference and not a formatting one.

**One read-only transaction per store** on the source side, so a store is read from one consistent snapshot instead of from a
store that changes under the read. The copy, the verification read and the resume re-verification all use it.

**A blocked open is handled, not ignored.** `onblocked` fires when another connection holds the old database open at an older
version, and the fold's delete or upgrade cannot proceed. The fold stops with a named state ("close the other window") instead
of hanging or reporting success, and `tests/snapshots/idb.test.js` carries a fake that models the block so the handling is
tested without a second browser.

**The fold takes the same instance lock as migration** (section 3), so a fold and a second tab cannot interleave.


**Which backend a user gets, and it depends on how they opened the app.** Measured by `tests/browser/quota-cap-380.playwright.mjs`,
which now runs the same 24 MiB project on both origins and reports each as its own row: served over **http** the page gets an
Origin Private File System and the app uses OPFS (flush about 1.2 s); opened as a **`file://`** document it does not, and the app
uses IndexedDB (flush about 6 s, and `navigator.storage.estimate()` grew by 1.8 MiB for a 24 MiB image, so the estimate is not
usable for that backend). Both return all 24 rows byte for byte after a reload. An earlier revision of this paragraph claimed OPFS
was available on `file://`; that was measured over http and mislabelled, and it is retracted here. Nothing a user does changes
between the two backends, and the app reports which one it is on (`ForgePersistence.backend`).

## The r6 review's items, and where each one landed

The independent review of r6 (2026-12-02) raised eight items. None of them is open: each is either decided above or converted
into a named slice condition, so this list is a map and not a backlog.

| # | item | where it landed |
|---|---|---|
| 1 | `export()` must not run inside an open write transaction; the flush is sequenced after commit | section 4, first paragraph |
| 2 | the flush needs a non-timer trigger, a stated hidden-tab throttle, a best-effort `pagehide`, and its cost named | section 4, triggers, loss window and measured cost |
| 3 | a failed flush is a state: writes refuse, the panel stops claiming durability, a backup is offered, 2x headroom | section 4, failed flush |
| 4 | a torn image must be matched to the write shape (single put, or chunked with a generation pointer) | section 4, last paragraph |
| 5 | the census must know the loader's four egress call sites; never bundle the loader; exclude the base64 asset by name under the pin | section 2, the census route |
| 6 | `PIN.json` is read-only data; the script refuses on mismatch and writes nothing; a separate flag updates it; a gate re-hashes the shipped asset; the costs corrected (about 424 KB gzipped, 917,708 B of payload, and `file://` pays 917,708 parse + 688,280 compile) | section 2, the pin contract and the corrected cost line |
| 7 | integer policy, `node:sqlite`, `sqlite_version()` asserted, DDL parity, all at slice 2 | section 1, integer policy and the Windows driver |
| 8 | the fold's restart story: the seal and its two tests, the canonical checksum, one read-only transaction per store, `onblocked` | section 5, the seal, checksum, transaction and blocked-open paragraphs; slice-6 gate below |

Two corrections the review made to my own numbers are folded in above rather than annotated: the gzip figure (424,144 B, not the
smaller figure I had written) and the `file://` cost, which is the uncompressed parse plus the wasm compile because the primary
mode does not gzip.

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
- **Condition 3 is renamed rather than dropped**, and the seal is what satisfies it: "nothing writes the old store after the
  cutover" is a different claim from "the dual-write window was clean", and it is testable (section 5, the seal's two tests).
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
