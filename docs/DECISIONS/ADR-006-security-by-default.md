# ADR-006 - Security by Default

Status: ACCEPTED (spec section 2; change requires a new ADR)
Date: 2026-12-01 (recorded during P0)

## Decision
Default-deny, least privilege, explicit approvals, OS-level isolation for generated code, and
no network egress from executed code.

## What this requires
- Every tool/exec path goes through the policy broker.
- Untrusted code execution requires a real OS isolation backend; without one, autonomous
  execution stays DISABLED (fail closed).

## Current state in the tree (P0 evidence)
- V5 has hardening helpers (core/forge-hardening.js) and a permission guard
  (brain/permission-guard.js) - policy surfaces, not an isolation backend.
- BOUNDARY, stated exactly: no OS isolation backend is installed or proven here, so autonomous
  execution is NOT AUTHORIZED under this ADR and no P1+ work depends on it. That is a rule of
  the work, not a verified global kill switch: the V5 helper/tool surfaces still exist in the
  code and their historical execution paths are not proven disabled. No P0 claim rests on
  "execution is disabled"; P0 only ensures P0 scripts run a fixed set of npm/test/build
  commands. A parked executor tree carries unresolved round-2 findings D1-D7 for P5 acceptance.
- P0 build scripts run with the user's own permissions but only npm/test/build commands; the
  build copy step now refuses sources outside the repo, symlinked sources, and destinations
  outside dist (containment probe reproduced and passing).

## Open debt (phase-owned)
- OS isolation adapter selection on the user's real Windows environment: P5 gate (spec section
  on sandboxed execution).

## What would violate it
Enabling autonomous code execution without an isolation backend, treating a temp directory or
an allowlist as a sandbox, or claiming the current tree globally blocks helper execution when
that has not been verified.
