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
| P7 | local model runtime, tool runtime, egress, approvals | closed through slice 10(d) and the post-10 ideas 2, 3, 4 | the approval floor is live only with `forge.toolruntime.enforce` on; a pre-install `Forge.tools.run` reference and a tool that ignores the configured fetch are known boundaries (IDEA-4 section 10) |
| **P8** | **persistence and recovery** | **design accepted, no code** - slice 1 accepted at 692c013 (r4 design, ADR-P8-02..07 accepted, ADR-P8-01 blocked), no code, and the engine choice is with the user | the whole phase: slices 2-8 of the design |
| **P9** | **Windows productization** | **NOT STARTED** - deferred by the user to the end | the whole phase |
| **P10** | **qualification and stable release** | **NOT STARTED** - after P0-P9 by the spec's own order | the whole phase |

Stale line, named so nobody is misled by it: `docs/IMPLEMENTATION_STATUS.md` still titles P4 "broker wiring NOT done". That
describes slice 4; slices 5 and 6 built the broker wrapper and closed the bypasses, and the P4 CLOSED section later in the
same document governs. Nothing in this list treats that header as current.

## P8 - Persistence and recovery (the next unbuilt phase)

Design state: **slice 1 accepted** at commit 692c013, tag `p8-design-r3`: `docs/P8_DESIGN.md` (now r4 with the acceptance
conditions written in), ADR-P8-02..07 ACCEPTED, and ADR-P8-01 BLOCKED on the user's engine answer (IndexedDB as proposed, or a
wasm SQLite file over OPFS). Four conditions travel into later slices: access shape per key (slice 3), the importer's identity
and a bounded `not-state` (slice 3), the fold's dual-write closed against asymmetric failure (slice 6), and the declined
migration state (slice 4). The measured key inventory is `docs/P8_V5_KEYS.md`: 58 literals in scope, 9 of them not keys, 49 key
entries = 44 single keys + 5 prefix families, 19 keys reached through an accessor with a literal, 18 entries carried by the
import and 3 of those dual-written. The shipped first open is designed as: verified backup, then the migration's preview
summary, then one confirmation, then the run with a rollback on failure. No P8 code exists yet.

What the spec asks for, in its own items: SQLite migrations, repositories and transactions; an idempotent migration of V5
settings, brains, skills, templates and state; an event journal, an artifact store and checkpoint manifests; backup and
restore, a migration preview and a rollback strategy; kill/restart tests at every critical point with no lost state. The
phase's exit is "reliable recovery with V5 data intact".

What exists to build on, verified in this tree:
- `packages/planning/journal.js` - an append-only hash-chained journal over injected storage, with torn-tail repair and
  replay. It is the journal the spec asks for, one phase early, and it is pure.
- `packages/snapshots/idb.js` + `packages/snapshots/store.js` - a real IndexedDB adapter with transactions, quota-abort
  handling, and a per-step snapshot store. The browser has no SQLite; this is the storage engine the product can actually
  ship, and the spec's SQLite wording is met in the only way a page can meet it (the desktop shell in P9 is where a real
  SQLite file becomes possible).
- `core/forge-storage.js` - V5's own storage, sanitisation and memory-only key vault, untouched and preserved.
- `docs/V5_FEATURE_INVENTORY.md` lists the storage keys that a migration has to carry.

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

1. **P8**, one slice at a time: design and ADRs first, then repositories over the existing IndexedDB adapter for one real
   store, then the event journal and artifact store wiring, then backup/restore with a migration preview and rollback, then
   the kill/restart tests. Each slice gets its own gate and independent review, as P4-P7 did.
2. **P9** stays last, because the user tests Windows at the end and because it depends on a desktop shell decision.
3. **P10** after P8 and P9, with its benchmark and soak claims made only where the evidence can be produced.
4. The register pass (panel strings to Fusha, Arabic tool labels, `project.write` staying Latin) is queued as its own
   strings-only slice and touches no behaviour.

## Not in scope, and not to be built without a decision

- The provider registry (post-10 item 1): unplanned; it needs Mahmoud's explicit approval before anything is built.
- Project upload, backup to any external service, releases and publication (post-10 item 5): excluded by his spec.
- Any spend, any cloud inference, any cloud fallback.
