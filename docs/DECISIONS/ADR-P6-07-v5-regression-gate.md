# ADR-P6-07: the V5 regression gate with a coverage floor
Status: DRAFT r2 - proposed (revised after two design reviews)
Phase: P6 (Quality Engine)
Supersedes: none

## Context
docs/V5_FEATURE_INVENTORY.md is prose (77 lines, 0 test markers, a first pass). scripts/script-files.txt lists 49 lines and scripts/script-globals.txt 189. "One entry per feature" plus "report unmapped as a number" would allow a three-entry manifest to pass.

## Decision
Every script in script-files.txt has an entry (owner file and a `Test: "..."` marker, or `unmapped: owner, reason`); every global group in script-globals.txt is mapped or listed unmapped with an owner; the gate fails on a missing entry, not only a broken one. The marker resolves as an exact substring of a real test title across every directory npm test runs. A V5 script or global missing from a built runtime fails, as does a removed characterization test. The unmapped count is printed and held by a committed baseline that can only shrink. app9's gate and app13's click-test automation are named entries. The gate runs inside npm test.

## Consequences
- Every migration is checked against V5 automatically.
- It proves mapped entries exist and pass, not that the inventory is complete.

## r2 additions
- P6 closes with a minimum mapped set (facade, state-write path, the twelve storage keys, app9 gate, app13 click-test, editor save path) and states the real N.
