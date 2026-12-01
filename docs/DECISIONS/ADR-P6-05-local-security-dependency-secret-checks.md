# ADR-P6-05: security, dependency and secret checks are local and offline

Status: DRAFT - proposed
Phase: P6 (Quality Engine)
Supersedes: none

## Context
The app is local-only; advisory lookups need a network. P2 already has secret-shape patterns for redaction.

## Decision
Secret scan in detect mode using P2 patterns and discovery's secret-file rules: a hit fails the check and reports path and line only, never the value. Dependency hygiene offline: lockfile present and consistent, no unpinned git/http dependency, no wildcard version, optional comparison with a user-supplied local advisory file. Without an advisory source the report says so and makes no vulnerability claim. Static risk patterns are warnings.

## Consequences
- Nothing is called secure; the checks can fail a run.
- No network is used by any check.
