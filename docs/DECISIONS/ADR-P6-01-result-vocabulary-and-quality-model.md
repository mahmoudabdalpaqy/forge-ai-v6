# ADR-P6-01: a closed result vocabulary with a published state table, no success by default
Status: DRAFT r2a - proposed (revised after two design reviews and a spot-check)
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

## Slice 1 review r1
- One judge for all nine kinds: counts are in a published unit per kind (`UNITS`), validated; an exit-only build is one unit. The state table says "unit", not "test".
- The cwd guard compares normalised paths; the doc gate requires the exact id set; the wrapper fails a file that registered no test; the pack requires the V6 section 13 fields now.

## r2a corrections
- `npm test` is a wrapper (`scripts/run-tests.mjs`) that discovers test files, refuses zero, runs node's quoted glob, parses `# tests`, and exits non-zero on zero or on a count that disagrees with discovery; an empty-glob test proves it.
- The tree hash covers every file in the materialised tree; reads outside it are listed by path and hash in the pack but not hashed (stated limit).
- The default run directory is inside the workspace under `.forge/`, which is on the ignore policy: never materialised, hashed or scanned as project content.

## r2 additions
- error = the command STARTED and failed (timeout, kill, spawn failure, unattributable nonzero exit); not-run = NOTHING started (no command, policy/estop refusal, tool not installed including a missing browser, gate not invoked). The two lists no longer overlap.
- Q8 is defended by a named test (knob defaults off; a repeat run over a flaky fixture flips the verdict); the cannot-defend set stays P5 T1, T8 and P6 Q9.
- The widened title scan lands in the same slice that first adds tests/quality; `npm test` uses node's own quoted glob and the glob alone does NOT fail on zero tests (reproduced: exit 0, `# tests 0`).
