# ADR-P6-06: evidence pack, waiver, quality gate, app9 preservation, repeatability
Status: DRAFT r2 - proposed (revised after two design reviews)
Phase: P6 (Quality Engine)
Supersedes: none

## Context
A run needs a result built on actual, repeatable evidence. V6 section 13 defines what a delivery evidence pack contains. V5 has a shipped gate (app9.js) that can be switched off and applied anyway without a record. A self-grantable waiver would turn Q10 into paperwork.

## Decision
The pack carries: request and spec version, plan version, model profile, changed files, diff summary, commands (command line, cwd, environment allowlist), exit codes, redacted logs, counts, artifact hashes, findings, open risks, manual steps, detected project type with evidence, Test Plan gaps, tree hash, toolchain versions, whether the P5 gates were on, `gate: ran | not-run(reason)`, and the decision. Time is injected. Storage: browser storage with a per-pack and total size cap, oldest completed pack dropped first, open runs never dropped; repo-level evidence under docs/TEST_EVIDENCE/P6/, written by scripts. All captured output passes the P2 redaction patterns before persistence, with the redaction version recorded. A waiver is a user action through a channel page code cannot drive (the P5 approval rule), bound to one check id, the tree hash and an expiry, with reason and actor in the pack and the run label; an agent-written, wrong-tree or expired waiver fails the gate; a waiver never turns a result into pass. qualityGate(plan, pack, tree) returns pass only when at least one required kind exists, every required kind is pass or validly waived, the pack tree hash equals the current tree hash, no required result is inconclusive, not-run or error, no required kind rests on convention evidence alone, and the pack says gate ran; otherwise fail or incomplete with reasons. A run is `verified` only on gate pass and `unverified` when it completes without a verdict. app9's gate is preserved unchanged; its outcome is one input to the pack, and `forge.gate==='off'` and "Apply anyway" keep working but write an `unverified` record with a reason prompt. Repeatability: the same tree and environment against recorded runners give the same verdict and output hashes (a named test); unremovable nondeterminism is listed. docs/TEST_STRATEGY.md is written in slice 1 and owned by P6.

## Consequences
- Stale, truncated, zero-evidence, vacuous and unwaived results cannot read as pass when the gate is invoked.
- Gate and pack are computed in-page: forgeable by hostile project code (Q9, P5 T1).

## r2 additions
- A run checks one materialised tree (run directory, cleanup owner, hash scope; node_modules and global toolchains outside the hash).
- The waiver and promotion channel is the desktop helper approval endpoint; without a paired helper they are unavailable and the run stays unverified.
- The gate's no-inconclusive/not-run/error clause is waived per kind by a valid waiver.
- "Apply anyway" is the V5 instance of the waiver (reason required, recorded, tree-bound; a waiver only via the helper endpoint, else an unverified write with the reason). `forge.gate==='off'` records gate not-run.
- User-initiated export of manifest, artifacts and hashes. One real end-to-end re-run proves repeatability.

## Slice 6 as built (builder's calls, not the user's words)
- Modules (additive, `packages/quality/`): `tree.js` (tree hash), `waiver.js`, `gate.js` (`qualityGate`, `extendPlan`, `v5GateToResult`, `applyAnywayRecord`, `runWithRepeats`), `pack.js` (`buildPack`, `createPackStore`, `exportPack`); `scripts/p6-evidence.mjs` writes repo-level packs to `docs/TEST_EVIDENCE/P6/`.
- The three slice-5 kinds are required by rule through `extendPlan` (secret scan always; dependency when a package.json or requirements.txt exists outside vendored paths; static patterns when a covered source file exists), each with a required check id, so a V5 gate pass cannot stand in for the static scan. Slice 3's `buildTestPlan` is unchanged.
- The gate never trusts the pack's own tree hash: the caller passes the current one, and an unavailable one fails. Any waiver in the pack that does not validate fails the gate. A valid waiver lifts only the blocking of its own check id; the result keeps its state and the label reads `verified (waived: ...)`.
- With no injected helper approval channel no waiver is accepted. The helper endpoint itself is verified on the user's device, not here.
- Pack storage is proven against an injected key-value adapter; an IndexedDB adapter is NOT written or proven (no browser path in this phase). Refusals, not truncation, at the per-pack cap; oldest completed pack dropped first; open runs never dropped.
- Redaction: output, argv and findings are redacted before hashing and storage; the log hash covers the redacted text. A final per-value check with the shipped P2 redactor refuses a pack that still holds a secret-shaped value (bare 64-hex digests are skipped, a stated gap). The redactor has no version number, so the pack records a label that says so.
- Artifacts without a stored path are refused (the writer from slice 4 is required).
- Not done in slice 6: app9's gate button and the `forge.gate` read are not rewired (V5 unchanged); no UI for the Quality and Delivery screen; no in-app caller of the pack builder.

## Slice 6, review round 1 (p6-slice6-r1)
Two findings were reproduced and fixed at the root, plus one minor. Each fix has a named test that fails on the old code (mutation-checked one guard at a time).
- B1 (required): the expiry and max-lifetime checks were silently switched off when the clock was absent, so `validateWaiver` and `qualityGate` ran with no `now`. Both now refuse a non-finite clock: the waiver answers "no clock value: the expiry cannot be checked", and the gate fails with the same reason even for a pack holding no waiver. The clock is a required input, never an optional one.
- B2 (required): `buildPack` accepted a plan straight out of `buildTestPlan` (`requiredIds: []`), so a pack holding a failing secret scan could still read verified. `buildPack` now records a problem for a plan with no required check ids ("apply extendPlan first"), and `qualityGate` fails the same plan on its own, so neither entry point depends on the other.
- N2: `applyAnywayRecord` threw instead of answering when `now` was missing; it now refuses the record.
- N3: a test now covers two results sharing one check id (the gate refuses the pack).
- Not changed: N1 (`agentActors` is caller-supplied and its default fails open), N4 (the bare 64-hex redaction gap), and the two guards that needed no action. N1 and the rest are on the slice-7 carry list.
- The reviewer agrees app9's wiring stays out of slice 6.
