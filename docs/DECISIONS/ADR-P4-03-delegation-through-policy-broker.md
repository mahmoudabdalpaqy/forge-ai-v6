# ADR-P4-03: delegation through policy broker

Status: DRAFT - proposed
Phase: P4 (Agent/Brain Collaboration)
Supersedes: none

## Context
The spec's P4 deliverable ends with "no tool bypasses the Policy Broker". Today the permission guard is authoritative
where it is called, but nothing proves every path calls it, and delegation has no scope rules at all.

## Decision
Delegation is a policy decision evaluated by the same broker that authorizes tools: `canDelegate(from, to, action)`, with
the envelope carrying the scopes and budget it may pass on. A delegate can never receive a scope its parent did not
hold; widening is refused with a typed error. Per-role context budgets bound what a delegate sees (tokens and refs).

## Consequences
- A direct tool-registry call that skips the broker becomes a detectable defect rather than a design choice; a test
  enumerates tool entry points and fails on any that bypass it.
- Role boundaries become data (scopes, budgets), so they can be tested without a model.
- Delegation chains are bounded by construction: no scope growth means no escalation by depth.

## Alternatives considered
- Convention plus review: rejected - the deliverable is a structural guarantee, not a habit.
- Per-role hard-coded allowlists: rejected - they drift from the registry and cannot express a delegated subset.

