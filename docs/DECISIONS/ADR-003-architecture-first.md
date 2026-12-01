# ADR-003 - Architecture First

Status: ACCEPTED (spec section 2; change requires a new ADR)
Date: 2026-12-01 (recorded during P0)

## Decision
Fix layer separation and contracts before expanding autonomous generation capability.

## What this requires
- Contracts between core/tools/UI/brain exist and are tested before new capabilities land.
- Migration is incremental and mapped, not a rewrite.

## Current state in the tree (P0 evidence)
- V5 is 48 classic scripts loaded in a fixed order with global namespaces and a 6-deep
  "ask" rebind chain (documented in docs/V5_FEATURE_INVENTORY.md).
- Characterization tests (27) pin the current contracts that matter: event bus, storage,
  context/routing, state gate, lint-gate paths.
- docs/MIGRATION_MAP.md maps each V5 surface to its target module and owning phase.

## Open debt (phase-owned)
- Contract extraction and the rebind-chain unwinding: P1.

## What would violate it
Adding generation features on top of the global namespace layer, or rewriting modules without
a mapped phase and characterization coverage.
