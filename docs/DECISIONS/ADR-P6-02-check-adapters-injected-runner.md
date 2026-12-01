# ADR-P6-02: check adapters plan and parse purely; the runner is injected

Status: DRAFT - proposed
Phase: P6 (Quality Engine)
Supersedes: none

## Context
Per-toolchain commands already come out of project-intelligence detect.js with a declared-vs-convention source. Running them is an execution, which P5 gates.

## Decision
Adapters are pure: plan CheckSpecs from detect output (keeping source), and parse raw output into the ADR-P6-01 vocabulary with counts. The runner is injected: production uses Forge.helper.run so broker, trust and policy apply; tests use recorded outputs. Unrecognised output is inconclusive with the output hash. Parsers are proven only against tools actually run on the builder; others are labelled UNVERIFIED-AGAINST-REAL-TOOL.

## Consequences
- No quality code can execute anything outside the P5-gated path.
- Parser claims name the toolchain they were proven against.
- Convention-sourced checks are marked weaker evidence (Q7).
