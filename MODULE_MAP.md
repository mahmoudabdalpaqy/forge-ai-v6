# Forge AI — Module Map (Phase 1B)

## 1. Script Load Order (`index.html`)

Scripts execute sequentially in the global browser scope (and in the `node:vm` test harness via `tests/helpers/fixtures.js`):

```
core/forge-bus.js
  └─▶ core/forge-storage.js
        └─▶ core/forge-state.js
              └─▶ app.js ─▶ app2.js ─▶ app3.js ─▶ app4.js ─▶ app5.js ─▶ app6.js
                    └─▶ app7.js ─▶ app8.js ─▶ app9.js ─▶ app10.js ─▶ app11.js ─▶ app12.js ─▶ app13.js
```

---

## 2. Module Inventory

| Module | Layer | Primary Responsibility | Key Exports / Namespace Bindings | Storage / State Owned |
|---|---|---|---|---|
| `core/forge-bus.js` | `core` | Central `Forge` namespace, `EventBus`, `ForgeError` normalization, 50-entry redacted error log, module registry | `Forge.events`, `Forge.errors`, `Forge.modules` | In-memory listeners `Map`, `registry` `Map`, `errorLog` ring buffer |
| `core/forge-storage.js` | `core` | Memory-only API key vault, secret redaction, input/file/config sanitization, `localStorage` JSON/text wrapper, DOM & Blob helpers | `Forge.security`, `Forge.storage`, `Forge.dom` | `_memKeys` `Map` (never persisted) |
| `core/forge-state.js` | `core` | Centralized state container & ordered Settings panel registry | `Forge.state`, `Forge.ui`, `Forge.ai`, `Forge.preview`, `Forge.workflow` | `Forge.state.*`, `settingsPanels[]` |
| `app.js` | `core-ui` | Bootstrap, Chat/Preview/Code/Settings views, SSE streaming (`gemini`, `openai`, `anthropic` formats), HTML/CSS/JS assembly, ZIP download | `save`, `assemble`, `render`, `settings`, `add`, `fill`, `parseFiles`, `Forge.ai.{KINDS,listModels,pick,stream}`, `Forge.preview.{assemble,render}` | `forge.cfg`, `forge.files`, `forge.hist` |
| `app2.js` | `preview-runtime` | Sandboxed iframe harness (`sandboxRun`), web runtime error capture (`checkWeb`), JS test (`runJs`), Pyodide runner (`runPy`), main `send()` controller, auto-fix loop | `sandboxRun`, `checkWeb`, `runJs`, `runPy`, `send`, `Forge.preview.{sandboxRun,runJs,checkWeb,runPy}` | `busy`, `ctl`, `pyo`, `SYS`, `REVIEW_SYS` |
| `app3.js` | `ai-orchestration` | Multi-provider chain (`chainList`), mid-build hand-over (`ask`), `runCheck`, 3-round debugger collaboration (`collab`), `postChecks`, Providers Status panel (`order: 40`) | `chainList`, `ask`, `runCheck`, `collab`, `postChecks`, `Forge.ai.{chainList,ask,collab}`, `Forge.preview.runCheck` | `lastWho`, `CAT`, `NO` |
| `app4.js` | `feature` | How-it-works modal, standing project memory injection (`ctx`), provider ping (`testProv`), sanitized JSON project export/import, Project Memory panel (`order: 30`) | `buildProjectExport`, `testProv`, `ctx` | `forge.mem`, `forge.seen` |
| `app5.js` | `workflow` | Interrupted autonomous run journal & resume/dismiss banner | `saveRun`, `clearRun`, `run` | `forge.run` |
| `app6.js` | `core-storage` | IndexedDB mirror (`forge-db` / `kv` store) for files, checkpoints, and step queue | `idbPut`, `idbGet`, `Forge.storage.{idbPut,idbGet}` | IndexedDB `forge-db` |
| `app7.js` | `workflow` | Idempotent DJB2-keyed step queue, pause-on-cap, queue export, Step Queue panel (`order: 20`) | `qadd`, `qgo`, `qdraw`, `qkey`, `qnext`, `Forge.workflow.{qadd,qgo}` | `forge.queue`, IDB `queue` |
| `app8.js` | `ai-orchestration` | Architect/Editor split workflow and exact + whitespace-tolerant `SEARCH/REPLACE` patching | `parseEdits`, `applyEdits`, `applyOne`, `fmtFor`, `Forge.workflow.{parseEdits,applyEdits}` | Reads `forge.split` |
| `app9.js` | `workflow` | Isolated pre-write static (`JSON`/`JS`) + runtime test gate, automatic repair round, held-patch UI, reversible checkpoints, Checkpoints panel (`order: 10`) | `gateCheck`, `buildGateSnapshot`, `staticErrs`, `cpMake`, `cpRevert`, `Forge.workflow.{gateCheck,cpMake,cpRevert}` | `forge.cps`, IDB `cps`, `heldPatch`, reads `forge.gate` |
| `app10.js` | `ai-context` | Regex-based symbol extraction & relevance-ranked repo map when project size exceeds `30,000` chars (`24,000` char budget) | `symbolsOf`, `repoMap`, `relevance`, `Forge.ai.{symbolsOf,repoMap}` | Stateless (computes over `files` & `hist`) |
| `app11.js` | `workflow` | Spec-driven stages (`RULES.md` → `spec.md` → `plan.md` → `tasks.md` → `CONVERGE.md`), `Import tasks.md` button (`order: 25`) | `specStage`, `parseTasks`, `SPEC_STAGES`, `Forge.workflow.{specStage,parseTasks}` | Adds `spec` option to `#mode` |
| `app12.js` | `ai-orchestration` | Step-aware free-model strength routing (`cheap` vs `hard`), 1x retry on 5xx/network errors, 3-strike recent-failure demotion | `strength`, `cheapFirst`, `recentlyBad`, `Forge.ai.{strength,recentlyBad}` | `forge.mstats` (`MST`) |
| `app13.js` | `qa-review` | Goldfish fresh-eyes `/review` workflow (`REVIEW.md`, avoiding author model) and allowlist-based Safe Interaction Testing (`clickTest`, `isSafeClickTarget`) | `isSafeClickTarget`, `clickScript`, `clickErrors`, `clickTest`, `Forge.preview.{isSafeClickTarget,clickScript,clickErrors,clickTest}` | `lastClick`, `avoidKey` |

