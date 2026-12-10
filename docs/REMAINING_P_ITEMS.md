# What is still unbuilt, phase by phase (one page)

Sources: the user's V6 master spec (the phase plan P0-P10, section 14), `docs/IMPLEMENTATION_STATUS.md`, each phase's
design doc and ADRs, and `docs/PLANNING.md`. Where a document's earlier line and its own closure section disagree, the
closure section governs and the stale line is named below. Windows validation is deferred by the user to final
qualification (EXCEPTION-001, his message 2026-12-01 07:49:27); it is not tested and not passed anywhere in this list.

## At a glance

| Phase | Spec scope, one line | Recorded state | Unbuilt |
|---|---|---|---|
| P0 | baseline pin, package fix, real lint, local CI | PASSED with EXCEPTION-001 | Windows run (deferred by the user) |
| P1 | contracts, DI, compatibility facade, state ownership | closed with narrowed wording | P1-D cancellation is boundary-only; 19 direct property assignments still bypass the shim (table in the status doc) |
| P2 | project intelligence v1 | closed, narrowed | FTS5, embeddings, C#/C++ parsers, watchers; redaction is best-effort |
| P3 | planning core + console | closed (core + one console tab) | project-file persistence (P8), the full Projects/Specs/Plans/Tasks surface, real-process crash test |
| P4 | brain ports, handoff envelopes, delegation, policy broker | CLOSED 2026-12-01 (slices 1-9) | port invoke not wired to a model gateway; an accepted envelope records a decision, it does not start work; the broker is off by default and is a tripwire, not a security boundary; the measurement harness is a labelled stub |
| P5 | policy layer, isolation, escape suite | CLOSED (rounds 1-2 applied) | every enforcement flag is off by default, so the shipped configuration enforces none of it; the OS sandbox adapter waits for Windows (ADR-P5-06) |
| P6 | quality model, checks, evidence pack, gate | closed (slices 1-7) | no in-app caller of the gate or the pack; the helper-side real-browser requirement (ADR-P6-04) unbuilt; no Quality and Delivery UI |
| P7 | local model runtime, tool runtime, egress, approvals | closed through slice 10(d) and the post-10 ideas 2, 3, 4; **the free cloud model is the primary path and the local model is optional and off (ADR-P7-10, user's decision 2026-12-10 20:00)** | the approval floor is live only with `forge.toolruntime.enforce` on; a pre-install `Forge.tools.run` reference and a tool that ignores the configured fetch are known boundaries (IDEA-4 section 10) |
| **P8** | **persistence and recovery** | **BUILT, through the step-history switch and the kept-aside copy panel** - the fold engine, the key store, the V5 import, the launcher, the decider table and the in-session switch are in the tree and wired at boot; measured at a79c27a: tests/persistence 750 tests (750 pass, 5 skipped, 0 fail), tests/snapshots 110 (all pass) | reload freshness measured on a host I control (the migration kill is built and measured, see the P8 section). (Restoring a kept-aside copy into the work store: BUILT 2026-12-09, `packages/persistence/kept-restore.js`, 20 tests. Backup retention warning: already built and drawn - see the note below.) |
| **P9** | **Windows productization** | **STARTED 2026-12-10**: the desktop-shell decision is made - a portable folder the user double-clicks, no installer, no admin (ADR-P9-01), and the built app was measured booting from a `file://` URL in real Chrome (`tests/browser/portable-file-url.playwright.mjs`) | the folder is built and measured (`scripts/portable-folder.mjs`, `build/Forge-portable/`, 79 files, 3.5 MB, booted from `file://`); offline startup and the update/removal procedure are measured and written (`docs/P9_UPDATE_AND_REMOVAL.md`, `tests/browser/portable-move.playwright.mjs`); the requirements note is written (`docs/P9_REQUIREMENTS.md`), and the same run on Windows itself is his machine's to prove |
| **P10** | **qualification and stable release** | **NOT STARTED** - after P0-P9 by the spec's own order | the whole phase |

Stale line, named so nobody is misled by it: `docs/IMPLEMENTATION_STATUS.md` still titles P4 "broker wiring NOT done". That
describes slice 4; slices 5 and 6 built the broker wrapper and closed the bypasses, and the P4 CLOSED section later in the
same document governs. Nothing in this list treats that header as current.

## P8 - Persistence and recovery (built; the holes that remain, named)

Corrected 2026-12-07 against the tree, not against an older note. The row above used to read "no code"; that was true when it was written and is not true now.

What exists and is wired:
- `packages/persistence/snapshot-fold.js` - the fold engine: an atomic key-store target, the seal, the real IndexedDB source, `keepOld` recorded in the complete row so the delete step cannot run on the launcher path, and the resumable reset that refuses a rollback once a step was saved after the move (R7, `steps-written-since-move`).
- `packages/persistence/key-store.js`, `packages/snapshots/kv-adapter.js`, `packages/snapshots/switch.js` - the new store, the first-step marker written in the same transaction as the step, and the in-session switch.
- `packages/persistence/step-store-states.js` - the decider: 19 states and 5 variants, every one with an Arabic and an English sentence.
- `packages/persistence/fold-launcher.js` and `fold-panel.js` - the one-button move, mounted from `core/forge-tools-ui.js`.
- `core/forge-persistence-boot.js` - creates the launcher at boot, registers the backups panel in the same commit, and sets aside an unreadable saved copy.

Measured at a79c27a: `node --test tests/persistence/*.test.js` 750 tests, 750 pass, 5 skipped, 0 fail; `node --test tests/snapshots/*.test.js` 110 tests, all pass. The test for the panel is tests/persistence/kept-copy.test.js (9 tests).

Still open, with where each is stated:
- **A kept-aside unreadable copy can be reached, and put back.** `setAsideUnreadable` copies every work key to `forge.unreadable.<key>` and verifies the copy (`docs/P8_SLICE7_SEAL_NOTES.md`, Part 5g, still the source for why the copy is set aside). The kept-aside copy panel (packages/persistence/kept-copy.js, mounted in the Tools panel, merged 2026-12-07 in a79c27a) lists what the boot kept and saves it to a file, and the way back into the work store is built: packages/persistence/kept-restore.js plans the restore (`planRestore`, `restoreTarget`, `beforeRestoreName`), writes the kept text where the app reads it (`restoreKeptCopy`), and packages/persistence/index.js exports it; the panel draws it behind a second press so a restore is never one stray click. tests/persistence/kept-restore.test.js covers the plan, the write and the refusal. Corrected 2026-12-10 against the tree: this bullet used to say nothing restored those keys in place, which was true when it was written and is not true now.
- **Backup retention.** No cap and no pruning: one full copy of the log per distinct state restored from, which is what he decided on 2026-12-07 (never delete automatically). This bullet used to say the warning was not built; that was wrong. Corrected 2026-12-09 against the code: `retentionWarning` and `RETENTION_KEPT` in `packages/persistence/backup-ui.js` compute the count, the total size and how many are past the line, the panel draws `shell.backup.retention.warn` in Arabic and English above the list, and `tests/persistence/backup-ui.test.js` pins the rule at the line, over it, and with an unreadable size. Deleting one by hand is `removeBackup`, also tested. The panel is mounted at boot by `core/forge-persistence-boot.js`.
- **Two real windows** are tested now, on this box; **reload freshness** is not. tests/browser/launcher-two-windows.playwright.mjs runs two real windows on one origin in real Chrome against the built page and passes 18 checks at a79c27a: the sealed refusal is announced in words, the panel updates without a reload, the refused step is written nowhere, and the next step saved after that lands in the key store. That is a Linux Chrome here, not his laptop.
- **A kill inside the flush window, and the loss window it leaves.** BUILT 2026-12-10: `tests/browser/flush-kill.playwright.mjs`
  with `tests/browser/harness/flush-kill.html` opens the real store with a flush every 5 writes and a 60 s timer (so only the write
  trigger can flush in the window), writes numbered rows, SIGKILLs the browser process holding the profile, restarts on the same
  profile and reads the store back. Measured here: 26 rows written, the image opened read-write after the kill, rows 1..21 present
  (a prefix with no holes), 5 rows lost. The probe asserts the image opens, the rows are a prefix, none is beyond what was written,
  and at least one flush landed; it prints the loss window instead of hiding it. `scripts/mutations/p8-flush-kill.mjs` kills it three
  ways (the trigger never flushes, a truncated image, an empty image), 3/3 killed. What it does not show: per-transaction durability
  (there is none - the loss window is the coalescing window), and it is Linux Chrome here, not his laptop.
- **The engine's own fault set, four rows.** BUILT 2026-12-10: `tests/browser/recovery-faults.playwright.mjs` with
  `tests/browser/harness/recovery-faults.html`, each fault in a fresh profile. A wasm asset that cannot be loaded refuses the open with
  the named `engine-not-loaded`; a wasm payload the engine cannot start on refused with a raw `CompileError` and no code when first
  measured, which is the defect this row found - the engine's start is now wrapped, so it carries the same name; OPFS absent and OPFS
  throwing are both supported answers, opening read-write on the IndexedDB backend with a write that survives a reload. The other two
  rows of the matrix were already named tests before this: a quota error on the store is `storage-too-small` and a torn image refuses
  to return half of one (both `tests/persistence/storage-quota.test.js`), and a failing step rolls back with no table and no version
  bump (`tests/persistence/schema.test.js`). The P8 phase report is written: `docs/TEST_EVIDENCE/P8/PHASE-REPORT.md` (2026-12-10).
- **A kill inside a migration's steps.** BUILT 2026-12-10: `tests/browser/migration-kill.playwright.mjs` with
  `tests/browser/harness/migration-kill.html`. The build's own schema has one step, so the fixture hands the REAL runner a synthetic
  migration of four steps over 20,000 rows, each step rewriting every row and appending a marker, the version recorded last inside the
  same transaction; the migration is started on a timer so the kill can land inside it rather than after it. Measured here: 20 runs at
  the fixture's flush trigger of 2 writes, 20 reopened, 13 at the final version, 7 still at the old one, 0 at an intermediate version and
  0 with a half-applied step; 5 runs at the store's default trigger of 20, 5 reopened, 1 new, 4 old, 0 partial. Positive control
  (`FORGE_MIG_CONTROL=half`): a step applied to half the rows and flushed makes the no-partial-step assertion fire, so the check is live.
  An intermediate version was never observed and is not expected: the runner's loop over the steps never yields, so no flush can land
  between two steps and the persisted image is the one before the migration or the one after it. What this means honestly: the step is
  protected by the flush granularity (a whole-image export) as much as by the transaction, and this probe cannot separate the two. It is
  Linux Chrome here, not his laptop.
- **The randomised kill sweep.** BUILT 2026-12-10: `tests/browser/kill-restart.playwright.mjs` with
  `tests/browser/harness/kill-restart.html`. The page appends numbered records in a loop, one per transaction, each carrying its
  length and a checksum over its body; the probe SIGKILLs the whole browser process tree at a random offset inside the writing window,
  relaunches on the same profile and asserts three things on the reopened image: it opens at the schema version THIS BUILD knows (the
  harness runs the real migration before the kill, so the number is the build's own, not the engine's default), every record
  verifies its own length and checksum (no torn record), and the records are a prefix 1..k with no gap and none past what was
  attempted. Measured here: 20 repeats, 20 reopened cleanly at schema 1, the loss window 0 to 22 records (worst 22, one run lost nothing); every offset is logged so a
  run that found something can be replayed. Red proof: making the read return a short image turns it red with the torn-record
  assertion firing. What it does not cover: a kill inside a migration's steps (the design's larger fixture), which stays listed as
  cut-only until it is built; and it is Linux Chrome here, not his laptop.
