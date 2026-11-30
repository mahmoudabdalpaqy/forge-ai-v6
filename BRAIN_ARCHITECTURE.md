# Brain Architecture — Forge AI (Phase 3)

## 1. Strategic Overview

Phase 3 establishes the **Dynamic Multi-Brain Foundation** inside Forge AI without altering or rewriting existing chat/builder flows (`app.js`–`app13.js`), `core/*`, `editor/*`, or `original/*`.

All Phase 3 modules reside under `/brain/` in strict dependency order, register in `Forge.modules`, and expose a cohesive API under `Forge.brain` and `Forge.models`:

```
core/forge-bus.js        -> Forge.events, Forge.errors, Forge.modules
core/forge-storage.js    -> Forge.security, Forge.storage, Forge.dom
core/forge-state.js      -> Forge.state, Forge.ui
editor/editor-state.js   -> Forge.ide.workspace
editor/diagnostics.js    -> Forge.ide.diagnostics
        │
        ▼
1. brain/brain-contract.js     -> Forge.brain.contract
2. brain/permission-guard.js   -> Forge.brain.permissions, Forge.brain.audit
3. brain/brain-memory.js       -> Forge.brain.memory
4. brain/model-gateway.js      -> Forge.models, Forge.brain.models
5. brain/brain-registry.js     -> Forge.brain.registry
6. brain/capability-system.js  -> Forge.brain.capabilities
7. brain/brain-manager.js      -> Forge.brain.manager, Forge.brain.diagnostics,
                                  Forge.brain.project, Forge.brain.STATES
```

## 2. Pre-Implementation Conflict & Integration Analysis

| Existing Component | Integration Strategy | Conflict Prevented |
|---|---|---|
| `Forge.events` & `Forge.errors` (`core/forge-bus.js`) | Phase 3 emits `brain:*` and `model:*` events on `Forge.events` and normalizes errors via `Forge.errors.record`. | Avoids creating a second EventBus; preserves listener exception isolation. |
| `Forge.security` & `Forge.storage` (`core/forge-storage.js`) | Registry and Brain Memory persist via `Forge.storage.readJson/writeJson`; all errors, logs, diagnostics, and bridge reads redact secrets via `Forge.security.redactSecrets`. | Prevents leaking session API keys or duplicating storage adapters. |
| `Forge.ide.workspace` (`editor/editor-state.js`) | `Forge.brain.project` routes file/project read/write/delete operations through `Forge.ide.workspace` and `Forge.state.replaceFiles`. | Prevents creating a competing file store or bypassing unsaved draft state. |
| `Forge.ide.diagnostics` (`editor/diagnostics.js`) | `Forge.brain.diagnostics.getIdeDiagnosticHooks()` formats unhealthy brain alerts cleanly for future IDE Problems ingestion. | Zero dummy diagnostics; zero edits needed to working Phase 2 files. |
| Legacy `ask` / `stream` / `KINDS` (`app.js`–`app13.js`) | Left intact for user Discuss / Architect / Build workflows while `brain/model-gateway.js` decouples Brain LLM calls cleanly. | Zero regression in existing user chat and Build/Preview UX. |

## 3. Open-Ended Extensibility Guarantees

1. **No Static Language/Domain Ceiling**: `supportedLanguages`, `frameworks`, `domains`, `skills`, and `capabilities` are open string arrays validated dynamically—supporting Python, C++, TypeScript, Rust, Zig, COBOL, Flutter, Cybersecurity, QA, Database, DevOps, or future custom specialties without changing core code.
2. **Dynamic Brain Types**: `Forge.brain.contract.registerBrainType(id, meta)` allows adding new brain classifications beyond `language`, `domain`, `engineering`, and `custom`.
3. **Custom Capabilities & Tools**: `Forge.brain.capabilities.registerCapability(def)` and `setToolAvailable(name, bool)` allow future phases and plugins to advertise capabilities dynamically.
4. **Decoupled Model Adapters**: `Forge.models.registerAdapter(adapter)` allows adding new local or optional cloud adapters without touching brain definitions.

## 4. Boundaries Between Implemented Code, Expansion Interfaces & External Runtimes

- **Implemented in Phase 3**: Contract schema & validator, multi-version Registry + search + safe persistence, Lifecycle state machine + bounded concurrency, Default-deny Permission Guard + path confinement + audit log, 5-scope isolated Brain Memory + checksum integrity + eviction, Local-First Model Gateway + health checks + anti-silent-fallback guardrail, Capability readiness tiers (`declared`/`verified`/`available`), Observability diagnostics, and Authorized Project/IDE bridge.
- **Expansion Interfaces (Ready for Phase 4+)**:
  - `Forge.brain.permissions.registerIsolationAdapter()` (for future Web Worker / OS Process / Container runtimes).
  - `Forge.brain.permissions.setExternalExecutionGate()` (for an independent future runtime command broker).
  - `Forge.brain.memory.registerVectorAdapter()` (for future semantic / Vector DB indexing without rewriting Brain Memory).
  - `Forge.brain.diagnostics.getIdeDiagnosticHooks()` (for IDE UI integration).
- **External Runtime / Model Dependencies**: Local LLMs (`Ollama`, `LM Studio`, `openai-local`), native compilers/test runners (`cargo`, `pytest`, `gcc`, etc.), and consented cloud APIs are external to the browser and must be verified via probes rather than assumed available.
