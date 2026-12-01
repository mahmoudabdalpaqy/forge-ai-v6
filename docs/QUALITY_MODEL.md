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
- Q1 zero-evidence pass: exit 0 but no test executed. Defended at the judge AND, for node --test, go test -json, python unittest, eslint and the exit-only kinds, in the parsers (slice 2, proven against real output: node prints "# tests 1 | # pass 1" for an empty file and the parser counts it as nothing). Limit: pytest, cargo and dotnet parsers are UNVERIFIED-AGAINST-REAL-TOOL and can never produce a pass. Test: "Q1 zero-evidence: exit 0 with zero executed tests is inconclusive" Test: "Q1 node --test: a file that registers no test is counted as NOTHING"
- Q2 hidden skip: skipped or todo counted as passes. Test: "Q2 hidden skip: all-skipped or all-todo is inconclusive"
- Q3 stale evidence: a check passed on an earlier tree, or a runner cache replayed a result. Defended when the gate is invoked (slice 6): the pack carries the tree hash of the materialised tree (path + content hash of every file, node_modules and .git outside), the gate compares it with the hash computed NOW and fails on a difference or when the current hash is unavailable. Limit: the caller computes the current hash; a caller that passes the pack's own hash defeats it, and in-page code can do that (Q9). Test: "Q3 stale evidence: the tree hash changes with any file and a pack for an earlier tree fails the gate"
- Q4 wrong target: the command ran in a different cwd, project or script than the plan named. runCheck validates the spec first and refuses an out-of-tree cwd or a degenerate root before anything starts. Limit: string-level path logic, symlinks are not seen (the helper's own path rules own the real-path check). Test: "Q4: a spec whose cwd leaves the tree, or whose root is degenerate, is refused"
- Q5 truncated or lost output: judged inconclusive unless the verdict lines survived. Judge rule plus the runner path: the V5 helper keeps only the HEAD of 200 KB and merges stdout and stderr, so a cut loses the summary and reads as inconclusive. Limit: the helper's own flag is trusted. Test: "Q5 truncated output: an unwhole verdict is inconclusive" Test: "Q5: truncated output is inconclusive unless the verdict survived"
- Q6 missing tool reported as pass or dropped: not-run with cause tool-missing (ENOENT, EACCES, a shell exit 127), proven with a real missing program. Limit: a tool that exists but fails for another reason reads as an error. Test: "not-run vs error: a gap, a policy refusal, estop, a missing tool" Test: "LIVE missing tool"
- Q7 convention guess used as the only evidence for a required kind. Defended when the gate is invoked (slice 6): a required kind whose passing results are all `source: convention` is incomplete unless a valid waiver covers them; one declared pass in the kind is enough. Slice 2 records `source: convention` on every spec and result and the resolver never lets a convention beat a declared command. Test: "Q7 convention evidence alone cannot satisfy a required kind; only a valid waiver lifts the block and the label says so"
- Q8 flaky pass: the `repeatRuns` knob, default off (slice 6): with it on, the same check runs n times (at most 10) and differing states read inconclusive. Limit: off by default, so the default path makes no flake claim, and n equal runs are not a proof of no flakiness (the result says so). Test: "Q8 flaky pass: repeatRuns is off by default; with it on, differing states read inconclusive"
- Q9 forged evidence: page code, or hostile project code running in the page, can write a passing result, edit a saved pack, or make the gate return pass. CANNOT DEFEND in-page. Same actor as P5 T1, different asset. The pack hash is computed by the same code, so it is tamper-evident against accidents only.
- Q10 waived without a record, including an agent-written waiver. Defended when the gate is invoked (slice 6): a waiver is accepted only when an injected helper approval channel confirms it; with no channel NO waiver is accepted (not an in-page confirmation). It is bound to one check id, the tree hash and an expiry (at most 7 days by default), needs actor and reason, is refused when the actor is an agent, and any refused waiver in the pack fails the gate. A waiver never changes a result to pass. Limit: the helper endpoint itself is verified only on the user's device (the page-side half is proven here against an injected stub, as in P5), and page code can forge a pack in the same context (Q9). Test: "Q10 waivers: no helper channel, an agent author, the wrong tree, expiry, an unknown check, a forged channel and a long life are all refused, and a refused waiver fails the gate"
- Q11 regression of V5: a migration removes or changes a V5 function and nothing fails. PLANNED slice 7, the V5 manifest.
- Q12 vacuous plan: no recognised type means no required kinds, and "every required kind passed" is satisfied by nothing. Defended in slice 3: an unknown type or an empty required set makes the plan `incomplete` with the reason, and a required kind without a command is an explicit no-command-detected gap. Limit: this is rule-based. A project whose manifests mislead the rule (a package.json that is really a service, a vendored manifest outside node_modules) is typed by its manifests; the plan does not read the code, and says what it does not cover. Test: "Q12 vacuous plan: an unknown type, or an empty required set, is incomplete" Test: "a required kind with no command is an explicit no-command-detected gap"
- Q13 gate not invoked: a run finishes with no gate verdict (V5 gate off, "Apply anyway"). Defended in the pure rules (slice 6): a pack whose gate is not-run is `incomplete` and labelled unverified, the V5 gate maps to a result (off = not-run with cause gate-not-invoked), and "Apply anyway" requires a reason and records an unverified write unless a helper-confirmed approval makes it a waiver. Limit: app9's own button and `forge.gate` read are NOT rewired in this slice (V5 behaviour is unchanged); the rules exist as pure functions and are not yet called from app9. Test: "Q13 gate not invoked: a not-run gate and forge.gate off are unverified; the V5 gate outcome is one input" Test: "\"Apply anyway\": a reason is required; without a helper-confirmed approval it is an unverified write, not a waiver"
- Q14 exit/parse disagreement: exit code and counts must agree. Test: "Q14 exit/parse disagreement: exit 0 with failures"

## Slice 2: what the resolver, adapters and runner prove, and do not
- Resolver (`resolver.js`): every candidate per name is kept; declared beats convention in either file order; ties are listed and the plan asks. detect.js is not used or edited.
- Parsers (`parsers.js`) proven against REAL output recorded on this builder (`tests/quality/fixtures/real-output.json`, regenerated by `fixtures/generate.mjs`, versions recorded there): node --test TAP, go test -json, python3 unittest, tsc, eslint json, make/gcc/cmake exit codes. Live tests also run the real tools through the real runner shape and skip visibly when a tool is absent.
- UNVERIFIED-AGAINST-REAL-TOOL: pytest, cargo test and dotnet test parsers were written from documented output; their fixtures are hand-written, not real. A pass from them is capped to inconclusive (`cap: unverified-parser`). mvn, dotnet build and cargo build are exit-only and were never run here. javac has no adapter.
- Runner contract: `runCheck(spec, {run, hashFile})`; production passes `createHelperRunner(Forge.helper)` so every command goes through `Forge.helper.run`. Against a stub helper only: the real helper is not driven by these tests.
- A build pass is exit-code only unless the spec declares artifacts; then it is tied to their hashes, and a missing artifact is inconclusive. An artifact that existed before the run and did not change is not proof this run produced it.
- A node/go/python/tsc/eslint pass is a pass of that command on that tree, not proof the project works. An unrecognised script is run and judged inconclusive.
- Windows paths are modelled; nothing is tested on Windows (deferred).

## What slice 1 proves, and does not
Proves: the vocabulary is closed; a hand-written `pass` that the counts do not support is rejected; zero, all-skipped, truncated and disagreeing results never judge as pass; the document gate fails on a phantom test name, a self-declared cannot-defend row, a planned row that cites a test, and ids missing in either direction.
Does not prove: anything about a real project, a real command's output, parsing, the gate, waivers, the pack on disk, or any V5 behaviour. No P6 row is DEFENDED end to end yet; Q1 and Q5 are defended at the judge only.

## Known ceiling: large TAP suites
The V5 helper keeps only the first 200 KB of merged output and P6 does not modify it. At about 161 bytes per minimal TAP test (measured by the scale test in `tests/quality/run-check.test.js`; heavier output means fewer), a suite beyond roughly 850 to 1,270 tests loses its summary and is always inconclusive. The reason says the cap was hit. There is no tail window.

## Slice 3: project type and Test Plan
`packages/quality/project-type.js` is its own rule (web-app, node-library, python-project, go-module, c-cpp-build, `multi`, `unknown`), returning evidence for each answer. `packages/quality/plan.js` maps type to REQUIRED kinds from a policy table (`REQUIRED_KINDS`), adds typecheck when a tsconfig exists, plans lint and typecheck as optional when a command exists, and lists gaps and `notCovered`. A promoted convention becomes declared only if the promotion matches project, exact command text, manifest path and hash, and has not expired (`promotion-invalid` finding otherwise). The plan hands the TAP parser a discovered test-file list per spec; the parser distrusts a list that matches none of its entries (finding `test-files-list-mismatch`). Not claimed: the table says nothing about test quality, an `ask` gap is surfaced but no user prompt exists yet, and the real helper does not yet run these plans (slice 6 wires the gate).

## Slice 4: browser scenarios and the click-test wrapper
Proven: the scenario runner with a scripted adapter (missing artifact, redaction before storage, failures, errors, closing), and LIVE against headless Chrome through playwright-core in the Node harness (a real click changes the page, a real 404 and a real uncaught page error are observed, a missing selector fails). Not proven and not claimed: any browser run from inside the app (no path exists, see ADR-P6-04), Windows and macOS browsers, screenshots free of secrets (not redacted), visual correctness (a screenshot is evidence a human can read, not a verdict), and what the V5 click test does in a real page (it is wrapped, and its output shape is proven against the V5 runtime only).

## Slice 5: secret, dependency and static checks
Each is a pure function with a CheckResult mapper (kinds secret-scan, dependency, static-gate) and units as published. Proven: values never appear in scan output, real line numbers through a PEM block, secret files found by name, the fixture policy and its allowlist rules, vendored directories ignored, lockfile consistency, unpinned and wildcard dependencies, the advisory-list path and the no-database wording, the risk patterns, and the Node read path on a real tree with a symlink out of the root. Not claimed: that a clean scan means no secrets, that a clean dependency check means no vulnerabilities, that a clean static check means safe code, or any coverage of ecosystems other than npm and pip requirements.
