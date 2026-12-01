# P6 - Quality Engine: design (DRAFT, no code)

Status: DRAFT for review. Nothing here is implemented. P5 is closed (tag p5-closed); no P6 code is merged before this
design and its ADRs are accepted. The product-scope decisions below are the builder's calls under the main agent's
instruction to keep moving through the phases; they are not the user's own words.

Scope from the V6 spec (P6, "Quality Engine"; phase exit: "every Run's result is built on actual, repeatable evidence"):
1. Adapters for lint / typecheck / build / test commands per toolchain.
2. A Test Plan by project type and detected languages.
3. A browser E2E adapter with artifact capture.
4. Local security / dependency / secret checks.
5. An evidence pack and quality gates that prevent false success.
6. A regression gate for V5 features after every migration.

## What already exists (this design builds on it, it does not replace it)
- P2 `packages/project-intelligence/detect.js`: languages, frameworks, package managers and `toolchain.commands`
  ({build,test,lint,dev,start,typecheck} from package.json scripts, plus conventions for go, cargo, maven, make), each
  with its evidence file. `source` says `scripts.<name>` (declared by the project) or `convention` (guessed from a
  manifest). That difference matters below.
- P3 `packages/planning`: plan DAG, hash-chained run journal, and a task that is reported done or failed by a caller.
  Nothing today checks that a "done" is backed by anything.
- P5: the helper path classifier, broker/trust/policy layers (off by default, tripwire, not a security boundary), the
  sandbox adapter stub. Every command P6 runs goes through `Forge.helper.run`, so P5's gates apply.
- `redact.js` (P2): secret-shape patterns used for redaction. A scanner can reuse the same patterns in detect mode.
- V5: the helper's `/toolchains` (installed tools), `tests/browser` and `tests/e2e` (Playwright scripts), the
  characterization suite and `docs/V5_FEATURE_INVENTORY.md` (a mechanical list, 77 lines, no test per feature).

## What is genuinely missing
- Nothing turns "the command exited 0" into a judged result. Exit 0 with zero tests collected, a skipped suite, a
  truncated log or a command-not-found wrapper all read as success today.
- No Test Plan: nothing says which kinds of check a given project should have, or says out loud which are missing.
- No artifact capture (screenshot, console log, DOM text) and no record of which tree a result belongs to.
- Secret checks exist only as redaction before indexing, not as a check that fails a run.
- The V5 feature inventory is prose. Nothing fails when a V5 function disappears during migration.

## False success: the threats this phase defends against (docs/QUALITY_MODEL.md, new in slice 1)
Each row will name its test, or stand in a cannot-defend list, with the same fixed `Test: "..."` marker the P5 gate uses.
- Q1 zero-evidence pass: exit 0 but no test ran (0 collected, empty suite, `--passWithNoTests`).
- Q2 hidden skip: skipped/todo/pending tests counted as passes.
- Q3 stale evidence: a check passed on an earlier tree; files changed since.
- Q4 wrong target: the command tested a different directory, project or script than the plan named.
- Q5 truncated or lost output: the output cap cut the part that held the failure; the log is not the whole story.
- Q6 missing tool: command not found / toolchain not installed reported as pass or silently dropped.
- Q7 convention guess: a command guessed from a manifest convention (not declared by the project) fails or passes for
  a reason unrelated to the project's real checks.
- Q8 flaky pass: a pass that does not repeat.
- Q9 forged or edited evidence: page code writes a passing result, or edits a saved pack. CANNOT DEFEND in-page (the
  same boundary as P5 T1); the pack carries hashes so accidental edits and truncation are detected, not malicious ones.
- Q10 waived-without-record: a failing or missing check waved through with no recorded reason.
- Q11 regression of V5: a migration removes or changes a V5 function and nothing fails.

## The design, as slices (each with its own gate and independent review, in order)

