# ADR-P4-02: versioned handoff schema

Status: DRAFT - proposed
Phase: P4 (Agent/Brain Collaboration)
Supersedes: none

## Context
Handoffs exist today as two unrelated envelope shapes (workflow, factory). Nothing validates them as a contract, and a
reviewer cannot tell a claim from evidence.

## Decision
One versioned envelope schema, additive over the current workflow envelope, refused on unknown fields, validated on
both ends: `{schemaVersion, runId, taskId, from{role,brainId,version,checksum}, to{role,brainId?,version?}, intent,
inputs{refs[],hashes}, constraints{scopes[],budget}, claims[], evidence[], openQuestions[], requestedAction}`.
Claims and evidence are separate arrays.

## Consequences
- A reviewer can reject a claim without rejecting the work, which is what makes review useful.
- Unknown fields are refused, so a schema change is a version bump, not a silent drift.
- The factory's own review envelope is mapped onto this one; the factory keeps working through its adapter.

## Alternatives considered
- Free-form JSON with a convention: rejected - no validation, no refusal, no proof.
- Reuse the P3 journal records as handoffs: rejected - the journal is an event log, not a message contract.

## Refinement: validation matrix
Validation is a matrix, not a shape check. Refused on both ends (send and receive), each with its own typed error:
- unknown field at any level (refused, never ignored);
- missing required field; wrong type; empty string where text is required;
- `schemaVersion` not in the accepted set (one major, additive minors only);
- `from.brainId` + `from.version` that do not resolve in the registry, or a `from.checksum` that does not match the
  registry entry (after P4-05);
- `to.role` that the receiving brain does not declare;
- `inputs.hashes` missing for an input ref, or a hash that does not match the bytes the receiver reads;
- `constraints.scopes` wider than the parent envelope's scopes (delegation rule, ADR-P4-03);
- `constraints.budget` larger than the remaining parent budget;
- `evidence[]` entry without a `kind` and a `ref`;
- `requestedAction` outside the receiver's declared capabilities.
Kept deliberately separate: `claims[]` (what the sender asserts) and `evidence[]` (what supports it), so a reviewer can
reject a claim while keeping the work, and so an unsupported claim is visible as an empty evidence list rather than
implied support.
