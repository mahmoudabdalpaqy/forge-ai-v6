# PHASE_4_CHANGELOG.md — Phase 4 Changes

## New Modules & Files
- `brain/reference-brains.js` — Registers the 5 Phase 4 reference brains (`core.architect`, `spec.frontend`, `spec.security`, `spec.qa`, `spec.reviewer`) under `Forge.brain.reference` with strict default-deny profiles.
- `brain/brain-workflow.js` — Implements bounded single-task multi-brain collaboration (`Forge.brain.workflow.runBoundedReviewWorkflow` & user-confirmed `applyProposal`).
- `brain/brains-ui.js` — Safe-DOM integrated Brains workbench panel (`Forge.brain.ui`) inside `#t-brains`.
- `scripts/validate-local-models.mjs` — Real HTTP validation probe for local Ollama, LM Studio, and OpenAI-compatible model servers.
- `tests/browser/brains-ui.playwright.mjs` — Real Playwright/Chromium browser verification script (auto-detects Playwright availability).
- `tests/brain/phase4-reference-isolation.test.js` — Reference brains, default-deny, escalation blocking, path-scope, memory isolation, prompt-injection, and suspension tests.
- `tests/brain/phase4-concurrency-models.test.js` — FIFO task queue, cancellation, timeout deadlock prevention, capacity pooling, and real `node:http` TCP loopback Model Gateway tests.
- `tests/brain/phase4-workflow-ui.test.js` — Bounded multi-brain review workflow + safe-DOM UI + IDE/Preview non-regression tests.
- Documentation: `FIRST_BRAINS.md`, `BRAIN_ISOLATION_TESTS.md`, `REAL_MODEL_VALIDATION.md`, `PHASE_4_TECHNICAL_DEBT.md`, `PHASE_4_CHANGELOG.md`, `PHASE_4_REPORT.md`.

## Modified Existing Files
- `brain/model-gateway.js` — Added `providerPool` concurrency limiting (`setProviderMaxConcurrent`), `discoverLocalEndpoints()`, `testConnection()`, `getCapacityStatus()`, capacity info in `listAdapters()`, and normalized `/chat/completions` URL suffix handling.
- `brain/brain-manager.js` — Added bounded FIFO `enqueueTask()`, `cancelTask()`, `AbortSignal` support, per-task `timeoutMs` deadlock protection, `taskLedger` / `getTasks()` / `getQueueSnapshot()`, `validateTaskPayload()`, `sanitizeUntrustedInput()`, and updated diagnostics snapshot while preserving Phase 3 `runWithContext()` compatibility.
- `index.html` — Added `Brains` nav button, `<section class="tab" id="t-brains">`, and Phase 4 script tags.
- `style.css` — Added dark-theme Phase 4 Brains Workbench styles matching existing CSS variables.
- `tests/helpers/fixtures.js` — Added Phase 4 scripts, `#t-brains`/`#brains-root` in `createMockDOM()`, DOM click bubbling, and combined `.class[attr]` selector matching.
- `scripts/check-syntax.mjs` & `package.json` — Added Phase 4 JS checks and `test:browser` / `validate:models` scripts.

## Preserved Unchanged
- `original/` and `public/assets/aistudio/` remain untouched.
- Core Forge subsystems (`Forge.events`, `Forge.storage`, `Forge.state`, `Forge.security`, `IDE`, `Monaco`, `Diagnostics`, `Preview`) preserved with zero duplicate file stores or event buses.
