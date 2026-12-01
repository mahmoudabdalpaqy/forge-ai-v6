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

