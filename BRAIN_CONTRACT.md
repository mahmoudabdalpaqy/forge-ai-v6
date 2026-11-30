# Brain Contract Specification — Forge AI (Phase 3)

Module: `brain/brain-contract.js` (`Forge.brain.contract`)

## 1. Contract Fields

Every Brain registered in Forge AI must provide a pure JSON-serializable metadata definition (functions and prototype-pollution keys `__proto__`, `constructor`, `prototype` are rejected).

| Field | Required | Type / Rule | Description |
|---|---|---|---|
| `brainId` | Yes | `/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/i` (<= 128 chars) | Unique identifier (e.g. `lang.python`, `domain.security`, `lang.zig`). |
| `name` | Yes | Non-empty `string` | Machine name. |
| `displayName` | Yes | Non-empty `string` | Human-readable label. |
| `description` | Yes | Non-empty `string` | Scope and engineering purpose. |
| `version` | Yes | Strict SemVer (`MAJOR.MINOR.PATCH[-pre][+build]`) | Enables multi-version coexistence in Registry. |
| `brainType` | Yes | Registered type (`language`, `domain`, `engineering`, `custom`, or via `registerBrainType`) | Extensible classification. |
| `category` | Yes | Non-empty `string` | Domain or stack grouping. |
| `supportedLanguages` | Optional | `string[]` | Open list of programming languages. |
| `frameworks` | Optional | `string[]` | Open list of frameworks/SDKs. |
| `domains` | Optional | `string[]` | Engineering domains (`backend`, `security`, `qa`, etc.). |
| `skills` | Optional | `string[]` | Specific competencies (`type-hints`, `owasp`, etc.). |
| `capabilities` | Yes | Non-empty `string[]` | Declared capabilities (built-in or custom). |
| `modelRequirements` | Yes | Object (`preferLocal`, `allowCloud`, `minContextTokens`, `preferredProviders`, `fallbackPolicy`) | Defaults to `preferLocal: true`, `allowCloud: false`, `fallbackPolicy: 'local-only'`. |
| `toolRequirements` | Yes | `{ required: string[], optional?: string[], capabilityToolMap?: Record<string, string[]> }` | Verified against declared capabilities. |
| `runtimeRequirements` | Yes | `{ target, isolationLevel?, runtimes?: string[] }` | `target` in `browser-sandbox`, `web-worker`, `wasm`, `local-process`, `container`, `external-runtime`, `none`. |
| `permissionProfile` | Yes | `{ permissions: string[], pathScopes?: string[], requireConfirmationFor?: string[] }` | Every permission must exist in `Forge.brain.permissions.PERMISSIONS`. |
| `memoryProfile` | Optional | `{ enabled?, scopes?, maxEntriesPerScope?, maxBytes?, retentionMs?, allowCrossBrainSharing? }` | Per-brain isolation policy. |
| `inputSchema` | Yes | `{ type: string, required?: string[], properties?: object }` | Expected task payload structure. |
| `outputSchema` | Yes | `{ type: string, required?: string[], properties?: object }` | Expected output structure. |
| `taskTypes` | Optional | `string[]` | Supported task verbs. |
| `qualityRequirements` | Optional | `object` | Quality gates expected by caller. |
| `securityRequirements` | Optional | `object` | Additional policy flags. |
| `lifecycleConfiguration` | Optional | `{ initTimeoutMs?, healthCheckIntervalMs?, maxConcurrentTasks?, autoRecover? }` | Concurrency and lifecycle limits. |
| `metadata` | Optional | `object` | Author/license/tags metadata. |

## 2. Example: Adding & Discovering a New Brain Dynamically (Zero Core Edits)

```js
// 1. Optional: register a brand-new brain type or custom capability
Forge.brain.contract.registerBrainType('systems-experimental', {
  label: 'Experimental Systems Languages',
});
Forge.brain.capabilities.registerCapability({
  id: 'zig.comptime.audit',
  label: 'Zig Comptime Safety Audit',
  requiredPermissions: ['file.read'],
});

// 2. Register the Brain Definition via Registry (Default-Deny remains active!)
Forge.brain.registry.register({
  brainId: 'lang.zig',
  name: 'zig-systems-brain',
  displayName: 'Zig Low-Level Specialist',
  description: 'Audits and generates safe Zig 0.13 systems code.',
  version: '0.1.0',
  brainType: 'systems-experimental',
  category: 'native-systems',
  supportedLanguages: ['zig'],
  domains: ['embedded', 'os'],
  skills: ['comptime', 'allocators'],
  capabilities: ['code.generate', 'zig.comptime.audit'],
  modelRequirements: { preferLocal: true, allowCloud: false, fallbackPolicy: 'local-only' },
  toolRequirements: { required: ['ide-workspace'] },
  runtimeRequirements: { target: 'browser-sandbox', isolationLevel: 'soft-sandbox' },
  permissionProfile: { permissions: ['project.read', 'file.read', 'model.invoke'] },
  inputSchema: { type: 'object', required: ['prompt'] },
  outputSchema: { type: 'object', required: ['code'] },
});

// 3. Discover by language or capability without changing any core/brain file
const zigBrains = Forge.brain.registry.findByLanguage('zig');
const capMatches = Forge.brain.capabilities.discover('zig.comptime.audit');
```
