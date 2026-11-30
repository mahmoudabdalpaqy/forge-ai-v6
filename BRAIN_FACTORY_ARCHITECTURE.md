# BRAIN_FACTORY_ARCHITECTURE.md

## 1. Purpose & Architectural Position
The **Dynamic Brain Factory** (`Forge.brain.factory` in `brain/brain-factory.js`) and its integrated UI (`Forge.brain.factoryUi` in `brain/factory-ui.js`) transform Forge AI from a static set of pre-registered reference brains into an extensible platform capable of drafting, validating, security-auditing, staging, registering, versioning, and importing/exporting specialist brains dynamically.

It sits cleanly atop the existing **Phase 3 Brain Foundation** (`brain-contract.js`, `brain-registry.js`, `permission-guard.js`, `memory-manager.js`, `capability-system.js`, `model-gateway.js`, `brain-manager.js`) and **Phase 4 Reference Brains & Workbench** (`reference-brains.js`, `brain-workflow.js`, `brains-ui.js`) without replacing any module or mutating `original/`.

---

## 2. Seven-Stage Creation Lifecycle

| Stage | API Method | Responsibility | Safety Gate |
| :--- | :--- | :--- | :--- |
| **1. Request Understanding** | `createBrainDraft(input, options)` | Parses English/Arabic natural language, manual structured fields, or starter template hints. Optionally enriches non-privileged fields via local-first `Forge.models.invoke()` with deterministic offline fallback. | Strips/ignores untrusted `permissionProfile`, `securityRequirements`, `memoryProfile`; rejects executable keys & `__proto__`. |
| **2. Contract Generation** | `generateBrainContract(draftOrSpec, options)` | Produces a normalized Phase-3 Brain Contract with SemVer, 5-scope isolated memory profile, input/output schemas, and mandatory Default-Deny metadata. | Forces `defaultDeny: true`, `redactSecrets: true`, `allowCrossBrainSharing: false`. |
| **3. Structural & Compatibility Validation** | `validateBrainDefinition()`, `validateBrainCapabilities()`, `validateBrainCompatibility()`, `estimateBrainRequirements()` | Validates SemVer, schema completeness, declared vs. verified vs. live capabilities, runtime compatibility, and token/memory budgets. | Rejects >1 MB memory budgets, missing taskTypes, or invalid contracts (`INVALID_SEMVER`, `MISSING_TASK_TYPES`). |
| **4. Independent Security Review** | `validateBrainSecurity(def, options)` | Runs standalone policy audit independent of creator inputs or LLM suggestions. | Blocks executable properties, prototype pollution, `autoGrant`, `disableAudit`, `allowSecretsAccess`, unsafe `pathScopes`, disallowed permissions, secret patterns. |
| **5. Pre-Registration Verification Suite** | `testBrainDraft(def, options)` | Separates deterministic offline checks (`contract`, `security`, `capabilities`, `memory`, `conflicts`) from live environment checks (`tools-live`, `model-live`, `runtime-live`). | Never marks `readyForExecution: true` while live models or tools are offline. |
| **6. Editable Preview & Reference Review** | `prepareBrainRegistration()`, `updatePreviewDefinition()`, `cancelPreview()` | Creates a temporary preview session (`prev_<n>`) with optional bounded feedback from `core.architect`, `spec.security`, `spec.qa`, and `spec.reviewer`. | Nothing enters `Forge.brain.registry` or acquires permissions during staging. |
| **7. User-Approved Registration** | `registerGeneratedBrain(previewIdOrDef, options)` | Re-runs validation and independent security review, requires explicit confirmation (`confirmFn` / `userApproved`), registers open metadata tags, registers into `Forge.brain.registry` under Default-Deny (`0` granted permissions), initializes lifecycle, and appends audit/version entries. | Silent registration is impossible; declined confirmations cancel cleanly without side effects. |

---

## 3. Conflict & Duplication Detection
`detectConflicts(def, options)` separates **blocking errors** from **non-blocking advisories**:
- **Blocking (`DUPLICATE_BRAIN_VERSION`)**: Exact same `brainId` and `version` already exists in Registry (unless explicit overwrite option with `activeTasks === 0`).
- **Advisory (`SIMILAR_EXISTING_BRAIN`)**: Jaccard similarity >= `0.65` across `supportedLanguages`, `domains`, and `capabilities` warns the user about functional overlap without blocking legitimate differentiated specialists.
- **Advisory (`VERSION_LOWER_THAN_LATEST`, `PERMISSION_EXPANSION`, `UNAVAILABLE_TOOLS`, `LOCAL_MODEL_OFFLINE`)**: Surfaces downgrade, security-review, tool readiness, and offline local-model status transparently.

---

## 4. Open Taxonomy & Extensibility
No closed enums block user growth:
- `Forge.brain.contract.registerBrainType()` dynamically accepts arbitrary custom `brainType` values.
- `Forge.brain.capabilities.registerCapability()` registers unseen capability descriptors.
- `Forge.brain.capabilities.registerMetadata(kind, entry)` persists open-ended `languages`, `frameworks`, `domains`, and `skills` under `forge.brain.metadata`.
- Metadata labels strictly carry **zero** implicit permissions (`DEFAULT_HOST_ALLOWED_PERMISSIONS` + explicit grant flow always govern authorization).
