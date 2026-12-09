# Forge AI — Architecture Specification (Phase 1B)

## 1. Purpose & Constraints

**Forge AI** is a browser-first, multi-provider AI software engineering workbench written in **Vanilla JavaScript** with zero mandatory backend dependencies.
Phase 1B establishes a clean layered architecture, explicit inter-module contracts, centralized error/state/storage infrastructure, and automated architectural verification—while maintaining 100% backward compatibility with the Phase 1A security baseline, DOM IDs, `localStorage` keys, and existing user workflows.

Non-negotiable design boundaries preserved in Phase 1B:
- Pure Vanilla JS loaded sequentially by `index.html` (`core/*.js`, then `app.js`–`app13.js`). `scripts/build-app.mjs` runs `vite build` and then copies the runtime assets into `dist/`; `vite.config.mjs` only sets `base: './'` so the built page also works from `file://`.
- The V5 baseline is kept in place as the classic `app*.js` and `core/*` files rather than a frozen copy. The `/original/` and `/public/assets/aistudio/` folders named by earlier phase documents are not in this repository; the phase reports that mention them are historical records and were left as written.
- API keys remain **strictly in memory** inside `Forge.security` (`_memKeys` `Map`) and are never serialized to `localStorage`, `IndexedDB`, exports, or error logs.

---

## 2. Layered Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Layer 4: Feature, Workflow & QA Extensions                              │
│  • app4.js (Memory/Export)   • app7.js (Idempotent Step Queue)          │
│  • app9.js (Test Gate + Checkpoints) • app11.js (Spec/Plan/Tasks)       │
│  • app13.js (Goldfish /review + Safe Interaction Testing)               │
├─────────────────────────────────────────────────────────────────────────┤
│ Layer 3: AI Orchestration & Context                                     │
│  • app3.js (Provider Chain, Mid-Build Handoff, Second-Opinion Collab)   │
│  • app8.js (Architect/Editor Split & SEARCH/REPLACE Diffs)              │
│  • app10.js (Symbol Extraction & Budgeted Repo Map)                     │
│  • app12.js (Step-Aware Free-Model Routing & Failure Streak Tracking)   │
├─────────────────────────────────────────────────────────────────────────┤
│ Layer 2: Core App Shell, Transport & Preview Runtime                    │
│  • app.js (UI Tabs, Settings Editor, SSE Provider Transport, assemble)  │
│  • app2.js (Sandboxed iframe Runner, checkWeb, runJs, Pyodide runPy)    │
│  • app5.js (Autonomous Run Journal & Recovery)                          │
│  • app6.js (IndexedDB Mirror)                                           │
├─────────────────────────────────────────────────────────────────────────┤
│ Layer 1: Core Infrastructure (/core/)                                   │
│  • core/forge-bus.js     → Forge.events, Forge.errors, Forge.modules    │
│  • core/forge-storage.js → Forge.security, Forge.storage, Forge.dom     │
│  • core/forge-state.js   → Forge.state, Forge.ui, Forge.{ai,preview,...}│
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Core Namespace Contracts (`globalThis.Forge`)

### 3.1 `Forge.events` (Decoupled Event Bus — `core/forge-bus.js`)
Provides `on(event, fn)`, `once(event, fn)`, `off(event, fn)`, `emit(event, payload)`, `listenerCount(event)`, and `clear()`.
- Every `on()` returns an unsubscribe function.
- `emit()` isolates listener exceptions per handler and records failures via `Forge.errors.record(..., 'EVENT_LISTENER_ERROR')` so one faulty listener never breaks sibling subscribers.

Standard domain events emitted across Forge:
- `module:registered` — fired when any `core/*` or `app*` module registers.
- `error:recorded` — fired when `Forge.errors.record` logs a normalized error.
- `vault:updated` / `vault:cleared` — fired when session API keys change.
- `project:saved` / `project:cleared` — fired on persistence or project reset.
- `files:changed`, `hist:changed`, `mem:changed`, `ui:busy`, `tab:changed`, `preview:rendered` — state & UI lifecycle events.
- `run:changed`, `queue:changed`, `checkpoints:changed` — workflow persistence events.
- `gate:passed`, `gate:held`, `gate:held-applied` — test gate lifecycle events.
- `routing:stats-updated` — model failure/success telemetry updates.

### 3.2 `Forge.errors` (Structured Error Normalization — `core/forge-bus.js`)
- `ForgeError(code, message, { recoverable, context, cause })`
- `normalizeError(err, fallbackCode, context)` — preserves `AbortError` semantics, HTTP `status`, and `retryAfter`, while passing messages through `Forge.security.redactSecrets`.
- `record(err, code, context)` — appends a redacted entry to a bounded diagnostic ring buffer (`MAX_ERROR_LOG = 50`), accessible via `getLog()` / `clearLog()`.
- `safeTry(fn, code, context)` — executes isolated callbacks (such as panel renderers) safely.

