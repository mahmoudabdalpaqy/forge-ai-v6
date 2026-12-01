# ADR-P6-01: a closed result vocabulary with a published state table, no success by default
Status: DRAFT r1 - proposed (revised after the first design review)
Phase: P6 (Quality Engine)
Supersedes: none

## Context
Runs read an exit code as success. Exit 0 with zero tests, skipped tests, truncated logs and a missing tool all look like a pass. Node's own summary prints the same counts for an empty test file and a real passing one (reproduced). The P5 doc gate lets any row containing "doc line" skip its test.

## Decision
Five states: pass, fail, error, not-run, inconclusive, with the meaning and gate effect per state published in docs/P6_DESIGN.md and docs/QUALITY_MODEL.md (policy refusal, tool missing, timeout, kill and truncation included). Warnings are findings attached to a result, never a state. Anything not positively judged is inconclusive. docs/QUALITY_MODEL.md lists Q1..Q14; each defended row names its test with the fixed `Test: "..."` marker. The cannot-defend list becomes an EXPLICIT id set in code with a reason per row (P5: T1, T8; P6: Q9), replacing the free-text "doc line" downgrade; the gate fails if an id is in the set without a doc row, or a row claims undefended status without being in the set. The title scan covers every test directory `npm test` runs, and `npm test` auto-discovers directories.

## Consequences
- A result that is not a positive, checked pass cannot satisfy a gate.
- Adding a state is an ADR change.
- Q9 (in-page forgery of pack or verdict) is a stated boundary cross-referenced to P5 T1, not a tested claim.
