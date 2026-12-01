# P6 - Quality Engine: design (DRAFT r2b, slice 2 in progress)

Status: DRAFT for review, revised after two design reviews (p6-design -> r1: 15 changes; r1 -> r2: 9 text-level changes plus the
builder's product decision on convention commands). Nothing here is implemented. P5 is closed (tag p5-closed); no P6 code
is merged before this design and its ADRs are accepted. The product-scope decisions below are the builder's calls under
the main agent's instruction to keep moving through the phases; they are not the user's own words.

Scope from the V6 spec (P6, "Quality Engine"; phase exit: "every Run's result is built on actual, repeatable evidence"):
1. Adapters for lint / typecheck / build / test commands per toolchain.
2. A Test Plan by project type and detected languages.
3. A browser E2E adapter with artifact capture.
4. Local security / dependency / secret checks.
5. An evidence pack and quality gates that prevent false success.
6. A regression gate for V5 features after every migration.

## What already exists, measured (this design builds on it, it does not replace it)
- P2 `packages/project-intelligence/detect.js` returns `{languages, frameworks, toolchain, evidence}`. It has NO project
  type field. `toolchain.commands` is a SINGLE-SLOT map (`detect.js:62`): the last writer wins, so with a declared
  `package.json` test script and a `go.mod`, the result depends only on file-map order (reproduced: package.json first
  -> `go test ./...` `go.mod:convention`; go.mod first -> `node --test` `package.json:scripts.test`). `source` is the
  string `"<path>:scripts.<name>"` or `"<path>:convention"`, not the bare words. Conventions it knows: pytest
  (requirements.txt), `dotnet build/test`, `cmake --build build`, `make`, `go test ./...`, `cargo test`, `mvn -q
  package`. Only package.json scripts can supply `typecheck`. P6 therefore gets its OWN resolver (slice 2); detect.js
  is not edited (additive-only, V5 untouched; P2's tests keep passing).
- P3 `packages/planning`: plan DAG, hash-chained run journal. `complete(id, outputs)` (`run.js:99`) validates that each
  output hash is a string inside the task's declared writes, and `resume()` re-checks recorded output hashes against disk.
  Nothing checks that a CHECK ran. The replay loop ignores unknown record types, so new evidence record types are
  additive, and an older reader would show "done" with no evidence (stated, not hidden).
- P5: the helper path classifier and the broker/trust/policy layers. They are OFF by default and only apply when
  `forge.broker.enforce`, `forge.helper.trust` and `forge.policy.enforce` are on. They are a tripwire, not a boundary.
- V5's shipped quality gate: `app9.js` (temp-copy `staticErrs`, `runCheck`, `gateCheck`, checkpoints). Two behaviours
  P6 must decide about: `LS.getItem('forge.gate')==='off'` skips the gate entirely (`app9.js:47`), and a failed gate
  offers "Apply anyway" which writes the held patch with no recorded reason (`app9.js:60`). `docs/MIGRATION_MAP.md:23,25`
  assign app9 (gates) and app13 (click-test automation) to P6.
- `redact.js` exports only `redact` and `REDACTED`; its shape patterns are module-local. Discovery's secret rules
  (`discovery.js` secretNames/secretPatterns/secretDirs/secretExtensions) are SKIP rules for indexing.
- Builder toolchains, measured: node v22.23.5, npm 10.9.9, python3 3.10.12 (unittest only), go 1.26.6, make 4.3,
  cmake 3.22.1, gcc 11.4.0, git 2.34.1, google-chrome 157. ABSENT: pytest, cargo, rustc, mvn, dotnet, javac.
- Helper `/run` refuses a program containing a path ("give a program name, not a path", `helper/forge-helper.cjs:317`)
  and absolute arguments outside the allowed roots.
- `tests/browser/brains-ui.playwright.mjs` exits 0 with "BROWSER_VALIDATION_STATUS: PENDING" when Playwright is missing,
  and imports `playwright`; `tests/e2e/*.cjs` want `playwright-core`.
- `docs/V5_FEATURE_INVENTORY.md`: 77 lines, 0 `Test:` markers, "INITIAL mechanical pass". `scripts/script-files.txt`
  lists 49 lines, `scripts/script-globals.txt` 189 lines.
- The P5 doc gate (`tests/architecture/escape-suite.test.js`) treats any row containing "doc line" as undefended, and
  collects titles only from `tests/architecture/*.test.js`. `package.json` `npm test` lists test directories explicitly,
  so a new `tests/quality` directory would not run until added.

## What is genuinely missing
- Nothing turns "the command exited 0" into a judged result: exit 0 with zero tests, skipped suites, truncated logs and
  missing tools all read as success.
- No Test Plan, no project-type input, no artifact capture, no record of which tree a result belongs to.
- Secret checks exist only as redaction before indexing.
- No machine check that a V5 function survives a migration.

## What a run checks: one materialised tree (new in r2)
A P6 run checks a MATERIALISED TREE: the project file map written to a run directory (default
`<workspace>/.forge/runs/<run-id>/tree/` (r2a decision: the default run directory is INSIDE the workspace, and `.forge/` is on the ignore policy: never materialised into a tree, never hashed, never scanned as project content), or a user-chosen directory the user names), by a helper-run step so P5's
path rules apply. V5's `app9.js` gate checks the in-page file map in memory; that stays V5's own subject and enters the
pack only as its `static-gate` result. The materialised tree is the ONE subject: the tree hash, every CheckSpec's
resolved root and cwd, every command, the secret scan's read path and the browser artifacts' served directory all refer to
it. The tree hash covers EVERY file in the materialised tree and nothing else. Anything a check read outside the tree is listed in the pack by path and hash but is NOT part of the tree hash (a stated limit: a change to such a file does not change the tree hash). `node_modules`, a package manager cache and
global toolchains live OUTSIDE the hash and are recorded by version only (a stated limit: a change there is not a tree
change). Cleanup: the run directory under `.forge/runs/` is removed by the run's own close step on pass, fail or
incomplete unless the user keeps it; a directory the user chose is never deleted by P6; a crash leaves the directory and
the next start lists it for removal. Q4 defence: the CheckSpec records the resolved root and cwd, the adapter REFUSES a
cwd outside the tree, and the hash covers every file in the tree (reads outside it are listed, not hashed).

## The result states (published; the vocabulary is closed - adding one is an ADR change)
| state | meaning | gate effect |
| --- | --- | --- |
| pass | the command ran to completion, exit code and parsed counts agree, at least one UNIT executed (the unit is published per kind in docs/QUALITY_MODEL.md: a test, a file linted, a build invocation, a rule evaluated, a manifest examined...), none failed | satisfies the kind (subject to the other gate rules) |
| fail | the command ran and reported failures, or the parsed counts show failures | blocks the kind |
| error | the command STARTED and the execution failed: timeout, kill, spawn failure, or a nonzero exit the parser cannot attribute | blocks the kind; the pack records the cause |
| not-run | NOTHING started: no command detected (a Test Plan gap), policy/estop refusal (E_POLICY_NO_BOUNDARY), tool not installed (including a missing browser), or the gate not invoked | blocks a required kind unless it has a valid waiver; pack records the reason |
| inconclusive | something ran but the result cannot be trusted as a pass: unparseable output, exit/parse disagreement (Q14), zero tests executed (Q1), all tests skipped (Q2), output truncated so the verdict is not whole (Q5), missing artifact | blocks a required kind; never reads as pass |
Timeout and kill are `error` (the command started). A missing browser is `not-run`, stated once here. Truncation is `inconclusive` unless the verdict lines survive in the kept head/tail AND exit
code and counts agree. Warnings (slice 5 static risk patterns, lint warnings) are FINDINGS attached to a result, never a
state: there is no `pass-with-warnings`.

## False-success threats (docs/QUALITY_MODEL.md, new in slice 1)
Each defended row names its test with the fixed `Test: "..."` marker; undefended rows stand in the cannot-defend set
(explicit ids, see slice 1).
- Q1 zero-evidence pass: exit 0 but no test executed. Node's own summary reads an EMPTY test file as `# tests 1 | # pass 1`
  (reproduced); the parser must count executed tests from the TAP nesting, not summary lines.
- Q2 hidden skip: skipped/todo/pending counted as passes.
- Q3 stale evidence: a check passed on an earlier tree, or a runner cache replayed a result (a cached "no tests ran" is
  not a run). Pack tree hash vs current tree hash; caches disabled or detected per adapter.
- Q4 wrong target: the command ran in a different cwd/project/script than the plan named.
- Q5 truncated or lost output.
- Q6 missing tool: command not found / toolchain absent reported as pass or silently dropped. The PENDING-exit-0 shape
  of `tests/browser/brains-ui.playwright.mjs` is this threat and is not inherited.
- Q7 convention guess: a command guessed from a manifest convention fails or passes for reasons unrelated to the
  project's real checks.
- Q8 flaky pass: policy knob `repeatRuns`, default OFF (stated: no flake detection in the default path). Named test: the
  knob defaults to off, and with it on a repeat run over a flaky fixture flips the verdict to `inconclusive`.
- Q9 forged evidence: page code, or hostile project code running in the page, can write a passing result, edit a saved
  pack, OR make the gate return pass: the VERDICT is forgeable, not only the pack. CANNOT DEFEND in-page; its own row,
  cross-referenced to P5 T1 (same actor, different asset). The pack hash is computed by the same code, so it is
  tamper-evident against accidents only.
- Q10 waived-without-record, including an agent-written waiver (which fails the gate).
- Q11 regression of V5: a migration removes or changes a V5 function and nothing fails.
- Q12 vacuous plan: with an unknown project type or no recognised manifest the required set is empty and "every required
  kind passed" is satisfied by nothing. A plan with zero required kinds is `incomplete`, never `pass`; the pack records the
  detected type and the evidence for it.
- Q13 gate not invoked: a run can finish without any gate verdict (V5's `forge.gate==='off'`, "Apply anyway"). A run that
  completes without a gate verdict is labelled UNVERIFIED and the pack carries `gate: not-run` with the reason.
- Q14 exit/parse disagreement: exit code and parsed counts must agree (exit 0 with failures parsed, exit nonzero with
  none, or counts that do not add up) = `inconclusive`, never `pass`.

## The design, as slices (each with its own gate and independent review, in order)

### Slice 1 - quality model, vocabulary, schemas, and the doc-gate fix (ADR-P6-01)
Pure data and validators, no I/O: the state table above, CheckSpec / CheckResult / Evidence Pack shapes, and
`docs/QUALITY_MODEL.md` with Q1..Q14. First task of the slice, before extending the doc gate: replace the P5 gate's
free-text downgrade (`doc line`) with an EXPLICIT cannot-defend id set, in code, one reason per row (T1, T8 for P5; Q9 and the
fixed ids for P6); a row is undefended only if its id is in that set AND the doc row carries the reason, and the test fails if
an id is in the set without a doc row or vice versa. Widen the title scan beyond `tests/architecture` to every test directory
`npm test` runs, and make `npm test` auto-discover test directories with node's own glob, QUOTED (`node --test "tests/**/*.test.js"`; an unquoted glob reaches node literally on cmd.exe). Reproduced: `node --test` with a glob matching nothing EXITS 0 with `# tests 0`, and no flag changes that. So `npm test` is a small wrapper (`scripts/run-tests.mjs`): it discovers the test files itself, refuses to run when it finds none, runs node's quoted glob, parses the `# tests` count and exits non-zero when that is zero or disagrees with the discovered files; a test with an empty glob proves the wrapper fails, with a probe that a new directory runs. The widened title scan lands in the SAME slice that first adds `tests/quality` (this slice), never later.

### Slice 2 - resolver and check adapters per toolchain (ADR-P6-02)
**Resolver (P6's own, not detect.js):** keeps EVERY candidate per command name; `source` is split into
`kind: 'declared' | 'convention'` and `evidencePath`; declared beats convention regardless of file order; ties among
declared candidates (two package.json) are listed and the plan asks rather than guesses. Test: both orders give the same
winner (the reviewer's probe becomes a regression test that fails on detect.js's output).
**Adapters** are pure planners and parsers; the runner is injected (production: `Forge.helper.run`; tests: recorded output).
Parser honesty per toolchain:
- node `--test`: pin `--test-reporter=tap` (the default reporter depends on the TTY); count EXECUTED tests from the TAP
  nesting, not the `# tests` summary (an empty file and a real one-test pass print the same summary); fixtures for
  zero-test, all-skipped, one-pass, failing, and a load error; exit code and parsed counts must agree or `inconclusive`.
- npm scripts: the script is only a command line; the parser follows the underlying runner when recognised, else
  `inconclusive`.
- Proven against REAL output on this builder: node --test, npm, go test, make/gcc/cmake builds, python3 `unittest`.
  UNVERIFIED-AGAINST-REAL-TOOL (parser written from documented output only, labelled so in the code and the pack): pytest
  (not installed here; becomes verified only if pytest is installed and its version recorded), cargo, mvn, dotnet, javac.
- A `convention` command passes or fails like any other but the pack marks it `convention` and it can never be the sole
  evidence for a required kind (Q7). Consequence stated openly: a Go, Python, C/C++ or dotnet project has no declared
  command, so it stays `incomplete` until its commands are PROMOTED. Promotion (the product decision recorded below): the
  user confirms a convention command once, through the same helper approval channel as a waiver; it is then recorded as
  `declared` with actor, reason and the manifest evidence path, bound to the PROJECT IDENTITY, the exact command string, the manifest path AND its hash, plus an expiry (a changed command or manifest invalidates it; it is NOT bound to the tree hash, which stays for per-run waivers only), and
  listed in the pack. Without a paired helper there is no promotion channel and the project stays `incomplete`.

### Slice 3 - project type and Test Plan (ADR-P6-03)
**Project type is a new rule** (not a detect.js field): a pure function over detect's languages/frameworks/commands and
the manifests, with its own tests, returning a type (web-app, node-library, python-project, go-module, c/c++ build,
unknown) plus the evidence for it. `unknown` is a legal answer that yields an `incomplete` plan (Q12), not a pass.
The Test Plan maps type + languages to required check kinds (conservative defaults, a policy table), each resolved to a
CheckSpec or an explicit gap `no-command-detected`, and states what it does NOT cover. Rule-based, no model. Users change
the required set only through a waiver (slice 6).

### Slice 4 - browser E2E adapter and artifact capture (ADR-P6-04)
Honest scope: the REAL adapter is proven in a Node-side harness only, with headless Chrome (installed here) driven by
playwright-core. The in-app adapter has no real browser path: the page cannot launch a browser and the helper `/run`
refuses a program path and absolute arguments outside the roots, so Chrome by install path is impossible through today's
helper contract. The helper-side requirement is written down like P5's token contract (an allowlisted browser program name,
or a dedicated browser-check endpoint with a fixed artifact directory), verified on the user's device. A missing browser
is `inconclusive` / `not-run`, NEVER pass. Dependency decision (recorded in ADR-P6-04): `playwright-core` as a
devDependency of the Node harness only, never loaded by the app, no bundled browser download (the app reuses an installed
Chrome); the existing `tests/browser/brains-ui.playwright.mjs` stays as V5 evidence and is not used as a P6 verdict because
of its PENDING-exit-0 shape. Artifacts per step: screenshot, console messages, page errors, failed requests, visible text,
each with sha256 and size and passed through redaction before storage (slice 6). A step without its artifact is
inconclusive. app13's click-test automation is wrapped, not rewritten: P6 adds a click-test CheckSpec that reuses it and
records its result as an artifact; the V5 behaviour stays and is in the regression manifest.

### Slice 5 - local security, dependency and secret checks (ADR-P6-05)
- **Secret scan** gets its own entry point. Export the P2 shape patterns from a new `scan` module (a detect-mode function
  that returns `{path, line, rule}` and never the value), without changing `redact` behaviour (P2 tests stay green). Two hit
  kinds: a SECRET-FILE hit (discovery's secretNames/secretPatterns/secretDirs/secretExtensions say this file should not be
  in the project or the pack) and a CONTENT hit (a pattern match inside a readable file). Discovery SKIPS secret files for
  indexing, so the scan has its own read path that lists those files by name and, for content, reads them under the same
  containment rules and size cap, but only to detect, never to retain. Fixture policy: the allowlist is USER-OWNED (recorded with actor and reason, through
  the helper approval endpoint). A project-declared entry may only downgrade a hit that sits inside a fixture/test/example
  path, never a production path (`src/` etc.); a downgraded hit becomes a `warn` finding and EVERY downgrade is listed in
  the pack with its rule and reason. Anything else fails. Values never reach logs, the pack or errors.
- **Dependency hygiene, offline:** lockfile present and consistent with the manifest, no unpinned git/http dependency, no
  wildcard version; comparison with a user-supplied local advisory file only if provided. Without one the report says "no
  advisory database available" and makes no vulnerability claim; `npm audit` style lookups are not run.
- **Static risk patterns** (eval, shell string building, disabled TLS verification) are findings, line-based.
Nothing is called "secure".

### Slice 6 - evidence pack, waiver and quality gate (ADR-P6-06)
**Pack contents** cover V6 section 13: request and spec version, plan version, model profile, changed files, diff
summary, commands run (command line, cwd, environment ALLOWLIST), exit codes, logs (redacted), test counts per
adapter, artifact hashes, findings, open risks, manual steps, the detected project type with evidence, the Test Plan gaps,
the tree hash, toolchain versions from `/toolchains`, whether the P5 gates (`forge.broker.enforce`,
`forge.helper.trust`, `forge.policy.enforce`) were on, `gate: ran | not-run(reason)`, and the pass/fail/incomplete
decision. Time is injected.
**Storage and redaction:** run packs live in browser storage (IndexedDB, with a size cap per pack and a total cap, oldest
completed pack dropped first; a pack for an open run is never dropped); a repo-level evidence set lives under
`docs/TEST_EVIDENCE/P6/` (owned by this phase, written by scripts, never by the page). Captured output and artifacts go
through the P2 redaction patterns BEFORE persistence; the redaction version is recorded; secrets cannot reach the pack by
the scan's own path.
**Waiver:** only a user action through the desktop helper's APPROVAL ENDPOINT, the one channel P5 names for approvals and
the only one page code cannot drive. Without a paired helper a waiver (and a promotion) is UNAVAILABLE and the run stays
`unverified`; no in-page confirmation counts, because any in-page confirmation can be synthesised by the same page code
that Q9 says cannot be defended against. A waiver is bound to one check id AND the tree hash AND an expiry, with reason
and actor recorded in the pack and reflected in the run label. A waiver written by the agent that failed the check, or
bound to a different tree, or expired, makes the gate fail. A waiver changes a kind from blocking to waived; it never
turns a result into `pass`. Q10 is therefore defended only when a helper is paired; when it is not, the defence is
"no waiver is accepted", not a page confirmation.
**Gate `qualityGate(plan, pack, tree)`:** `pass` only when every REQUIRED kind (and at least one required kind exists, Q12)
has `pass` or a valid waiver, the pack tree hash equals the current tree hash (Q3), no required result is
inconclusive / not-run / error UNLESS that kind has a valid waiver (a `no-command-detected` gap is the typical case), no required kind rests on `convention` evidence alone (Q7), and the pack says
`gate: ran`. Otherwise `fail` or `incomplete` with reasons. A P3 task or run is labelled `verified` only on gate pass;
a run that completes without a verdict is labelled `unverified` (Q13), including V5's gate-off path. V5's `app9.js`
gate is PRESERVED unchanged and its outcome becomes one input (a `static-gate` result) to the pack when the V6 path runs;
V5 behaviour is kept and given one rule each. "Apply anyway" becomes the V5 instance of the waiver: a reason is REQUIRED (not dismissible into a silent apply), recorded, and bound to the tree hash; it counts as a waiver only when confirmed through the helper approval endpoint, otherwise the patch is still applied as V5 does but is recorded as an `unverified` write with the reason. `forge.gate==='off'` keeps working and records `gate: not-run(forge.gate off)`, which labels the run unverified (Q13); no prompt is added.
**Export:** a user-initiated export of the manifest, artifacts and hashes (V6 section 20's Quality & Delivery screen); the
page never exports on its own.
**Repeatability:** the pack records command line, cwd, environment allowlist and tool versions; a test runs the same tree
and environment twice against recorded runners and requires the same verdict and the same output hashes, AND one real end-to-end re-run: the same `node --test` fixture executed twice on
the same materialised tree through the real runner gives the same verdict (so "repeatable" is proven beyond the gate's
determinism over fixed input); nondeterminism
sources the pack cannot remove (time, parallel ordering) are listed. Ownership: `docs/TEST_STRATEGY.md` is written in
slice 1 and owned by P6 (what each gate proves and does not); the repo-level packs live in `docs/TEST_EVIDENCE/P6/`.

### Slice 7 - V5 regression gate (ADR-P6-07)
A machine-checked manifest, with a coverage floor: EVERY script in `scripts/script-files.txt` has an entry (owner file +
test marker or an explicit `unmapped: <owner, reason>`), EVERY global group in `scripts/script-globals.txt` is mapped or
listed unmapped with an owner, and the gate FAILS on a missing entry, not only a broken one. The marker resolver is
defined: `Test: "<exact substring of a real test title>"`, matched against titles from every test directory npm test
runs (the slice-1 widened scan). A V5 script or global missing from a built runtime fails; a removed characterization test
fails. The count of unmapped entries is printed and capped in a committed baseline that can only shrink, AND P6 must close with a minimum MAPPED set (the compatibility-critical surface): the facade, the state-write path, the twelve storage keys, app9's gate, app13's click-test and the editor save path. The close wording states the real N. app9's gate
and app13's click-test automation are named entries. It runs inside `npm test`, so it runs after every migration. It
proves mapped entries exist and pass; it does not claim the inventory is complete, and V5_FEATURE_INVENTORY.md stays
marked a first pass.

## P5 interaction, stated
P6 commands run through `Forge.helper.run`. P5's broker/trust/policy gates apply only when their three flags are on
(all off by default). With policy on and no live paired helper, a check is refused with E_POLICY_NO_BOUNDARY and the pack
records `not-run` with that reason (not an inconclusive result). The pack records whether the gates were on, so a result
produced with the gates off says so. P6 does not turn the P5 tripwires into a boundary.

## Close wording for P6 (proposed r1, to be fixed by the design review)
"P6: an app-side quality layer: a command resolver and check adapters with parsers proven against real output of the
toolchains on the builder (node, npm, go, python unittest, make/gcc/cmake; others labelled unverified), a rule-based Test
Plan with a project-type rule that lists its gaps, a browser adapter proven in a Node-side harness with headless Chrome on
Linux (the in-app adapter has no real browser path until the helper contract is extended), offline secret and
dependency-hygiene checks, an evidence pack and a gate that, when invoked, refuses zero-evidence, stale, truncated, vacuous
and unwaived results as pass, and a V5 regression manifest covering <real N> of the 49 scripts (at minimum the facade, state-write path, twelve storage keys, app9 gate, app13 click-test and editor save path) with the rest listed as unmapped. Non-Node projects stay incomplete until the user promotes their convention commands through a paired helper. The gate and the pack are computed in-page and hostile project code can forge both (Q9 / P5 T1); the evidence
is tamper-evident for accidents only; P6 does not make a hostile project's run trustworthy, it makes a cooperative run's
result inspectable. No vulnerability database, no flake detection in the default path, not a security audit. Windows and
unverified toolchains untested."

## What this phase will still NOT claim
- No vulnerability scanning; the dependency check is hygiene.
- No proof that tests are GOOD; the gate proves checks ran on this tree and passed.
- No defence against in-page forgery of evidence or verdict (Q9, cross-referenced to P5 T1).
- No claim for toolchains not run here: pytest, cargo, mvn, dotnet, javac are labelled unverified.
- No flake detection in the default path (Q8 knob default off).
- No in-app real browser path until the helper contract is extended.
- Windows: deferred by the user's own WhatsApp message of 2026-12-01 07:49:27 ("نا هختبر فى الاخر لما تخلص المراحل كلها",
  id wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUM0N0ZFNEQyQzQ4QzU0MEMzNDkxRUZFRDRERkI4ODcA); the repo's EXCEPTION-001 only records
  it. The deferral waives no other bullet.

## ADRs (builder's calls, labelled as such)
ADR-P6-01 closed result vocabulary + state table + quality model + explicit cannot-defend id set. ADR-P6-02 own resolver +
pure adapters + injected runner + parser honesty. ADR-P6-03 project-type rule + rule-based Test Plan with gaps.
ADR-P6-04 browser adapter, Node-harness scope, helper-side requirement, playwright-core decision. ADR-P6-05 offline
checks, scan entry point, hit kinds, fixture policy. ADR-P6-06 pack schema + storage/redaction + waiver + gate + app9
preservation + repeatability. ADR-P6-07 V5 regression manifest with coverage floor.

## Answers recorded from the main agent (builder's scope calls, not the user's words)
Convention commands are weaker evidence, never the sole evidence for a required kind, unless the user promotes one (confirm once, recorded as declared with actor, reason and manifest evidence, bound to project identity + exact command + manifest path and hash + expiry, not the tree hash). The required-checks table ships
conservative defaults and changes only through a recorded waiver with reason and actor. Repeat-run flake detection is a
documented knob, default off.
