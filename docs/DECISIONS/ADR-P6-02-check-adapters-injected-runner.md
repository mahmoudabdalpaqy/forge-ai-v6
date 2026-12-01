# ADR-P6-02: own command resolver, pure adapters, injected runner, parser honesty
Status: DRAFT r1 - proposed (revised after the first design review)
Phase: P6 (Quality Engine)
Supersedes: none

## Context
detect.js keeps one command per name (last writer wins, file-order dependent: a declared package.json test can be replaced by a go.mod convention). Its `source` is a path-qualified string, not a kind. It has no typecheck convention outside package.json. Execution is an effect that the P5 layers gate only when their flags are on.

## Decision
P6 gets its own resolver (detect.js is not edited): every candidate per command name kept, `kind: declared|convention` and `evidencePath` as separate fields, declared beats convention regardless of order, ties among declared candidates are surfaced not guessed. Adapters are pure planners and parsers; the runner is injected (production `Forge.helper.run`, tests recorded output). node --test is pinned to the TAP reporter, executed tests are counted from the TAP nesting (not summary lines), exit code and counts must agree or the result is inconclusive; fixtures cover zero-test, all-skipped, one-pass, failing and load error. Parsers are proven only against real tools run on the builder (node, npm, go, python unittest, make/gcc/cmake); pytest (not installed), cargo, mvn, dotnet, javac are labelled UNVERIFIED-AGAINST-REAL-TOOL. Convention commands are weaker evidence, never the sole evidence for a required kind.

## Consequences
- The resolver regression test (both file orders) fails on detect.js output.
- No quality code can execute outside `Forge.helper.run`; the P5 gates apply only when enabled, and the pack records whether they were.
