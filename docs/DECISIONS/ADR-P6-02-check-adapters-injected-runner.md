# ADR-P6-02: own command resolver, pure adapters, injected runner, parser honesty
Status: DRAFT r2 - proposed (revised after two design reviews)
Phase: P6 (Quality Engine)
Supersedes: none

## Context
detect.js keeps one command per name (last writer wins, file-order dependent: a declared package.json test can be replaced by a go.mod convention). Its `source` is a path-qualified string, not a kind. It has no typecheck convention outside package.json. Execution is an effect that the P5 layers gate only when their flags are on.

## Decision
P6 gets its own resolver (detect.js is not edited): every candidate per command name kept, `kind: declared|convention` and `evidencePath` as separate fields, declared beats convention regardless of order, ties among declared candidates are surfaced not guessed. Adapters are pure planners and parsers; the runner is injected (production `Forge.helper.run`, tests recorded output). node --test is pinned to the TAP reporter, executed tests are counted from the TAP nesting (not summary lines), exit code and counts must agree or the result is inconclusive; fixtures cover zero-test, all-skipped, one-pass, failing and load error. Parsers are proven only against real tools run on the builder (node, npm, go, python unittest, make/gcc/cmake); pytest (not installed), cargo, mvn, dotnet, javac are labelled UNVERIFIED-AGAINST-REAL-TOOL. Convention commands are weaker evidence, never the sole evidence for a required kind.

## Consequences
- The resolver regression test (both file orders) fails on detect.js output.
- No quality code can execute outside `Forge.helper.run`; the P5 gates apply only when enabled, and the pack records whether they were.

## Slice 2 as built
- `packages/quality/{resolver,parsers,run-check}.js`. Adapters are named in a closed list (`ADAPTERS`); a CheckSpec carries `adapter`. node --test is pinned to the TAP reporter (also through `npm run test -- --test-reporter=tap` when the script is a plain `node --test`), go test to `-json`, eslint to `--format json`. A composite or unknown script is `unrecognised`: it runs and reads inconclusive.
- Executed tests are counted from the TAP nesting; a file entry that is `ok` means the file registered no test and counts as nothing (finding), `not ok` is a load error and counts as one failed unit. The runner's own summary is only a cross-check (Q14).
- Unverified parsers (pytest, cargo, dotnet) cap a pass at inconclusive with `cap: unverified-parser`; a result can only be lowered by a named cap, never raised.
- A build is one unit judged by exit code; declared artifacts tie the pass to hashes.
- The V5 helper merges stdout and stderr and keeps only the head of 200 KB; `createHelperRunner` reports truncation as unvouched. Slice 2 tests drive a stub helper, not the real one.

## r2 additions
- A convention command becomes usable evidence only by PROMOTION: the user confirms it once through the desktop helper approval endpoint; it is recorded as declared with actor, reason and manifest evidence, bound to project identity, the exact command string, the manifest path and its hash, plus an expiry (a changed command or manifest invalidates it). It is NOT bound to the tree hash; tree-hash binding is for per-run waivers only. Without a paired helper a non-Node project stays incomplete. Stated in the close wording.
- A run checks ONE materialised tree; the adapter refuses a cwd outside it and each CheckSpec records resolved root and cwd (Q4).

## Slice 2 r1 (review findings)
- B1 TAP file entries: the parser takes an optional list of known test files (an entry is a file entry only if it is one); without it a path-like name, spaces allowed, ending in a source extension is TREATED as a file entry. That errs toward under-counting (a test titled "app.js" reads as zero tests, inconclusive), never toward counting an empty file as a pass.
- B2 unittest: errors reported outside "Ran N" (setUpClass, setUpModule) are counted as failed units: total = max(ran, failures + errors + skips).
- B3 tsc: when every error is a configuration or command-line error (TS5xxx, TS6xxx, TS180xx), tsc checked no code: the result is inconclusive with a reason naming the code (no new cap, no new not-run cause, so the vocabulary is unchanged). TS1xxx syntax errors in source stay failures.
- Scale decision: the V5 helper cannot be edited (additive only), so it keeps the first 200 KB. Measured with the TAP shape in the scale test: about 161 bytes per test, so a suite above roughly 1,270 tests (fewer with long titles or failure detail; the reviewer measured about 850 on a heavier shape) loses the "# tests" summary and reads inconclusive. Chosen: no tail window in P6, because the helper does not keep the tail. The inconclusive reason names the 200 KB head cap. A bigger ceiling needs a helper change, which is out of scope and not done.
