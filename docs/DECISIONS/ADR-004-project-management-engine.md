# ADR-004 - Project Management Engine

Status: ACCEPTED (spec section 2; change requires a new ADR)
Date: 2026-12-01 (recorded during P0)

## Decision
Every project build runs through Project -> Spec -> Plan -> Task DAG -> Run -> QA -> Evidence.
No ad-hoc generation path may bypass that pipeline.

## What this requires
- Durable project/spec/plan records, a validated task DAG (no cycles, resumable), run records,
  QA gates, and an evidence pack per successful run.

## Current state in the tree (P0 evidence)
- V5 has project state and storage keys (inventoried in V5_FEATURE_INVENTORY.md) but no task
  DAG, no run records, no evidence pipeline. Nothing in P0 claims otherwise.
- P0 itself used the same discipline manually: CI gates + evidence files in docs/TEST_EVIDENCE/P0.

## Open debt (phase-owned)
- Pipeline implementation: P2-P6 per MIGRATION_MAP.md. No P1+ work started.

## What would violate it
Any future generation path that writes project files without a plan/DAG record and QA gate.
