# P4 - Agent/Brain Collaboration: design (DRAFT, no code)

Status: DRAFT for review. Nothing in this document is implemented. No code is written on top of P3 until P3 is accepted,
and no P4 code is merged before this design and its ADRs are accepted.

Scope from the V6 spec (P4, "Agent/Brain Collaboration"):
1. Migrate Brain Factory and the current brains through adapters without dropping their properties.
2. Define role contracts, a handoff schema and a review protocol.
3. Add delegation rules with context and permission boundaries.
4. Run an independent reviewer, as separate from the writer as possible.
5. Measure multi-role quality against a single-agent baseline.
6. Add lifecycle, version and checksum for brains and skills.
Deliverable in the spec's words: measurable collaboration, and no tool bypasses the Policy Broker.

## What already exists in V5 (and is therefore migrated, not rebuilt)
- `brain/brain-contract.js` - the brain contract schema, open type/capability registries, strict validator.
- `brain/brain-registry.js` - contract-enforced registration, multi-versioning, search by capability/language/domain,
  soft-disable without delete, persistence with corruption recovery, zero implicit trust.
- `brain/permission-guard.js` - default-deny permission profiles, escalation blocker, path confinement, OS-execution
  authorization gate, destructive-confirmation guard, audit log.
- `brain/capability-system.js` - declared vs verified vs available capabilities, checked against tool, permission,
  runtime and model prerequisites.
- `brain/model-gateway.js` - local-first adapters, no automatic local-to-cloud fallback, health checks.
- `brain/brain-manager.js` - lifecycle state machine, isolated execution context, bounded concurrency, diagnostics,
  project/IDE workspace bridge.
- `brain/brain-workflow.js` - a bounded multi-brain runner that exchanges schema-validated envelopes, keeps per-brain
  memory isolated, and never applies edits without explicit user confirmation. Explicitly NOT an unbounded orchestrator.
- `brain/reference-brains.js` - architect, frontend, security, QA and reviewer brains; registration never grants
  permissions.
- `brain/brain-factory.js` - 7-stage creation pipeline, taxonomy/metadata, templates, independent security validation,
  SemVer versioning with rollback, conflict detection, safe import/export, bounded reference-brain review.

## What is genuinely missing today (the real P4 work)
- No content checksum/integrity for brains or skills: `brain/*.js` has versioning but no hash, so "the brain that
  reviewed this" cannot be pinned to bytes.
- No single handoff schema shared by every role: the workflow has envelopes, the factory has its own review envelope,
  and neither is a versioned contract with a validator others can depend on.
- No measured multi-role baseline: nothing compares multi-role output with a single-agent run on the same task.
- No reviewer independence guarantee: nothing prevents the same brain instance, model endpoint or context from writing
  and reviewing.
- No Policy Broker as a single decision point: the permission guard is authoritative where it is called, but nothing
  proves every tool path goes through it.

## Design

### 1. BrainPort adapter (ADR-P4-01)
A thin `packages/brains` layer defines `BrainPort` - `{ id, version, checksum, roles, capabilities, invoke(envelope) }` -
and adapters wrap existing implementations: the registry entry + manager lifecycle + model gateway call. No existing
brain file is rewritten. A property-preservation checklist (permission profile, capability declarations, model binding,
memory isolation, lifecycle state, version, audit hooks) is asserted per adapter by a test that fails when a property is
dropped.

### 2. Role contracts and handoff schema (ADR-P4-02)
One versioned envelope schema, validated on both ends: `{ schemaVersion, runId, taskId, from: {role, brainId, version,
checksum}, to: {role, brainId?, version?}, intent, inputs: {refs[], hashes}, constraints: {scopes[], budget}, claims[],
evidence[], openQuestions[], requestedAction }`. Claims and evidence are separate arrays so a reviewer can reject a claim
without rejecting the work. The schema is additive over the workflow's current envelopes; unknown fields are refused, not
ignored.

