# ADR-P4-01: brain adapters not rewrites

Status: DRAFT - proposed
Phase: P4 (Agent/Brain Collaboration)
Supersedes: none

## Context
V5 already has a contract, a registry, a manager, a capability system, a permission guard, a model gateway, a factory and
five reference brains. The V6 spec asks to migrate them "through adapters without dropping their properties". A rewrite
would risk exactly the loss the spec forbids, and ADR-005 already says V5 functions are preserved.

## Decision
Introduce `packages/brains` with a `BrainPort` interface (`id, version, checksum, roles, capabilities, invoke`) and one
adapter per existing brain implementation. Existing brain files are not edited. Each adapter declares a
property-preservation checklist - permission profile, capability declarations, model binding, memory isolation,
lifecycle state, version, audit hooks - and a test asserts every item for every adapter.

## Consequences
- Two call paths exist during the migration; a parity test keeps them equivalent and the old path is removed only after
  P4 acceptance.
- The checklist is per property, so adding a brain means adding its checklist row or the test fails.
- A property that V5 exposes but the port cannot express is a blocker to report, not something to drop quietly.

## Alternatives considered
- Rewrite the brains into one unified implementation: rejected - it is the loss the spec forbids and it invalidates the
  V5 evidence.
- Keep the V5 path and never adapt: rejected - the P4 deliverable (measurable collaboration, single policy point)
  cannot be met.