### Slice 1 - quality model, vocabulary, and the evidence schema (ADR-P6-01)
Defines, before any code runs a command: the result vocabulary (`pass`, `fail`, `error`, `not-run`, `inconclusive`;
there is no "unknown-treated-as-pass"), the CheckSpec and CheckResult shapes, the Evidence Pack manifest shape, and the
false-success table above with a test row per defended threat. Pure data, schema validators, no I/O. The gate: every
row of the quality model names an existing test or the cannot-defend list (extends the P5 doc gate).

### Slice 2 - check adapters per toolchain (ADR-P6-02)
Pure planning plus result parsing, with the command RUNNER injected (production: `Forge.helper.run`, so broker, trust
and policy apply; tests: a recorded-output fake). For each detected toolchain it plans lint/typecheck/build/test
CheckSpecs from detect.js output, keeping `source` (declared vs convention) on the spec. Parsers turn raw output into
counts and the vocabulary above: node `--test` (TAP), npm scripts, pytest, go test, cargo test, mvn, dotnet test. A
parser that cannot recognise the output returns `inconclusive` with the raw hash, never `pass`. A convention-sourced
command can pass or fail, but the pack marks it `convention` and the gate treats it as weaker evidence (Q7).
Scope claim: parsers are proven against recorded real outputs of the toolchains available on this Linux builder
(node, python if present). Toolchains not available here (go, cargo, maven, dotnet) get parsers proven against output
samples taken from their documentation only, labelled UNVERIFIED-AGAINST-REAL-TOOL until run on the user's device.

### Slice 3 - Test Plan by project type and languages (ADR-P6-03)
From detect.js, produce a Test Plan: the required check kinds for the project type (a web app expects build + test +
browser smoke; a library expects lint/typecheck/test; a Python project expects test; and so on), each mapped to a
CheckSpec or marked `gap: no-command-detected`. Gaps are first-class output, not silence. The plan states what it does
NOT cover (languages with no adapter, kinds with no command). It is deterministic and rule-based, no model.

### Slice 4 - browser E2E adapter and artifact capture (ADR-P6-04)
An adapter interface (`open`, `act`, `assert`, `capture`) with a stub that reports "no browser available", and a real
adapter that drives a headless Chromium through playwright-core when it exists. Artifacts captured per step:
screenshot, console messages, page errors, failed requests, visible text; each stored with its sha256 and size. A step
without its artifact is `inconclusive`. Scope claim: proven here with headless Chrome on the Linux builder against the
built `dist` of this app (the same way the P3 screenshots are produced). The page-side orchestration cannot launch a
browser by itself; running it on the user's machine is a helper-run command (so P5 gates apply). Windows deferred.

### Slice 5 - local security, dependency and secret checks (ADR-P6-05)
- Secret scan: detect mode over the project using the P2 redaction patterns plus discovery's secret-file rules; a hit
  FAILS the check and reports path and line only, never the secret value.
- Dependency check, offline only: lockfile present and consistent with the manifest (every manifest dependency has a
  lock entry), no dependency pulled from a git/http URL without a pin, no wildcard version, and an optional comparison
  against a local advisory file IF the user supplies one. Without a local advisory source it makes NO vulnerability
  claim: the report says "no advisory database available", and `npm audit` style lookups are not run (network, P7's
  local-only rule).
- Static risk patterns (eval, shell string concatenation, disabled TLS verification) as `warn`, line-based, not a
  security proof.
These are checks that can fail a run; none is called "secure".

### Slice 6 - evidence pack and quality gates (ADR-P6-06)
The Evidence Pack is a content-addressed manifest: tree hash (hash over the project file map the run saw), the CheckSpecs
that were planned, their CheckResults (exit code, counts, status, duration, output sha256, truncated flag), artifact
refs with sha256, the environment (toolchain versions from `/toolchains`), and the explicit gap list from the Test Plan.
Time is injected, never ambient. The pack's own hash covers the whole manifest, so truncation or an accidental edit is
detected. The gate `qualityGate(plan, pack, tree)` returns `pass` only when: every REQUIRED check kind has a
`pass` result, the pack's tree hash equals the CURRENT tree hash (Q3), no required result is `inconclusive` /
`not-run` / truncated-without-whole-log (Q1, Q5, Q6), no convention-sourced check is the only evidence for a required
kind (Q7), and every waived item has a recorded reason and actor (Q10). Anything else returns `fail` or `incomplete`
with the reasons; there is no third state that reads as success. A P3 task or run cannot be reported "verified" unless
the gate passed; "done" without evidence stays possible but is labelled unverified.