---

## 3. Remaining Hook / Middleware Chains (Documented Execution Order)

While `settings()` monkey-patching was eliminated in Phase 1B via `Forge.ui.registerSettingsPanel`, five runtime orchestration pipelines still wrap functions sequentially across `app3`–`app13` (outermost runs first):

1. **`ask(msgs, d, opt)`**: `app13` (`/review` Goldfish) → `app12` (`routeHint` + `noteOk`) → `app11` (`spec` mode stages) → `app9` (`gateCheck` + repair/hold) → `app8` (Architect/Editor split) → `app3` (provider chain + handoff).
2. **`chainList()`**: `app13` (avoid author model) → `app12` (strength & failure-streak sort) → `app3` (ready + uncooled provider/model enumeration).
3. **`ctx()`**: `app4` (prepends `Project memory`) → `app10` (switches to `REPO MAP` if `> 30,000` chars) → `app.js` (full project files).
4. **`runCheck(fileMap)`**: `app13` (runs `clickTest` on HTML projects if base check clean) → `app3` (`checkWeb` for HTML, `runPy` for `main.py`).
5. **`postChecks(fs, mode, auto)`**: `app11` (skips review in `spec` mode) → `app3` (specialist review + `runCheck` + `collab`).
6. **`stream(e, msgs, onTok, signal)`**: `app12` (1x transient 5xx/network retry when `got === 0`) → `app.js` (SSE transport).
7. **`failIt(e, m, x, n)`**: `app12` (records streak/failure stats in `MST`) → `app3` (cooldown calculation).
8. **`specStage(text)`**: `app13` (`/review` check) → `app11` (`/rules|spec|plan|tasks|converge` or auto-next).
