# P8 (Persistence and Recovery) - phase report

Status: BUILT through slice 8, with two items named as not covered (a kill inside a migration's steps, and reload freshness
on a real host). Nothing in this report is measured on the user's machine; every browser number is Linux Chrome on the test
box, and Windows stays deferred under EXCEPTION-001.

## What P8 ships, plainly

A new store beside the old one, a one-button move with a decider table that says what happened, an in-session switch, a
kept-aside copy that can be read back and put back, a backup list with a size line, and a recovery story that is tested by
killing the real browser rather than by simulating a crash. It does not ship per-transaction durability: writes are
coalesced into a flush, and the loss window below is the price of that.

## Slices

1. Design, ADR-P8-01..07, `docs/P8_V5_KEYS.md`.
2. Store, key store, snapshots adapter, the in-session switch.
3. Fold engine: atomic key-store target, seal, real IndexedDB source, `keepOld` recorded in the complete row.
4. Fold launcher and panel, mounted from the Tools panel at boot.
5. Decider table: 19 states and 5 variants, every one with an Arabic and an English sentence.
6. Fold refused until the migration state is `complete`; a declined store is never folded.
7. Kept-aside unreadable copy, its panel, and the way back into the work store.
8. Recovery suite (real kill, fault matrix, flush window) and this report.

## What was measured, and on what

Each row is one run; rows are not pooled.

| Run | Commit | What it shows |
|---|---|---|
| `node --test tests/persistence/*.test.js` | a79c27a | 750 tests, 750 pass, 5 skipped, 0 fail |
| `node --test tests/snapshots/*.test.js` | a79c27a | 110 tests, all pass |
| `tests/browser/launcher-two-windows.playwright.mjs` | a79c27a | two real windows on one origin, real Chrome against the built page: 18 checks pass. The sealed refusal is announced in words, the panel updates without a reload, the refused step is written nowhere, the next step saved after that lands in the key store |
| `tests/browser/flush-kill.playwright.mjs` | 315a2083 | 26 rows written with a flush every 5 writes; after SIGKILL and restart the image opened read-write, rows 1..21 present as a prefix with no holes, 5 rows lost |
| `tests/browser/recovery-faults.playwright.mjs` | 0ec62a4 | four fault rows, each in a fresh profile (see below) |
| `tests/browser/kill-restart.playwright.mjs` | 64f8caf8 | 20 repeats, 20 reopened cleanly at schema 1, loss window 0 to 22 records, worst 22, one run lost nothing |
| retention by size | c96e11f6 | the size line, the protected way-back copy, recorded removals |

## The kill points

The sweep kills the whole browser process tree at a random offset inside the writing window, then relaunches on the same
profile. A fresh profile and a fresh offset for every repeat; the offset of each run is logged by the probe so a run that
found something can be replayed by pinning it, and is not reproduced here.

- **After a commit / between two transactions:** killed, 20 repeats (`FORGE_KILL_REPEATS` lowers it for a spot check).
  Every reopen asserts three things: the schema version is the one this build knows, every record present verifies its own
  length and checksum (no torn record), and the records are a prefix 1..k with no gap and none past what was attempted.
- **Inside the flush window:** killed, one run per invocation, with the timer set to 60 s so only the write trigger can
  flush inside the window. The probe asserts the image opens, the rows are a prefix, none is past what was written, and at
  least one flush landed; it prints the loss window rather than hiding it.
- **Inside a migration's steps:** killed, with the design's larger fixture. The build's own schema has one step, so
  `tests/browser/migration-kill.playwright.mjs` hands the real runner a synthetic migration of four steps over 20,000 rows,
  each step rewriting every row and appending a marker, the version recorded last inside the same transaction. The migration
  is started on a timer, so the kill lands inside it rather than after it. Measured here: 20 runs at the fixture's flush
  trigger of 2 writes gave 20 reopens, 13 at the final version, 7 at the old one, 0 at an intermediate version and 0 with a
  half-applied step; 5 runs at the store's default trigger of 20 gave 1 new, 4 old, 0 partial. The positive control
  (`FORGE_MIG_CONTROL=half`, a step applied to half the rows and flushed) makes the assertion fire, so the check is live.
  An intermediate version is not expected and was not seen: the runner's loop never yields, so no flush lands between two
  steps. Stated plainly: the step is protected by the whole-image flush as much as by the transaction, and this probe cannot
  separate the two.
- **The fault matrix, for what a process kill cannot reach deterministically:** four rows in a fresh profile each. A wasm
  asset that cannot be loaded refuses the open with the named `engine-not-loaded`. A wasm payload the engine cannot start
  on refused with a raw `CompileError` and no code when first measured, which is the defect that row found; the engine's
  start is now wrapped, so it carries the same name. OPFS absent and OPFS throwing are both supported answers: the open
  succeeds read-write on the IndexedDB backend and the write survives a reload. A quota error on the store is
  `storage-too-small` and a torn image refuses to return half of one (`tests/persistence/storage-quota.test.js`).

## The loss window, stated

A write is durable once a flush completes. A flush happens on a write-count trigger, on a timer, and when the page hides.
So a hard kill loses everything written since the last completed flush: up to the write-trigger count of writes at the
fixture's rate (5 in the flush probe), plus the flush in progress while the tab was visible. In the flush run that was 5 of
26 rows. The sweep's 0-to-22 records is the same window at a different write rate and a coarser flush trigger. No sentence
in the product claims per-transaction durability, and this report does not either.

## Retention, as decided

Backups are kept until a size line is crossed, not a count: 48 MiB (`BACKUP_LIMIT_BYTES`). The copy for the step the user is
about to take is never removed; an unreadable copy may go; every removal is recorded and shown, so nothing is deleted
silently. A backup measures roughly 1.31x the project size, measured once and quoted as an estimate. The message shown when
a save is refused because storage is full is unchanged.

## The migrated path is consent-gated

On the user's own machine the migration may never run: he can decline it, and then the app runs on its V5 path with no P8
feature reachable. So the phase's evidence for the migrated path is the test suite (first-open tests and the clean-extract
gate), and this report says exactly that rather than implying his device exercised it.

## Not covered, named

- **Reload freshness on a real host.** The local probe shows a reload delivers the current files only when the host does
  not cache them, and this repo sets no cache headers of its own. Until the real host is known, no sentence in the product
  tells anyone to reload. This cannot be closed from the test box.
- **Windows.** Deferred by the user (EXCEPTION-001). No P8 behaviour is tested on Windows, and nothing here claims it is.
- **A real SQLite file and an OS sandbox.** Both wait for a desktop shell (P9).
- **Every browser number here is Linux Chrome on the test box, not the user's laptop.** The scheduler, the disk and the
  antivirus on his machine are not in any of these runs.

## Carries that cross the phase boundary

- The fold refuses unless `meta.migration.state` is `complete`; a future change that relaxes this reopens the "declined
  store receives fold records" hole.
- Integrity once a step was saved after the move, and the acknowledgement covering step ids rather than their content, stay
  as recorded limits (end of `docs/P9_SWITCH_DESIGN.md`).
- The generated bundles are not hand-committed; the rebuild workflow rebuilds, gates and only then pushes.