- **Reload freshness, measured on a host I control.** tests/browser/reload-freshness.playwright.mjs loads the built page twice with the bundle changed in between: with no cache headers the reload runs the new bundle; with Cache-Control max-age=600 the reload runs the old one. So a reload delivers the current files only when the host does not cache them, and this repo sets no cache headers of its own. Until the real host is known, nothing in the product may promise that a reload is enough. (`docs/P9_SWITCH_DESIGN.md`, checks 3 and 4). No sentence tells anyone to reload until the second is run against a real host.
- **Known limits, recorded and not fixed:** integrity once a step was saved after the move, and the acknowledgement covering step ids rather than their content (end of `P9_SWITCH_DESIGN.md`).
- The carried-forward P1 and P3 items above are unchanged.

## P9 - Windows productization (waits for the user)

Desktop shell decision (ADR based on what V5 already has), installer/uninstaller/update package, local assets with no CDN,
logs/diagnostics/crash recovery without leaking data, clean install, uninstall and offline startup tested on Windows, and a
written requirements note (Windows version, RAM, disk, GPU optional, runtimes, sandbox prerequisites). It is last because
the user tests Windows himself at the end (EXCEPTION-001), and because a real SQLite file and an OS sandbox only exist once
there is a desktop shell to put them in.

## P10 - Qualification and stable release (after P0-P9)

