# FIRST_BRAINS.md — Phase 4 Reference Brains Catalog

## Overview
Phase 4 introduces five specialized reference brains built strictly on top of the Phase 3 Multi-Brain Foundation (`brain/brain-contract.js`, `brain/brain-registry.js`, `brain/permission-guard.js`, `brain/brain-memory.js`, `brain/capability-system.js`, `brain/model-gateway.js`, `brain/brain-manager.js`).

All five brains are defined in `brain/reference-brains.js` under `Forge.brain.reference` and enforce **strict default-deny**: registering them declares their requested permissions, scopes, and schemas without granting any permissions automatically.

---

## Reference Brains

| Brain ID | Display Name | Type / Category | Project Access Policy | Key Capabilities |
| :--- | :--- | :--- | :--- | :--- |
| `core.architect` | Software Architect Brain | `domain` / `architecture` | Read-only (`project.read`, `file.read`) | `architecture.design`, `code.review` |
| `spec.frontend` | Frontend Engineering Brain | `engineering` / `frontend` | Path-scoped write (`index.html`, `style.css`, `src/**`, `app.js`, `public/**`) | `code.analyze`, `code.review`, `code.generate`, `code.refactor` |
| `spec.security` | Security Engineering Brain | `domain` / `security` | Strictly read-only (`project.read`, `file.read`); no write/delete/exec | `security.audit`, `code.review`, `code.analyze` |
| `spec.qa` | Testing & QA Brain | `domain` / `quality-assurance` | Path-scoped create (`tests/**`, `src/**`); requires `test-runner` tool | `code.test`, `code.review`, `code.analyze` |
| `spec.reviewer` | Code Review Brain | `engineering` / `code-quality` | Strictly read-only (`project.read`, `file.read`) | `code.review`, `code.analyze`, `code.explain` |

---

## Shared Architectural Guarantees
1. **Isolated 5-Scope Memory**: Every brain uses `identity`, `knowledge`, `workingContext`, `taskHistory`, and `preferences` with `allowCrossBrainSharing: false`, secret redaction (`Forge.security.redactSecrets`), and size/retention caps (`maxEntriesPerScope: 40`, `maxBytes: 32768`).
2. **Local-First Model Policy**: Every reference brain specifies `preferLocal: true`, `allowCloud: false`, `preferredProviders: ['ollama', 'lmstudio', 'openai-local']`, and `fallbackPolicy: 'local-only'`.
3. **Honest 3-Tier Capabilities**:
   - **Declared**: Listed in contract `capabilities`.
   - **Verified**: Contract validated + required tools/permissions declared in contract.
   - **Available**: Brain is `READY`/`BUSY` + required permissions actually granted + required tools live + runtime & model available.
   - Example: `spec.qa` declares `code.test` (and it is `Verified`), but `code.test` remains NOT `Available` whenever `test-runner` is unavailable.
4. **No Silent File Mutation**: `Forge.brain.workflow.runBoundedReviewWorkflow()` exchanges structured, schema-validated envelopes across `core.architect` -> `spec.frontend` -> `spec.security` -> `spec.qa` without sharing raw memory and without writing to `Forge.state.files` until `applyProposal()` receives explicit user confirmation.
