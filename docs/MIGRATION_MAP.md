# V5 -> V6 Migration Map (P0, per spec section 5 + 22)

Logical mapping of current V5 modules to the V6 target structure. This is a MAP, not a move order: no file moves before the owning phase; every move keeps the V5 facade working (ADR-005).

| V5 module (evidence: inventory) | V6 target | Phase | Notes |
|---|---|---|---|
| core/forge-bus.js (namespace, EventBus, errors, module registry) | packages/contracts + packages/persistence (event journal) | P1 | Error codes become typed; ForgeError shape pinned by characterization tests |
| core/forge-storage.js (storage, sanitization, memory-only key vault, safe DOM) | packages/persistence (repositories) + packages/policy (secret rules) | P1/P8 | Key vault stays memory-only; cloud key fields removed at P7 |
| core/forge-state.js (central state, UI registries) | packages/application (typed state ownership) | P1 | Direct target of "no undocumented wrapping/redefining" |
| core/forge-engine.js (mode detection, reply parsing) | packages/domain (decision logic stays deterministic code, not model) | P1 | Already pure; characterization exists (tests/engine) |
| core/forge-hardening.js, app15.js (safety layer, kill switches) | packages/policy | P1/P5 | Kill-switch pattern preserved |
| core/forge-tools.js, app16.js (tool switches/UI) | packages/tool-runtime (ToolRegistry) | P1/P5 | All tools through Policy Broker at P5 |
| core/forge-agent.js (run model output as DATA) | packages/agents | P4 | Safety policy stays |
| core/forge-helper-client.js (desktop helper) | apps/helper | P5/P9 | One-time scope-bound tokens at P5 |
| core/forge-roles.js (role prompts) | packages/agents (role contracts) | P4 | Honest-scope note preserved in docs |
| tools/web-tools.js | packages/tool-runtime + vendored assets | P1/P9 | jsDelivr+SRI CDN -> ADR-008 offline debt; vendor or make optional |
| tools/pc-tools.js | packages/tool-runtime (sandboxed) | P5 | Helper approvals -> Policy Broker |
| tools/game-templates.js, game-tools.js | packages/templates | P2 | Templates need manifests + acceptance tests (V6 section 3) |
| app.js..app14.js (UI + feature modes + REBIND CHAIN) | apps/renderer (React UI) calling Use Cases only | P1-P4 | 6-deep ask rebind chain = highest-risk migration; characterization pins behavior before any move; rebinds replaced by typed services |
| app6.js (IndexedDB + CLOUD KINDS config) | packages/persistence + packages/model-runtime | P7/P8 | Cloud KINDS + key fields REMOVED at P7 (STRICT LOCAL-ONLY); preserved until then per ADR-005 |
| app10.js (repo map/context budget) | packages/project-intelligence (Retrieval) | P2 | DONE-IN-PARALLEL: new package built additively; app10.js NOT yet rewired to it (adoption pending) |
| app12.js (free-model routing, cheapFirst local-first) | packages/model-runtime (local router) | P7 | Local-first ordering already present; cloud entries removed at P7 |
| app9.js (gate: temp copy + staticErrs + runCheck) | packages/quality (gates) + packages/sandbox | P5/P6 | Temp-copy is NOT a sandbox (V6 12); OS isolation adapter at P5 |
| app2.js (preview sandbox, Pyodide, runPy) | apps/renderer preview (separated sandbox) | P1/P9 | Pyodide CDN -> offline debt ADR-008 |
| app13.js (click-test automation) | packages/quality (browser E2E adapter) | P6 | |
| editor/* (IDE state, diagnostics, Monaco adapter, shell) | apps/renderer IDE | P1 | Monaco is already vendored offline (keep) |
| brain/* (contract, permission-guard, memory, model-gateway, registry, capabilities, manager, reference brains, workflow, factory, skills) | packages/agents + packages/model-runtime | P4/P7 | model-gateway local-first adapters (Ollama/LM Studio) are the P7 foundation; brain import/export gets checksum/untrusted handling per data model |
| visuals.js | apps/renderer assets | P9 | No network (compliant) |
| tests/ (27 files, 131 + 22 characterization) | tests/ (unit/integration/security/architecture/characterization) | ongoing | Suite 153/153 at P0 |

## V6 core load path (P1)
`packages/contracts` + `packages/core` (registry, ownership, facade) are bundled by `scripts/build-v6-core.mjs` into `core/forge-v6-core.bundle.js` (generated, do not edit) and installed by `core/forge-v6-loader.js`, which `index.html` loads after app16.js. The facade adds `forge.v6`; it does not move or rewrite V5 code. One V5 write path (IDE file writes in editor/editor-state.js) now goes through the gated `forge.v6.ownedState`.

## Cross-cutting debt items found during P0 (owned by phases, not waived)
- Cloud provider config (Gemini/Cerebras/Groq/OpenRouter/Mistral in KINDS) + Settings key fields -> P7 removal, STRICT LOCAL-ONLY.
- CDN dependencies (jsDelivr libs in web-tools/app2, Pyodide) -> ADR-008 offline (P1/P9).
- Implicit-global rebind chain (ask x6, chainList x2, specStage, send, stream, failIt) -> P1 typed ownership.
- Forward references app.js -> app2.js (runPy/runJs/busy) -> P1 module boundaries.
- 93 tsc typing gaps + 29 TS2630 (documented; gates block new; fixes ride the P1 migration of each file).
- Windows script compat (clean/CI now node-based; full Windows validation gate OPEN - no Windows env here).
