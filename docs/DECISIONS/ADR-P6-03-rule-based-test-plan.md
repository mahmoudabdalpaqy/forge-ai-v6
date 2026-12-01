# ADR-P6-03: the Test Plan is rule-based and lists its gaps

Status: DRAFT - proposed
Phase: P6 (Quality Engine)
Supersedes: none

## Context
Nothing says which checks a project should have, so a missing check is invisible.

## Decision
A deterministic rule table maps project type and languages to required check kinds, each resolved to a CheckSpec or an explicit gap (no-command-detected). The plan states what it does not cover. No model is involved. Defaults are conservative; a user override is a recorded waiver.

## Consequences
- Missing checks appear as gaps in the pack and block the gate for required kinds.
- The rule table is data and testable; it is a policy, not a claim about test quality.