### 3.3 `Forge.security`, `Forge.storage`, `Forge.dom` (`core/forge-storage.js` + `app6.js`)
- **`Forge.security`**: Single source of truth for `_memKeys` vault (`getApiKey`, `setApiKey`, `clearApiKey`, `clearAllApiKeys`, `hasApiKey`, `maskApiKey`), `redactSecrets`, `escapeHtml`, `isSafeHttpUrl`, `UNSAFE_KEYS`, `sanitizeFilesMap`, `sanitizeHistList`, `sanitizeProjectImport`, and `sanitizeCfgForStorage`.
- **`Forge.storage`**: Unified `readJson`, `writeJson`, `readText`, `writeText` wrapping `localStorage` with structured `STORAGE_READ_ERROR` / `STORAGE_WRITE_ERROR` reporting, plus `idbGet` / `idbPut` attached by `app6.js`.
- **`Forge.dom`**: `$`, `$$`, `el`, `copyText`, and `downloadBlob` (removing duplicate `Blob` / `createObjectURL` boilerplate across `app.js`, `app4.js`, and `app7.js`).

### 3.4 `Forge.state` & `Forge.ui` (`core/forge-state.js`)
- **`Forge.state`**: Centralized reactive-friendly store holding `cfg`, `files`, `hist`, `snaps`, `mem`, `run`, `queue`, `checkpoints`, `modelStats`, `heldPatch`, and `ui` (`activeTab`, `activeFile`, `busy`), with mutators (`setFiles`, `setHist`, `setMem`, `setBusy`, `getSummary`).
- **`Forge.ui`**: Ordered settings panel registry (`registerSettingsPanel(id, order, renderFn)`, `getSettingsPanels()`, `renderSettingsPanels(container)`). This eliminates the fragile `const _sN = settings; settings = function() { ... }` monkey-patching chain across `app3.js`, `app4.js`, `app7.js`, `app9.js`, and `app11.js`.

Visual top-to-bottom Settings panel order (`#setbox`):
1. `order: 10` — `checkpoints` (`app9.js`)
2. `order: 20` — `step-queue` (`app7.js`)
3. `order: 25` — `spec-queue-import` (`app11.js` appends `#qimp` to `#qbox`)
4. `order: 30` — `project-memory` (`app4.js`)
5. `order: 40` — `providers-status` (`app3.js`)
6. Core provider cards & notes (`app.js`)

---

## 4. Security Boundaries (Preserved from Phase 1A)

1. **Zero Secret Persistence**: API keys are stripped during storage migration (`_hadPersistedKeys`) and kept exclusively in `_memKeys`. `buildProjectExport()`, `sanitizeHistList()`, `Forge.errors.record()`, and `qgo()` redact secrets before persistence or display.
2. **Isolated Sandboxed Preview (`app2.js`, `app13.js`)**: `sandboxRun()` creates an ephemeral `sandbox="allow-scripts"` iframe with per-run `fid` and cryptographic `token`, validates `event.source === iframe.contentWindow`, enforces exact origin checks, and never enables `allow-same-origin`.
3. **Non-Destructive Gate & Safe Click Testing (`app9.js`, `app13.js`)**: `gateCheck()` runs against cloned `buildGateSnapshot()` maps without mutating global `files`; `clickScript()` uses `isSafeClickTarget()` allowlist rules, element/time budgets, and form-submit blocking.
4. **XSS-Safe UI Construction**: Dynamic UI text uses `textContent` and safe element builders; prototype-pollution keys (`__proto__`, `constructor`, `prototype`) are stripped by `sanitizeFilesMap()`.

---

## 5. Extension Points Prepared for Phases 2–10

- **Phase 2 (Professional IDE)**: `Forge.state.ui.activeFile`, `Forge.events` (`files:changed`, `tab:changed`), and `Forge.dom` allow mounting an enhanced multi-file editor/tree inside `#t-code` without rewriting AI orchestration.
- **Phase 3 (Autonomous Agent Engine)**: `Forge.workflow` and `Forge.events` (`run:changed`, `queue:changed`, `gate:*`) provide structured hooks for multi-step tool execution and run recovery.
- **Phase 4 (Multi-Agent System)**: `Forge.ai.ask` and `Forge.ai.collab` already sit behind `Forge.ai`, ready to delegate to role-specialized agent pipelines.
- **Phase 5 (AST Context & Indexing)**: `Forge.ai.symbolsOf` and `Forge.ai.repoMap` expose clear replacement seams for AST/tree-sitter indexing without changing `ask()` consumers.
- **Phase 6 (Testing & Verification)**: `Forge.preview.runCheck`, `Forge.preview.clickTest`, and `Forge.workflow.gateCheck` form a clean QA contract.
- **Phase 7–10 (GitHub Read-Only, Provider Adapter, Performance, Packaging)**: `Forge.modules`, `Forge.ai.KINDS`, `Forge.storage`, and `Forge.errors` establish the adapter and diagnostics substrate.
