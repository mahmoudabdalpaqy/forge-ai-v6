# Phase 3 Changelog — Dynamic Multi-Brain Foundation

## Added Modules (`/brain/`)
- `brain/brain-contract.js`: Extensible Brain Contract schema, SemVer & identifier checks, open brain type registry (`registerBrainType`), prototype/function injection scanner, capability-tool alignment validator, and `validateBrainContract` / `normalizeBrainDefinition`.
- `brain/permission-guard.js`: Default-deny permission profiles, `PERMISSIONS` catalog, self/cross-brain privilege escalation prevention, path confinement & traversal checks, independent OS execution gate (`setExternalExecutionGate`), mandatory user confirmation for destructive actions, capped redacted Audit Log (`Forge.brain.audit`), and honest `IsolationBoundary` descriptor.
- `brain/brain-memory.js`: Per-brain isolated 5-scope memory (`identity`, `knowledge`, `workingContext`, `taskHistory`, `preferences`), permission enforcement, explicit opt-in `shareWith()`, retention/size eviction, FNV-1a `_integrity` tampering detection, secret redaction, and `registerVectorAdapter()` hook.
- `brain/model-gateway.js`: Decoupled `Forge.models` gateway with built-in local-first adapters (`ollama`, `lmstudio`, `openai-local`), optional consented cloud adapters (`gemini`, `groq`, `openrouter`), live HTTP `checkHealth()`, timeout handling, and strict zero-silent-local-to-cloud fallback guardrail.
- `brain/brain-registry.js`: Dynamic multi-version Brain Registry (`register`, `unregister`, `get`, `list`, `getVersions`, `findByCapability`, `findByLanguage`, `findByDomain`, `findBySkill`, `findByRuntime`, `search`, `disableDefinition`, `enableDefinition`), duplicate version protection, and safe persistence/corrupt-storage recovery.
- `brain/capability-system.js`: Open capability catalog distinguishing `declared`, `verified`, and `available` capabilities dynamically across tools, permissions, runtime, and model state.
- `brain/brain-manager.js`: Explicit Lifecycle state machine (`registered` through `disposed`), isolated execution contexts, `maxConcurrentTasks` concurrency guard, `initialize`/`activate`/`pause`/`resume`/`disable`/`reset`/`dispose`/`healthCheck`/`recover`/`runWithContext`, `Forge.brain.diagnostics` observability API + IDE hook, and permission-checked `Forge.brain.project` bridge over `Forge.ide.workspace`.

## Modified Files
- `index.html`: Appended the 7 `/brain/*.js` scripts after `editor/ide-shell.js`.
- `vite.config.ts`: Included `brain` directory in production `dist/` copy step.
- `tests/helpers/fixtures.js`: Added the 7 `/brain/*.js` scripts to `FORGE_SCRIPTS`.
- `scripts/check-syntax.mjs`: Added `/brain/*.js` and `/tests/brain/*.test.js` syntax checks.
- `package.json`: Added `"test:brain"` and included `tests/brain/*.test.js` in `"test"`.

## Added Tests & Documentation
- `tests/brain/contract-registry.test.js`
- `tests/brain/lifecycle-capabilities.test.js`
- `tests/brain/security-memory.test.js`
- `tests/brain/model-gateway-integration.test.js`
- `BRAIN_ARCHITECTURE.md`, `BRAIN_CONTRACT.md`, `BRAIN_SECURITY.md`, `BRAIN_LIFECYCLE.md`, `MODEL_GATEWAY.md`, `BRAIN_TECHNICAL_DEBT.md`, `PHASE_3_CHANGELOG.md`, `PHASE_3_REPORT.md`