### 3. Delegation rules and boundaries (ADR-P4-03)
Delegation is a policy decision, not a convention: `canDelegate(from, to, action)` is evaluated by the same broker that
authorizes tools, and a delegation envelope carries the scopes and budget it is allowed to pass on. A delegate can never
receive a scope its parent did not hold, and a handoff that widens scope is refused with a typed error. Context is
bounded per role by an explicit budget (tokens and refs), so a reviewer sees the claim, the diff and the evidence, not
the writer's whole reasoning.

### 4. Independent review (ADR-P4-04)
A review is admissible only when independence holds on three axes: different brain instance, different model endpoint
where one is available, and no shared mutable context. The reviewer receives the envelope, not the writer's memory.
Independence is recorded in the review result (`independence: {instance, endpoint, context}`), and a review that cannot
establish it is labelled `self-review` and cannot satisfy a gate that requires independent review.

### 5. Lifecycle, version, checksum (ADR-P4-05)
Every brain and skill gets an immutable content hash over its canonical definition (same `canonical` contract as P3),
recorded in the registry entry and in every envelope that names it. Version bumps are SemVer with the factory's existing
rules; a rollback restores bytes that hash to the recorded value, and a mismatch refuses the rollback. Soft-disable stays
as it is: disabled is not deleted.

### 6. Measurement (ADR-P4-06)
A benchmark harness runs the same task set through (a) single agent and (b) the multi-role pipeline, on the same local
model endpoint, with the same budgets, and reports task success, defect escape rate, review findings accepted vs
rejected, wall time and token cost. The task set is held out from any prompt tuning, the harness is in the repo, and
results are reported with the harness version and the exact model identifiers. A claim like "multi-role is better" is
only allowed with those numbers attached; otherwise the result is "not measured".

## Interfaces (draft, to be fixed by ADR-P4-02/03)
- `packages/brains`: `createBrainPort`, `listBrains`, `invokeBrain`.
- `packages/collab`: `validateEnvelope`, `createHandoff`, `canDelegate`, `runReview`.
- Both pure, both inside the same purity gate as `packages/planning` (no ambient globals, no network, injected deps).

## Non-goals for P4
- No sandbox or OS isolation (P5), no quality/test engine (P6), no model-runtime rewrite (P7).
- No autonomous execution: applying edits still needs the user's confirmation.
- No new cloud anything; local-only inference stays strict.

## Test strategy (before any code)
- Adapter parity: for each migrated brain, a test asserts the preserved-property checklist and that an invocation
  through the port produces the same normalized request the direct path produced.
- Schema: valid/invalid envelope matrix, unknown-field refusal, version mismatch refusal, scope-widening refusal.
- Independence: a review that shares an instance/endpoint/context is labelled self-review and cannot pass an
  independent gate.
- Checksum: tampered brain bytes fail to load; rollback to a mismatching hash is refused; disabled brains are not
  deleted.
- Measurement harness: runs offline against a stub brain set, so the harness itself is tested without a model.
- Every gate auto-discovers new files (test glob, syntax, lint/tsc, build/dist) and each gate is proven to fire with a
  deliberate failing probe.

## Decisions recorded (2026-12-01)
These are the builder's calls under the main agent's instruction to keep moving through the phases without asking again;
they are not the user's own words and no repo document can make them so (payment,
publishing and secrets are the exceptions). They are recorded here so the design and the ADRs match, and they are not
attributed to the user as his own words.

1. Benchmark: a stub-based harness NOW, with every result labelled "harness only, quality NOT measured". Real local-model
   runs happen in the final qualification on his own device. So P4-06 ships the harness and the honesty label, not a
   quality claim.
2. Reviewer independence: "different instance + fresh context" is accepted, with the limitation stated in every review
   result and in the docs. An independent model endpoint is never claimed; with one local endpoint it usually cannot
   exist.
3. Arabic copy: not a P4 concern. P4 UI stays minimal and language polish is deferred.

## Risks
- Migration by adapter can silently drop a property; the checklist test is the only defence, so it must be per-property,
  not per-brain.
- "Measurable" can be gamed by a small task set; the held-out rule and the harness version are what make the claim
  honest.
- Independence is easy to fake with a fresh object on the same endpoint; the limitation must be stated in the result,
  not assumed away.