Five benchmark projects run from prompt to artifact; security, load and a soak test re-run; an independent architecture,
threat and compatibility review; every P0/P1 item closed and the remaining P2/P3 items documented with plans. Its honest
dependency: the benchmark projects need a real local model on the user's own machine, which this build has never had, so
P10 cannot be claimed from this box - it is measured on his device, or it is labelled a harness run.

## Carried forward from closed phases (sources named)

- P1: 19 direct property assignments across 8 files still bypass the shim, each with an owner and a migration step
  (`docs/IMPLEMENTATION_STATUS.md`, "P1 review round 2").
- P3: storage is an injected interface only and no app code uses the planning package's persistence
  (`docs/PLANNING.md`, "NOT done").
- P4: the broker is off by default; the harness is a labelled stub; acceptance does not start work
  (`docs/IMPLEMENTATION_STATUS.md`, P4 CLOSED and slice 7-9 limits).
- P5: trust, policy and broker enforcement are opt-in and off by default; the OS sandbox adapter is deferred to Windows
  (ADR-P5-06).
- P6: no in-app caller of the gate or the pack; the helper-side real-browser proof is unbuilt
  (`docs/TEST_EVIDENCE/P6/PHASE-REPORT.md`).
- P7: the approval floor is live only with `forge.toolruntime.enforce` on; two known boundaries are named in
  `docs/SPECS/IDEA-4-APPROVAL-PRESETS.md` section 10.

