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
