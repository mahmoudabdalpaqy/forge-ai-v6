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
lifecycle state, version, audit hooks. Corrected after review: the checklist is enforced by the port and the adapter
(a definition missing a preserved property is refused), and the tests exercise one fixture per property today, not every
item against each of the five reference brains.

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

## Refinement: the checklist, grounded in the real contract
The checklist is not invented; every row is a field the V5 code already enforces, so a dropped property is visible.
`brain/brain-contract.js` validates `brainType`, `modelRequirements.requiredCapabilities`, `toolRequirements.required` /
`.optional`, `runtimeRequirements.target` and the capability-to-tool cross-check; `brain/brain-registry.js` keeps, per
brain id, `{latestVersion, pinnedVersion, disabled, disabledReason, versions}` under the storage key
`forge.brains.registry`; `brain/brain-manager.js` owns the lifecycle state and the isolated execution context;
`brain/model-gateway.js` owns the model binding and its no-fallback rule; `brain/permission-guard.js` owns the profile and
the audit trail.

Per-adapter checklist, one test row each:
1. `brainType` and capability declarations survive (contract-valid after the round trip).
2. `toolRequirements.required`/`.optional` survive unchanged (no widening, no dropping).
3. `runtimeRequirements.target` survives.
4. Permission profile is identical after the round trip, and the port cannot register a profile itself.
5. Model binding is identical, and the port cannot introduce a cloud endpoint (gateway's no-fallback rule holds).
6. Lifecycle state transitions go through the manager, not around it.
7. Memory isolation: two instances of the same brain do not share a memory object.
8. Version and (after P4-05) checksum are carried on the port and reported on every invocation.
9. Audit hooks still fire: an invocation produces the same audit record shape as the direct path.
10. Parity: the normalized request the gateway receives through the port equals the one the direct path produced for the
    same envelope and inputs.

Reference brains to cover first, from `brain/reference-brains.js`: architect, frontend, security, QA, reviewer.
