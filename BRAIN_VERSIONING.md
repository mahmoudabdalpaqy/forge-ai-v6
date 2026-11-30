# BRAIN_VERSIONING.md

## 1. SemVer Multi-Version Model
`Forge.brain.registry` stores every version of a brain independently keyed by `brainId` + SemVer `version`, tracking `latestVersion` and an optional `pinnedVersion`.

## 2. Creating New Versions (`createBrainVersion`)
1. **Busy-Task Lock**: Checks `Forge.brain.manager.getStatus(brainId).activeTasks`. Refuses version mutation while `activeTasks > 0`.
2. **SemVer Integrity**: Accepts explicit new SemVer or auto-increments the patch component (e.g., `1.0.0 -> 1.0.1`). Rejects duplicate existing versions.
3. **Full Re-Validation**: Runs `validateBrainDefinition()` and `validateBrainSecurity()` on the complete merged contract.
4. **User Confirmation**: Requires explicit `confirmFn` / `userApproved` before writing to Registry.
5. **Sensitive Change Detection (`diffDefinitions`)**: Inspects 17 tracked fields and flags changes across `permissionProfile`, `capabilities`, `skills`, `modelRequirements`, `runtimeRequirements`, and `toolRequirements`.
6. **Security Reset on Permission Change**: Whenever `permissionProfile` changes between versions, `Forge.brain.permissions.revokeAll()` clears previously granted permissions so the user must re-review and grant them explicitly.

## 3. Version Comparison (`compareBrainVersions`)
Computes deterministic field-by-field before/after diffs between any two stored versions of a `brainId`, identifying `sensitiveChanges` and `requiresSecurityReview`.

## 4. Safe Rollback (`rollbackBrainVersion`)
1. Checks `activeTasks === 0` (locks out rollback while tasks are running).
2. Validates `targetVersion` exists in Registry.
3. Requires explicit user confirmation.
4. **Non-Destructive Pinning**: Calls `Forge.brain.registry.pinVersion(brainId, targetVersion)` so active resolution returns `targetVersion` while **all prior versions (including newer ones) remain preserved** in Registry.
5. **Permission Re-Sync**: Re-registers the target version's requested profile and revokes grants if `permissionProfile` differs from the previously active version.
6. Resets lifecycle state cleanly, appends to `forge.brain.factory.versions` history ledger (`getVersionHistory(brainId)`), and records an audit event (`rollback-version`).
