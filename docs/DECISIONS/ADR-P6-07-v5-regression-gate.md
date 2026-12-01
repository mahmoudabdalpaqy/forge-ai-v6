# ADR-P6-07: the V5 regression gate is a machine-checked manifest

Status: DRAFT - proposed
Phase: P6 (Quality Engine)
Supersedes: none

## Context
docs/V5_FEATURE_INVENTORY.md is prose; nothing fails when a V5 function disappears in a migration.

## Decision
A manifest with one entry per V5 feature or global group, each naming a test with the fixed Test marker and an owner file. The gate runs inside npm test and fails on an entry that names no real test, a listed script or global missing from a built runtime, or a removed characterization test. Unmapped coverage is reported as a number.

## Consequences
- Every migration is checked against V5 behaviour automatically.
- The gate proves the mapped entries exist and pass; it does not claim the inventory is complete.
