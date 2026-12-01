# ADR-002 - STRICT LOCAL-ONLY inference

Status: ACCEPTED (spec section 2; change requires a new ADR)
Superseded in part: ADR-P7-09 (2026-12-01) - the absolute "no cloud fallback, ever" holds in the app's `local-only` mode; an online fallback mode (`fallback-online`) is proposed on a later relayed request and is not yet authorized. The rest of this ADR stands.
Date: 2026-12-01 (recorded during P0)

## Decision
Inference runs only against local endpoints on loopback (Ollama, LM Studio, compatible local
APIs). No cloud provider and no cloud fallback, ever, including when a local model is missing
or fails.

## What this requires
- A missing local model is a PHASE BLOCKER, not a reason to call a cloud API.
- No code path may silently route to a hosted endpoint.

## Current state in the tree (P0 evidence)
- BOUNDARY, stated exactly: this ADR is an accepted architecture decision. It is NOT yet an
  implemented guarantee. V5 still contains cloud code paths (generativelanguage endpoint
  listing in app.js:97, CDN model loading in app2.js/app15.js). Those paths are preserved under
  ADR-005; nothing in P0 removes or blocks them, and no test yet proves that a V6 code path
  cannot reach a cloud endpoint. Treat "no cloud" today as a rule of the work, not a property
  the current code enforces.
- P0 work itself made no cloud inference calls. The browser smoke recorded zero remote
  requests under Chrome DNS blocking (TEST_EVIDENCE/P0/DIST-COMPLETENESS.md; not egress proof).
- No local model endpoint exists on the build box, so no generation phase can start here.

## Open debt (phase-owned)
- Enforcement, not just intent: gating/removal of cloud KINDS in P7 through the gate
  (MIGRATION_MAP.md), with tests that prove no cloud request even when the local model fails.
  Until those tests exist, ADR-002 is a constraint on our work, not a verified property.

## What would violate it
Any fallback to a hosted model, any "temporary" cloud call to unblock a phase, or shipping a
UI that presents cloud keys as the supported path in V6.
