# ADR-001 - Universal Software Engineer

Status: ACCEPTED (spec section 2; change requires a new ADR)
Date: 2026-12-01 (recorded during P0)

## Decision
Do not limit Forge to a website generator. Keep a plugin/adapter system for project types
so new kinds are added as adapters, not as forks of the core.

## What this requires
- Project kinds are data/adapters, not branches spread through the UI.
- Core engine (state, tools, routing) stays kind-agnostic.

## Current state in the tree (P0 evidence)
- V5 project kinds exist as templates and tool surfaces: tools/game-templates.js (game
  scaffolds), tools/web-tools.js (web toolchain helpers), Python path via Pyodide (app15.js).
- Kind selection is UI-driven in app*.js; there is no adapter registry yet.
- docs/V5_FEATURE_INVENTORY.md records the per-kind surfaces.

## Open debt (phase-owned)
- Adapter/plugin registry: P1 (contracts) then P2+ per MIGRATION_MAP.md.
- No deletion of any existing kind surface before an adapter covers it (see ADR-005).

## What would violate it
Hard-coding a single project kind into core routing, or deleting a kind surface because the
new architecture has not covered it yet.
