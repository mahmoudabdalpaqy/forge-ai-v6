# Quality model (P6, slice 1)

What P6 treats as a false success, and what defends each one TODAY. Slice 1 ships only the pure model in
`packages/quality/index.js` (closed states, a counts judge, CheckSpec / CheckResult / Evidence Pack validators). It runs no
command and checks no project. Nothing here is a claim about a real run yet.

## Status vocabulary for a row (checked by tests/quality/quality-model-doc.test.js through scripts/threat-gate.mjs)
- `Test: "..."` an exact substring of a real test title under `tests/` (any directory `npm test` runs). A quoted name without the marker counts for nothing.
- `CANNOT DEFEND` the id is in the explicit set in `scripts/threat-gate.mjs` (one reason per id, in code). Free text does not downgrade a row.
- `PLANNED slice N` the id is in the explicit planned set with the same slice. A planned row has NO defence yet. The phase cannot close while any id is planned (slice 7 asserts the set is empty).

## States (closed; adding one is an ADR change)
pass, fail, error, not-run, inconclusive. error = the command STARTED and failed; not-run = NOTHING started. Warnings are findings, never a state. Full table: docs/P6_DESIGN.md.

## Counted unit per kind (slice 1 review r1, B1)
Every kind reports counts {total, passed, failed, skipped, unit} in ONE published unit, so a single judge covers all nine kinds and an adapter cannot invent its own. `counts.unit` must equal the table value (validated). Zero units examined is inconclusive for every kind (the Q1 shape), whatever the exit code. An exit-only tool is exactly one unit, passed on exit 0, failed on nonzero; a build that reports errors FAILED, it is not an `error`.
| kind | unit |
| --- | --- |
| test | executed test |
| typecheck | tsconfig project checked |
| lint | file linted |
| build | build invocation (exactly one) |
| e2e | scenario executed |
| click-test | control exercised |
| secret-scan | rule evaluated (a rule with hits counts as failed) |
| dependency | manifest examined |
| static-gate | gate rule evaluated |
The table lives in `packages/quality/index.js` (`UNITS`) and a test requires a unit for every kind and none extra.

## Evidence Pack shape (review r1, B5)
Version 1 requires V6 section 13 now: request, spec and plan version, model profile, changed files, diff summary, commands (argv, cwd, env allowlist, exit code), redacted logs, artifacts, findings, open risks, manual steps, plus the design additions (tree hash, project type with evidence, gaps, outside-tree reads, waivers, toolchains, P5 gate flags, decision, unverified). Internal consistency is checked (a started result has a command; a pass decision needs a ran gate, a verified run and at least one result). Slice 1 validates SHAPE only; the gate that judges the verdict is slice 6.

## Path guard limit (review r1, B2)
The Q4 cwd-inside-root check compares normalised paths (separators, `.`, `..`, Windows case and drive). It is string logic and does not see symlinks or junctions; the real-path check belongs to the adapter and the helper's own path rules (slice 2). Windows paths are accepted by the model; Windows behaviour is not tested (deferred by the user's WhatsApp of 2026-12-01 07:49:27).

## False-success rows
- Q1 zero-evidence pass: exit 0 but no test executed. Defended at the JUDGE only (zero parsed tests is inconclusive). Limit: counting executed tests from the TAP nesting (node prints the same summary for an empty file and a real one) is the parser's job, slice 2, and is not yet built. Test: "Q1 zero-evidence: exit 0 with zero executed tests is inconclusive"
- Q2 hidden skip: skipped or todo counted as passes. Test: "Q2 hidden skip: all-skipped or all-todo is inconclusive"
- Q3 stale evidence: a check passed on an earlier tree, or a runner cache replayed a result. PLANNED slice 6, tree hash compared in the gate.
- Q4 wrong target: the command ran in a different cwd, project or script than the plan named. PLANNED slice 2, the adapter refuses a cwd outside the tree. Only the spec SHAPE (resolved root and cwd, cwd inside root) exists today.
- Q5 truncated or lost output: judged inconclusive unless the verdict lines survived. Defended at the JUDGE only; the capture limits and the flag come from the runner adapter (slice 2). Test: "Q5 truncated output: an unwhole verdict is inconclusive"
- Q6 missing tool reported as pass or dropped. PLANNED slice 2, the adapter reports not-run with cause tool-missing. The not-run/error split is validated today.
- Q7 convention guess used as the only evidence for a required kind. PLANNED slice 6, a gate rule.
- Q8 flaky pass: the `repeatRuns` knob, default off. PLANNED slice 6.
- Q9 forged evidence: page code, or hostile project code running in the page, can write a passing result, edit a saved pack, or make the gate return pass. CANNOT DEFEND in-page. Same actor as P5 T1, different asset. The pack hash is computed by the same code, so it is tamper-evident against accidents only.
- Q10 waived without a record, including an agent-written waiver. PLANNED slice 6, helper approval endpoint only.
- Q11 regression of V5: a migration removes or changes a V5 function and nothing fails. PLANNED slice 7, the V5 manifest.
- Q12 vacuous plan: no recognised type means no required kinds, and "every required kind passed" is satisfied by nothing. PLANNED slice 3. The pack shape already requires the detected type with its evidence.
- Q13 gate not invoked: a run finishes with no gate verdict (V5 gate off, "Apply anyway"). PLANNED slice 6. The pack shape already requires gate ran or not-run with a reason.
- Q14 exit/parse disagreement: exit code and counts must agree. Test: "Q14 exit/parse disagreement: exit 0 with failures"

## What slice 1 proves, and does not
Proves: the vocabulary is closed; a hand-written `pass` that the counts do not support is rejected; zero, all-skipped, truncated and disagreeing results never judge as pass; the document gate fails on a phantom test name, a self-declared cannot-defend row, a planned row that cites a test, and ids missing in either direction.
Does not prove: anything about a real project, a real command's output, parsing, the gate, waivers, the pack on disk, or any V5 behaviour. No P6 row is DEFENDED end to end yet; Q1 and Q5 are defended at the judge only.