### Slice 7 - V5 regression gate (ADR-P6-07)
Turn V5_FEATURE_INVENTORY into a machine-checked manifest: one entry per V5 feature or exported global group, each
naming a test by the fixed `Test: "..."` marker and an owner file. The gate fails when an entry names no real test,
when a listed V5 script or global is missing from a built runtime (reusing the script-globals list), or when a
characterization test is removed. It runs inside `npm test`, so it runs after every migration. Scope claim: it checks
that the entries and their tests exist and pass; it does not claim the inventory is complete (the inventory itself is
marked a first pass and the gate reports the count of unmapped scripts as a number, not as zero).

## Close wording for P6 (proposed, to be fixed by the design review)
"P6: an app-side quality layer: check adapters with parsers proven against recorded outputs of the toolchains available
on the builder, a rule-based Test Plan that lists its gaps, a browser adapter proven with headless Chrome on Linux, offline
secret and dependency-hygiene checks, an evidence pack with a gate that refuses zero-evidence, stale, truncated and
unwaived results, and a V5 regression manifest. Not a security audit, no vulnerability database, no flaky-test
detection beyond what a repeat run shows, evidence is tamper-evident for accidents only. Windows and unverified
toolchains untested."

## What this phase will still NOT claim
- No vulnerability scanning: there is no advisory database in a local-only app. The dependency check is hygiene.
- No proof that tests are GOOD: the gate proves that checks ran, on this tree, and passed. It says nothing about
  coverage quality.
- No defence against in-page forgery of evidence (Q9, same boundary as P5 T1/T2). Helper-signed evidence would be a
  contract for the desktop helper, written down like P5's token contract and verified on the user's device.
- No claim for toolchains that were not run: go, cargo, maven, dotnet parsers are labelled by what they were proven on.
- No flaky detection beyond an optional repeat run (Q8 is recorded as a policy knob, default off).
- Windows: deferred by the user's EXCEPTION-001 (2026-12-01 07:49:27); the deferral waives no other bullet.

## ADRs this design proposes (builder's calls, labelled as such)
- ADR-P6-01: a closed result vocabulary with no success-by-default, and a quality model whose every defended threat row
  names a test.
- ADR-P6-02: check adapters plan and parse purely; the runner is injected and production runs go through the P5 gates;
  an unrecognised output is inconclusive.
- ADR-P6-03: the Test Plan is rule-based, lists gaps explicitly, and states what it does not cover.
- ADR-P6-04: the browser adapter is an interface with an honest stub; artifacts are hashed; a step without its artifact
  is inconclusive.
- ADR-P6-05: security/dependency/secret checks are local and offline; no vulnerability claim without a local advisory
  source; secret hits never print the value.
- ADR-P6-06: the evidence pack is a content-addressed manifest tied to a tree hash; the quality gate has no state that
  reads as success without evidence; waivers carry a reason and actor.
- ADR-P6-07: the V5 regression gate is a machine-checked manifest run inside `npm test`, reporting unmapped coverage
  as a number.

## Open questions for the reviewer (design-level, not blockers)
- Should convention-sourced commands count as evidence at all for a required kind, or only as a hint to ask the user?
  (Draft: weaker evidence, never the sole evidence.)
- Which kinds are REQUIRED per project type is a policy table; the draft ships conservative defaults and lets the user
  override with a recorded waiver. Is that the right default direction?
- Repeat-run flake detection is out of the default path to keep runs fast; confirm that is acceptable for the phase exit.
