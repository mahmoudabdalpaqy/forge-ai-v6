# ADR-P4-05: brain and skill checksums

Status: DRAFT - proposed
Phase: P4 (Agent/Brain Collaboration)
Supersedes: none

## Context
Brains and skills are versioned (registry multi-versioning, factory SemVer with rollback) but nothing hashes their
content, so a version label does not prove the bytes, and a rollback cannot prove it restored what it claims.

## Decision
Every brain and skill definition gets an immutable content hash over its canonical form (same canonical contract as P3),
stored in the registry entry and carried in every envelope that names it. SemVer rules stay as the factory defines them.
A rollback restores bytes and verifies the hash; a mismatch refuses the rollback. Soft-disable remains non-destructive.

## Consequences
- "Which brain reviewed this" becomes answerable from the envelope alone.
- Tampered definitions fail to load instead of loading silently.
- Skills inherit the same treatment, so a skill change is as visible as a brain change.

## Alternatives considered
- Trust the version string: rejected - it is a label, not a proof.
- Hash at import time only: rejected - it does not pin what actually ran.

