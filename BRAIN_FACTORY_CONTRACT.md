# BRAIN_FACTORY_CONTRACT.md

## 1. Contract Compatibility with Phase 3
Every brain produced by `Forge.brain.factory.generateBrainContract()` conforms strictly to `Forge.brain.contract.validateBrainContract()` in `brain/brain-contract.js` and adds Factory-specific structural invariants checked by `validateBrainDefinition()`.

## 2. Required Contract Sections
| Section | Fields | Factory Enforcement |
| :--- | :--- | :--- |
| **Identity** | `brainId`, `name`, `displayName`, `description`, `version`, `brainType`, `category` | Valid SemVer required (`INVALID_SEMVER`); secret redaction applied to display fields. |
| **Open Specialties** | `supportedLanguages[]`, `frameworks[]`, `domains[]`, `skills[]`, `capabilities[]`, `taskTypes[]` | Non-empty `capabilities[]` and non-empty `taskTypes[]` required (`MISSING_TASK_TYPES`). Open-ended arrays allow unseen domains/languages (e.g., `zig`, `mojo`, `accounting`). |
| **Model Requirements** | `preferLocal`, `allowCloud`, `minContextTokens`, `requiredCapabilities[]`, `preferredProviders[]`, `fallbackPolicy`, `required?` | Defaults to `preferLocal: true`, `allowCloud: false`, `fallbackPolicy: 'local-only'`. |
| **Tool Requirements** | `required[]`, `optional[]`, `capabilityToolMap` | Cross-checked against `Forge.brain.capabilities` (`validateBrainCapabilities`). Missing declared tools fail contract alignment; unavailable live tools keep capability in `Verified` state only. |
| **Runtime Requirements** | `target`, `isolationLevel`, `runtimes[]` | Defaults to `target: 'browser-sandbox'`, `isolationLevel: 'soft-sandbox'`. Unsupported targets downgrade readiness honestly (`EXTERNAL_RUNTIME_REQUIRED`). |
| **Permission Profile** | `permissions[]`, `pathScopes[]`, `requireConfirmationFor[]`, `crossBrainShare` | Treated strictly as **requested** permissions. `autoGrant` / `granted` keys are forbidden. Host ceiling (`DEFAULT_HOST_ALLOWED_PERMISSIONS`) enforced independently. |
| **Memory Profile** | `enabled`, `scopes[]`, `maxEntriesPerScope`, `maxBytes`, `retentionMs`, `allowCrossBrainSharing` | 5 isolated scopes (`identity`, `knowledge`, `workingContext`, `taskHistory`, `preferences`). `maxBytes <= 1048576` (1 MB) and `allowCrossBrainSharing: false` enforced by default. |
| **I/O & Security** | `inputSchema`, `outputSchema`, `qualityRequirements`, `securityRequirements`, `lifecycleConfiguration`, `metadata` | `inputSchema` & `outputSchema` required. `securityRequirements` always enforces `{ defaultDeny: true, redactSecrets: true }`. `metadata.createdBy = 'brain-factory'`, `phase = 5`. |

## 3. Public Factory API Surface (`Forge.brain.factory`)
- Drafting & Generation: `createBrainDraft`, `generateBrainContract`
- Verification: `validateBrainDefinition`, `validateBrainSecurity`, `validateBrainCapabilities`, `validateBrainCompatibility`, `estimateBrainRequirements`, `detectConflicts`, `testBrainDraft`, `consultReferenceBrains`
- Preview & Registration: `prepareBrainRegistration`, `updatePreviewDefinition`, `getPreview`, `cancelPreview`, `registerGeneratedBrain`
- Versioning & Portability: `createBrainVersion`, `compareBrainVersions`, `rollbackBrainVersion`, `getVersionHistory`, `exportBrainDefinition`, `importBrainDefinition`
- Templates & Status: `listTemplates`, `getTemplate`, `saveTemplate`, `deleteTemplate`, `getFactoryStatus`
