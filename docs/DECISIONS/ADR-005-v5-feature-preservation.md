# ADR-005 - V5 Feature Preservation

Status: ACCEPTED (spec section 2; change requires a new ADR)
Date: 2026-12-01 (recorded during P0)

## Decision
Preserve every V5 function: inventory it, pin its behavior with characterization tests, keep a
facade during migration, migrate gradually, and never delete anything before proving it unused.

## What this requires
- An inventory of the 48 scripts, storage keys, events and functional surfaces.
- Characterization tests for the behavior P1 will touch.
- Deletions only after evidence that nothing uses the surface, and only in the owning phase.

## Current state in the tree (P0 evidence)
- docs/V5_FEATURE_INVENTORY.md: 48-script load order, namespaces, storage keys, events,
  app*.js surface, ask rebind chain, cloud KINDS and CDN findings.
- 27 characterization tests added; suite 158/158.
- No V5 source file was modified by P0 packaging work except the package/lint/clean/build
  corrections recorded in docs/BASELINE.md; app code is untouched.
- The build artifact ships all 48 classic scripts unchanged (check:dist gates it).

## Open debt (phase-owned)
- Facades per migrated module: P1 onward.

## What would violate it
Dropping cloud KINDS, the rebind chain or any UI surface because a later phase "replaces" it,
before the replacement exists and is tested.
