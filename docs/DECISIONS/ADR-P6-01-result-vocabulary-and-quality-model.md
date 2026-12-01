# ADR-P6-01: a closed result vocabulary, no success by default

Status: DRAFT - proposed
Phase: P6 (Quality Engine)
Supersedes: none

## Context
Runs today read an exit code as success. Exit 0 with zero tests, skipped tests, truncated logs and a missing tool all look like a pass.

## Decision
Every check result is one of pass, fail, error, not-run, inconclusive. Anything the adapter cannot positively judge is inconclusive, never pass. docs/QUALITY_MODEL.md lists the false-success threats (Q1-Q11); each defended row names its test with the fixed Test marker the P5 doc gate already enforces, and undefended rows (Q9 in-page forgery) stand in a cannot-defend list.

## Consequences
- A result that is not a positive, checked pass cannot satisfy a gate.
- The vocabulary is small enough to enumerate in tests; adding a state is an ADR change.
- Q9 is stated as a boundary, not a tested claim.
