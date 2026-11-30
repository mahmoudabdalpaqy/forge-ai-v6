# Brain Technical Debt & Limitations — Forge AI (Phase 3)

## 1. Intentional Browser-Environment Boundaries (Honest Limitations)

1. **No OS Process / Container Isolation in Browser (`osIsolated: false`)**:
   - In pure client-side browser JS, all modules execute in the same origin realm. `brain/permission-guard.js` enforces strict logical default-deny, proxy context isolation, path traversal checks, and privilege-escalation rejection, and clearly reports `osIsolated: false`.
   - True OS-level sandboxing requires a future Worker/Process/Container adapter registered via `Forge.brain.permissions.registerIsolationAdapter()`.

2. **No Built-In OS Command / Native Compiler Execution**:
   - `terminal.execute` and `package.install` remain blocked inside the browser sandbox unless a trusted external execution bridge is attached via `setExternalExecutionGate()`.
   - Native compilers (`gcc`, `rustc`, `javac`, `dotnet`, `zig`, etc.) and external local model servers (`ollama`, `lmstudio`) are external to the browser and must be started separately by the user.

3. **LocalStorage Persistence Quota**:
   - Brain Registry metadata (`forge.brains.registry`) and per-brain Memory (`forge.brain.mem.<brainId>`) use `localStorage` with bounded size/retention eviction (`maxBytes`, `maxEntriesPerScope`). Large long-term knowledge bases or semantic embeddings should attach an IndexedDB or external Vector DB adapter via `Forge.brain.memory.registerVectorAdapter()` in future phases.

## 2. Deferred to Phase 4+ (Explicitly Out of Phase 3 Scope)

- Concrete catalogue of specialized language/domain brains (`Brain Factory` & built-in specialist packs).
- Intelligent multi-brain task planner / dispatcher / team orchestrator.
- Inter-brain negotiation protocols & full multi-team company/project management UI.
- Full Brain Management / Observability UI dashboard (Phase 3 exposes clean `Forge.brain.diagnostics` API & IDE hooks only).
- Full Vector DB / RAG embedding pipeline (only the `registerVectorAdapter()` extension point exists in Phase 3).
