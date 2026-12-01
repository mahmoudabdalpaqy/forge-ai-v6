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

## Refinement: where the hash lives
The hash is computed over the canonical form of the definition (the same canonical contract P3 uses: no ambient
globals, exotic values refused) and stored per version in the registry record under `forge.brains.registry`, alongside the
existing `{latestVersion, pinnedVersion, disabled, versions}` shape, so a version label and its bytes are recorded
together. Skills get the same treatment through `brain/skill-registry.js`. Every envelope that names a brain carries the
checksum, so a review result is pinned to the exact bytes that produced it. A load whose recomputed hash differs from the
recorded one is refused with a typed error; a rollback to a version whose bytes do not hash to its recorded value is
refused rather than silently "restored". Soft-disable stays as it is: `disabled` is a flag, never a delete.
