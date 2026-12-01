# ADR-P6-05: local offline checks, a scan entry point, two hit kinds, a fixture policy
Status: DRAFT r2 - proposed (revised after two design reviews)
Phase: P6 (Quality Engine)
Supersedes: none

## Context
redact.js exports only `redact`; its patterns are module-local. Discovery's secret rules are skip rules for indexing, so they name the files a scan most needs. Test fixtures are full of fake keys, so "a hit fails" would fail every project with tests.

## Decision
A new scan module exports detect-mode matching over the P2 patterns (redact behaviour unchanged) and returns path, line and rule, never the value. Hit kinds: SECRET-FILE (discovery's names/patterns/dirs/extensions) and CONTENT (a pattern match in a readable file). The scan has its own read path for files discovery skips, under the same containment and size cap, detecting only. Fixture policy: fixture/test/example paths and values on a project-declared recorded allowlist downgrade to warn findings with the reason shown; anything else fails. Dependency hygiene offline: lockfile consistency, no unpinned git/http dependency, no wildcard version, a user-supplied local advisory file only if present; otherwise "no advisory database available" and no vulnerability claim. Static risk patterns are findings. Values never reach logs, the pack or errors.

## Consequences
- Nothing is called secure; the checks can fail a run.
- No network is used.

## r2 additions
- The allowlist is user-owned (actor and reason). A project-declared entry may only downgrade a hit inside a fixture/test/example path, never a production path; every downgrade is listed in the pack with rule and reason.
