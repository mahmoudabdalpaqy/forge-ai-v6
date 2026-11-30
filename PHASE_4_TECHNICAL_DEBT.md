# PHASE_4_TECHNICAL_DEBT.md — Known Limitations & Technical Debt

1. **In-Process Logical Isolation (`soft-sandbox`) vs OS/Worker Isolation**
   - Brains execute inside the browser JS VM via isolated facade contexts (`createIsolatedContext`) and permission guards. Real Web Worker / OS container / subprocess isolation remains deferred to a later runtime phase (extensible via `Forge.brain.permissions.registerIsolationAdapter` and `Forge.brain.manager.registerRuntimeProbe`).

2. **No Live Local LLM Daemon in Build Container**
   - Neither Ollama (`11434`) nor LM Studio (`1234`) is installed/running inside this build environment. Live HTTP/TCP behavior was verified against a real `node:http` loopback server (`phase4-concurrency-models.test.js`), while live daemon validation (`scripts/validate-local-models.mjs`) remains `PENDING` for a machine running Ollama/LM Studio.

3. **No Playwright / Chromium Binary in Build Container**
   - `tests/browser/brains-ui.playwright.mjs` could not execute against real Chromium because `playwright` and Chromium binaries are not installed in this container (and package rules forbid unapproved dependency installs). DOM rendering, event delegation, and XSS safety were tested using `createForgeRuntime` (`MockDOM`), leaving real Chromium visual/CSS verification `PENDING`.

4. **`spec.qa` Test Runner Execution Stub**
   - `test-runner` is intentionally NOT marked live in `Forge.brain.capabilities` inside the browser runtime without a real isolated test execution backend. Consequently, `spec.qa` authors deterministic structured test assertions (`executedInRuntime: false`) and accurately marks `code.test` as `Verified` rather than falsely claiming `Available`.

5. **Static Fallback Analysis Scope in Bounded Workflow**
   - When local models are offline, `brain/brain-workflow.js` runs deterministic frontend/security/QA analysis (catching `innerHTML`, `eval`, path traversal, secret patterns, and prompt-injection markers). Deeper semantic refactoring across multi-file ASTs requires a connected local model or future Phase 5 AST tools.

6. **Path Scope Pattern Simplicity**
   - `Forge.brain.permissions.validateScopedPath` matches exact file paths or folder prefixes (`folder/**`), not arbitrary wildcard globs (e.g., `*.spec.js`). Expanding to full glob matching is straightforward if future workflows need filename-pattern scopes.
