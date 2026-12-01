# Implementation Status (V6 section 25 record)

- Current Phase: P0
- Phase Status: PASSED WITH RECORDED EXCEPTION (EXCEPTION-001: Windows validation deferred by the user to final qualification; not tested, not passed)
- Current Commit: HEAD after round-3/round-4 fixes (local git, master — LOCAL ONLY, no remote/push per no-upload rule)
- Architecture decisions: docs/DECISIONS/ADR-001..008.md (accepted decisions; where each is implemented vs still debt is stated per ADR)
- P0 phase report (spec section 25 fields, verdict PENDING): docs/TEST_EVIDENCE/P0/PHASE-REPORT.md
- Completed Tasks (evidence in docs/BASELINE.md, docs/TEST_EVIDENCE/P0/):
  - Baseline pin: pristine V5 extract + SHA-256 (10ed4f66...)
  - D1 package fix (esbuild range) + package-lock.json; npm ci reproducible
  - D2 real lint: tsc checkJs + eslint espree/load-order gates, reviewer-triaged twice, zero runtime defects confirmed in inspected subset (full-source review pending), all remaining findings categorized (tsc 93 typing/rebind, eslint 6 forward-ref/rebind) — documented, gates block new
  - D3 cross-platform clean script (verified)
  - Local CI: 6 steps PASS — clean-install, syntax (74 files), lint (93 tsc / 6 eslint baselined, 0 new), unit-tests 158/158, build (vite toolchain + classic-script copy), check:dist (49/49 html refs + runtime local deps present, relative paths) (ci-run.txt)
  - Build artifact: dist is a complete static artifact (index.html + 48 classic scripts + style.css + vendor/jszip); verified by a headless-Chrome smoke from dist (file://): UI renders with CSS (3 sheets), 274 elements, key ids present, 0 script errors, 0 unhandled rejections; only expected error = vendor/monaco/vs/loader.js (Monaco excluded from this package -> editor falls back to textarea, no crash). STATIC check + headless runs with Chrome DNS blocking (--host-resolver-rules MAP * ~NOTFOUND; 0 remote requests OBSERVED - DNS rules are not full isolation, no-egress unproven), not a full browser compatibility matrix. LABEL: the artifact is a V5 BASELINE DIAGNOSTIC - the V5 startup modal still advertises cloud provider keys/CDN fallbacks; that is preserved V5 behavior (ADR-005), NOT V6 local-only readiness (cloud KINDS removal = P7)
  - docs/V5_FEATURE_INVENTORY.md: 48-script load order, namespaces, storage keys, events, app*.js functional surface, 6-deep ask rebind chain, cloud/CDN findings
  - docs/MIGRATION_MAP.md: V5->V6 module mapping with phase ownership
  - Characterization tests: 27 added (bus/storage contracts, context/routing, state/gate, 5 lint-gate path regressions); suite 158/158
- Failed/Skipped Tests: none (158/158 pass; lint legacy findings cataloged, not skipped)
- Open Defects: no runtime defects confirmed in the reviewer-inspected subset; full-source review in progress (not proof none exist). Debt (phase-owned, MIGRATION_MAP): cloud KINDS removal P7, CDN/offline ADR-008 P1/P9, rebind chain P1, forward-refs P1, tsc typing gaps ride P1 migrations
- Decisions: D1 esbuild range; D2 lint gates (architecture-aware per reviewer); D3 clean.mjs
- Risks: Windows validation gate OPEN (scripts are node-based by design — cross-platform DESIGN, not Windows-verified compatibility; actual Windows run unproven; validation bundle prepared for the user); reviewer round-4 on the current snapshot pending; no local model on this box (P7 gate item, not P0)
- Next Atomic Task: P0 exit review — reviewer round-4 confirmation on the frozen snapshot, then user-visible baseline report, then V5.1 tag if gate passes
- Exit Gate: PASSED WITH RECORDED EXCEPTION - all P0 line items done with evidence and independently reviewed; Windows run DEFERRED BY USER until final qualification (docs/DECISIONS/EXCEPTION-001-windows-validation-deferred.md, user message 2026-12-01 07:49:27). Windows is NOT tested and NOT passed


## Phase P1 - IN_PROGRESS (not accepted)
- Done with evidence: P1-A packages/contracts; P1-B packages/core service registry/DI + typed state ownership; P1-C compatibility facade (installed on the real 48-script V5 runtime in tests/characterization/facade.test.js); P1-E architecture tests (contracts-boundaries, core-boundaries); docs/API_CONTRACTS.md with a doc-coverage test.
- Gates: npm test 209/209; syntax 117 files (auto-discovered, packages/ included); lint tsc 93/93 baselined, eslint 6/6 baselined, 0 new; eslint lints packages/** as strict ES modules (probe-verified).
- NOT done: P1-D full logging/correlation/cancellation is only at the facade boundary (cancellation does not interrupt in-flight V5 calls); the facade is NOT yet consumed by V5 UI code (no V5 call site migrated); UI/domain separation and typed-state adoption across V5 modules not started. Windows: DEFERRED BY USER (EXCEPTION-001), not tested.

## P1 review round 1 - findings fixed (not yet re-reviewed)
Independent review of 90bcb6b raised F1-F7. Each scenario is re-run by `node scripts/verify-p1-findings.mjs` (all PASS) and covered by a named test.
- F1 (High, scope leak): scopes are now VIEWS, not an ambient stack. `withScope/withCorrelation/withSignal` hand the callback a view bound to that scope; a child inherits the correlation id but never the signal. Tests: "scopes are views", "a root-view call still runs inside a cancelled scope", "child views inherit the correlation id but never the signal".
- F2 (High, ownership bypass): the facade `state` namespace is read-only (getSummary, getFiles). Writes exist only on `forge.v6.ownedState`, which checks ownership and is logged. Tests: "facade state namespace is read-only", "a write the facade owner does not own is refused and never reaches V5".
- F3 (Medium, boundary defeatable): `forge.v6` is non-writable AND non-configurable; replace and delete both throw. Test: "the boundary cannot be replaced or deleted once installed".
- F4 (Medium, doc drift): Project/Spec/Plan/Task rows corrected (Plan is `{id, specId, tasks}`), `dispatchBlockers(schema, env)` documented as risk-class-only with `validateToolArgs` required first, and the doc test now compares the DTO field lists against the factories. Test: "API_CONTRACTS.md DTO field lists match the factories".
- F5 (Low, id validation): `validateId` now runs on plan.id, plan.specId, task.id, task.planId.
- F6 (Low, evidence integrity): the fixture script list is DERIVED from index.html instead of hand-kept, so it loads 48 V5 scripts + the V6 bundle + loader (50). Test: "the fixture loads every script index.html loads".
- F7 (Scope, adoption): STATE_KEYS now lists all twelve real keys, the installed app declares an owner for every one, and one real V5 path is migrated - IDE file writes (`editor/editor-state.js` commitFilesMap) go through `forge.v6.ownedState`. Remaining direct `Forge.state.*` writers are NOT migrated: app.js (files), app4/app6 (mem), app9 (files), brain/brains-ui.js and brain/brain-manager.js (files).

## P1 integration (shipped path, not test-only)
- `scripts/build-v6-core.mjs` bundles `packages/core` into `core/forge-v6-core.bundle.js` (esbuild IIFE, generated; excluded from tsc/eslint as an artifact). This is what lets a plain `<script>` load the ESM core, including under file:// where module imports are blocked.
- `core/forge-v6-loader.js` installs `forge.v6` at startup with the twelve-key ownership table; it fails open for V5 (records `Forge.v6Error`), and `window.FORGE_V6_DISABLE = true` keeps the facade out entirely.
- `index.html` loads both after app16.js; `npm run build` copies them into dist (52 assets) and `check:dist` passes.
- Tests: tests/characterization/v6-integration.test.js (6 tests: startup install, bundle freshness, owner coverage, real IDE save through ownedState, denied write, kill switch).

## P1 gates after the fix round
- npm test: 223/223 pass. Syntax: 121 files. Lint: tsc 93/93 baselined, eslint 6/6 baselined, 0 new. Build + check:dist PASS.
- Still NOT done: P1-D is boundary-only (a cancelled scope does not interrupt an in-flight V5 call; logging is the in-memory call log plus an optional injected logger); adoption is 1 migrated V5 write path with 7 remaining direct `Forge.state.*` write sites; UI/domain separation not started. Windows: DEFERRED BY USER (EXCEPTION-001), not tested.

## P1 review round 2 - findings fixed (b22ee06 -> this commit)
- Finding 1 (busy key): `setBusy` is gated on `ui`, the key it actually writes (`state.ui.busy`), instead of a nonexistent `busy` key. It works for the declared `runtime` writer and is refused for others. Tests: "owned state: setBusy is gated on the ui key it actually writes", integration "the shipped shim writes busy and mem through the gated handles".
- Finding 2 (single owner): per-module owned handles via `facade.ownerFor(name)` (validated against the declared table, cached, `E_NOT_FOUND` for an undeclared name). The install-time owner must be declared. Proof of allow/deny per module: "per-module owned handles: each owner writes only the keys it may write" and verify scenario F9.
- Finding 3 (site count): corrected. Direct `Forge.state.set*/replaceFiles` write sites were 10 (12 lines) across 6 files, not 7. All 10 now go through `Forge.v6write`; zero remain outside the `app.js` setter definition and the documented `editor-state` fallback, and `tests/architecture/state-write-path.test.js` keeps it that way. Migrated sites: app2.js (busy), app3.js (busy), app4.js x2 (mem), app6.js (mem), app9.js x2 (files), brain/brains-ui.js (files), brain/brain-manager.js x3 (files).
- Still ungated, listed rather than counted away: 19 direct property assignments across 8 files. They bypass the shim because the store has no setter for those fields. Each is carried forward as P1 follow-through with an owner and a migration step:
  | Site | Field | Owner | Migration step |
  |---|---|---|---|
  | app12.js:6,7 | modelStats | models | add `setModelStats` to the store, route via `Forge.v6write('models','setModelStats',...)` |
  | app4.js:3 | mem | memory | route via the existing `setMem` shim call (the assignment is a seed mirror) |
  | app5.js:4,18 | run | runs | add `setRun`, route via v6write |
  | app7.js:4 | queue | queue | add `setQueue`, route via v6write |
  | app9.js:6,9 | checkpoints | checkpoints | add `setCheckpoints`, route via v6write |
  | app9.js:56,60 | heldPatch | patches | add `setHeldPatch`, route via v6write |
  | editor/diagnostics.js (ide.diagnostics) | ide | ide | add `setDiagnostics` on the IDE handle, route via v6write |
  | editor/editor-state.js:203,235,392,430,494,718,737 | ui.activeFile | ui | add `setActiveFile`, route via v6write |
  | editor/editor-state.js:777 | ide | ide | add `setIde`, route via v6write |
  Not in that list: the `app.js` mirrors/definitions of the store (allowed by the guard) and the documented `editor-state` fallback used when the facade is absent.
- The guard (`tests/architecture/state-write-path.test.js` + `scripts/state-write-scan.mjs`) is a CONVENTION CHECK, not a proof: it sees property writes, setter calls, namespace aliasing and bracket access, and cannot see a dynamic access built from strings at runtime. New write-shaped references fail the suite; a fixed one fails too, so the baseline and this table move together.
- Windows: DEFERRED BY USER (EXCEPTION-001), not tested.

## Ownership model, stated precisely
State ownership is an OWNER per key plus a WRITERS ALLOWLIST: each of the twelve keys has one primary owner, and a key may name extra modules allowed to write it (`files`: editor, patches, brain; `ui`: ui, runtime). A module on neither list is refused with `E_POLICY_DENIED`, and an undeclared owner name cannot even get a handle (`E_NOT_FOUND`). This is what the shipped app installs; it is not one module owning everything.

## P1 acceptance framing (as reviewed)
P1 is offered as, in the reviewed wording: contracts + DI + compatibility facade + ownership with setter-mediated writes migrated. It is NOT offered as "state adoption complete" (property assignments above) or full P1-D (cancellation is boundary-only, logging is the in-memory call log plus an optional injected logger).

## Phase P2 - CLOSED with narrowed wording (reviewer confirmed ee3c947; round-3 additions regression-tested). Best-effort redaction, not a guarantee. Windows: DEFERRED BY USER (EXCEPTION-001), not tested.
- Claim wording: Project Intelligence v1: policy-based discovery, line-based JS/TS and Python scanners, in-memory BM25 index with path/line/hash refs, hash-keyed incremental rebuild, best-effort pattern redaction (not a guarantee; prose and unrecognized secret forms can still be indexed). Not an AST, not FTS5, no embeddings. Natural-language retrieval is weak (reviewer fresh set top-5 7/12) (docs/PROJECT_INTELLIGENCE.md, measurement.json).
- Review round 1 (B1 redaction shapes, B2 line drift, B3 test glob, S1-S9, measurement honesty) fixed at root with end-to-end regressions in tests/project-intelligence/review-regressions.test.js.
- NOT done: FTS5, embeddings, C#/C++ parsers, file watchers, Python relative-import resolution, graph accuracy ground truth. Redaction cannot guarantee no secret. App10.js not rewired. Windows: DEFERRED BY USER (EXCEPTION-001), not tested.

## Phase P3 - IN_PROGRESS (slices 1-4 pure core + Plan-tab console done; review rounds 1-2 findings fixed; NOT accepted)
- Claim wording (use exactly): P3 core slices 1-4: pure planning library (DAG, event-sourced scheduler, hash-chained journal, resume, spec model). Library only, not wired to the app or UI, no persistence. The journal detects accidental corruption and casual edits, not rollback or forged chains. Scopes are literal paths and dir/** only. Cancel is cooperative. Windows untested.
- Done with evidence (docs/PLANNING.md): packages/planning (DAG + cycle detection + literal-path/dir** scopes, event-sourced scheduler with gating/locks/validated maxParallel/retry/cancel/conflict/stale, hash-chained run journal with torn-tail repair, checkpoint/resume with output and input hash checks, spec model with assumptions/clarifications/ADR/versions). 48 tests in tests/planning; crash -> resume -> continue -> reopen at every journal prefix on append-only and rewrite storage.
- Review round 1 (d995eb6, v6.3-p3-core): B1 torn tail made the run permanently unopenable, B2 scope lock missed real overlaps, B3 validatePlan threw / __proto__ id, S1 stale cascade conflicted with itself, S3 non-object journal line, S4 maxParallel unvalidated, S5 no cancelled terminal state, S6 markStale with running/failed dependants, S7 throwing hashOf, S8 journal without run-created, S9 canonical on non-JSON data, spec copy/freeze/blank-by/double-supersede/plan-version linkage, purity guard strengthened to an AST deny-list. All fixed at root with named regressions (docs/TEST_EVIDENCE/P3/review-round-1.md). The reviewer probes now report 0 failing prefixes and no self-conflict; two probe lines stop early because the library now refuses those inputs (maxParallel, canonical) - that is the fix, not a regression.
- Round 1 re-review (75c2413): B1-B3 and S1-S9 closed. R1 (a crash during the tail-repair append left two torn lines), R2 (complete() accepted output paths outside the task writes), R4 (a trailing blank line stayed in storage and corrupted after the next append), R5 (canonical silently encoded Map/Set/typed arrays/boxed values), R8 (the purity guard missed export-from) fixed with regressions; R3/R6/R7 stated in docs/PLANNING.md. Added wording: append-only storage must write each record atomically.
- Round 2 (75c2413 -> ed27f78, v6.3-p3-core-r2): R1 (a crash during the tail-repair append left two torn lines), R2 (complete() accepted output keys outside the task's write scopes and non-string hashes), R4 (a trailing blank line corrupted the journal after the next append), R5 (canonical encoded Map/Set/typed arrays/boxed values/regex), R8 (the purity guard missed export-from) fixed with named regressions; R3/R6/R7 and the purity deny-list gaps stated in docs/PLANNING.md. Details: docs/TEST_EVIDENCE/P3/review-round-2.md.
- UI slice (merged into master on top of ed27f78): a Plan-tab console over the P3 library - spec readiness and blockers, task drafts, plan, durable run timeline - in its own tab and bundle, with `window.FORGE_V6_DISABLE` as a kill switch and `Forge.v6PlanningError` for a fail-closed panel. Additive: no V5 file rewritten. 3 UI tests + a boundary test; screenshots reproduced from the real build by docs/TEST_EVIDENCE/P3/ui-shot.mjs (docs/TEST_EVIDENCE/P3/ui-slice.md).
- UI claim wording (use exactly): P3 UI slice: a console in the app's own Plan tab (a new tab, a new bundle, V5 markup and V5 state untouched, window.FORGE_V6_DISABLE = true keeps it out entirely). It is a manager, not an executor: nothing in it runs models, tools or files, and a person reports each started task done or failed. It keeps the project spec, task drafts and the run journal in localStorage under its own key (forge.v6.planning) when storage is usable, and in memory for the session when it is not. Scopes are literal paths and dir/** only. Cancel is cooperative. Windows untested.
- NOT done: the full Projects/Specs/Plans/Tasks product surface of V6 P3 item 7 (one console tab exists, it executes nothing), project-file persistence (P8), a real-process crash test, cancel interrupting in-flight work. Windows: DEFERRED BY USER (EXCEPTION-001), not tested and not passed (user WhatsApp 2026-12-01 07:49:27).

## Phase P4 - DESIGN ONLY (no code, nothing merged)
- docs/P4_DESIGN.md: scope from the V6 spec, what V5 already provides (contract, registry, permission guard, capability system, model gateway, manager, bounded workflow, reference brains, factory), what is genuinely missing (no content checksum for brains/skills, no single versioned handoff schema, no measured multi-role baseline, no enforced reviewer independence, no single Policy Broker point), the design, non-goals, test strategy and open questions.
- ADR-P4-01..06 (docs/DECISIONS/, all DRAFT - proposed): brain adapters not rewrites; versioned handoff schema; delegation through the Policy Broker; review independence; brain and skill checksums; multi-role measurement.
- Decisions recorded 2026-12-01 (product-scope calls on the user's standing instruction to keep moving, not his own words): stub harness now with every result labelled "harness only, quality NOT measured" and real local-model runs in the final qualification on his device; reviewer independence = different instance + fresh context with the limitation stated everywhere and no independent-endpoint claim; Arabic copy is not a P4 concern and P4 UI stays minimal.
- Status: DRAFT for review, decisions above folded in. No P4 code on top of unaccepted P3, and no P4 code merges before the design and ADRs are accepted. While the whole-P3 verdict is pending, only the ADRs are refined.
