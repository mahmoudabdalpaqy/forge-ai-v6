# ADR-007 - Evidence-based completion

Status: ACCEPTED (spec section 2; change requires a new ADR)
Date: 2026-12-01 (recorded during P0)

## Decision
No success without build/test gates and reproducible evidence. A gate that is skipped or
failed cannot be reported as PASS.

## What this requires
- Each phase has runnable gates and stored evidence (commands, output, environment).
- Claims state what was executed, on which platform, and what remains unproven.

## Current state in the tree (P0 evidence)
- Local CI, 6 steps, all PASS: clean-install, check:syntax (74 files), lint (93 tsc / 6 eslint
  baselined, 0 new), unit-tests (158/158), build, check:dist (49/49 refs + runtime local deps,
  no absolute paths). docs/TEST_EVIDENCE/P0/ci-run.txt.
- Negative controls exercised: a new lint finding fails the gate; a missing dist asset fails
  check:dist; an injected traversal ref fails build-app.
- Limits recorded, not hidden: Linux only, no Windows run, browser smoke is one headless
  Chromium run with Chrome DNS blocking (no-egress unproven).

## Open debt (phase-owned)
- Windows execution evidence: PENDING, user-machine-owned (see PHASE-REPORT.md).

## What would violate it
Reporting "build PASS" while dist is incomplete, counting a skipped gate as passing, or
presenting a cross-platform design as a verified Windows run.