## Order I will follow

1. **P8's remaining holes**, in the order the evidence puts them: reaching a kept-aside unreadable copy (done, including the
   restore-in-place step - packages/persistence/kept-restore.js with tests/persistence/kept-restore.test.js), then the
   reload-freshness check, which is the FIRST OPEN item here and cannot be closed from this box because it needs a real host
   (two real windows pass locally), then the retention decision, which is his. The rest of P8 is the durable store, then the
   event journal and artifact store wiring, then backup/restore with a migration preview and rollback, then the kill/restart
   tests (the kill inside the flush window, the engine's four-row fault set and the randomised kill sweep are BUILT 2026-12-10, see the
   P8 section; the kill inside a migration's steps is BUILT 2026-12-10 (tests/browser/migration-kill.playwright.mjs, 20 runs, no partial step), and the P8 phase report is written (docs/TEST_EVIDENCE/P8/PHASE-REPORT.md)). Each slice gets its own gate and independent review, as P4-P7 did.
2. **P9** stays last: the Windows phase is his to test at the end, and the desktop shell decision is his.
3. **P10** after P8 and P9, with its benchmark and soak claims made only where the evidence can be produced.
4. The register pass (panel strings to Fusha, Arabic tool labels, `project.write` staying Latin) is done: two strings in the
   local-model note were in the Egyptian register and are Fusha now, the shared colloquial list grew by nine markers so that
   drift fails the register test, and `project.write` is still the only Latin label. Touched strings and the test only, no
   behaviour.

## Not in scope, and not to be built without a decision

- The provider registry (post-10 item 1): unplanned; it needs Mahmoud's explicit approval before anything is built.
- Project upload, backup to any external service, releases and publication (post-10 item 5): excluded by his spec.
- Any spend, any cloud inference, any cloud fallback.
