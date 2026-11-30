# PHASE_5_CHANGELOG.md

## Overview
Phase 5 implemented the **Dynamic Brain Factory**, enabling runtime drafting, validation, security auditing, staged user approval, SemVer versioning/rollback, conflict detection, safe JSON import/export, dynamic templates, open metadata taxonomy, and an integrated safe-DOM Workbench tab (`#t-factory`).

## Files Added
- `brain/brain-factory.js` (`Forge.brain.factory`): 7-stage Brain Factory engine, NL/manual/template draft generator, contract & capability verification, independent security scanner, SemVer version manager & safe rollback, conflict & similarity detector, safe JSON import/export, local-first model enrichment + manual fallback, and bounded Reference-Brain review (`core.architect`, `spec.security`, `spec.qa`, `spec.reviewer`).
- `brain/factory-ui.js` (`Forge.brain.factoryUi`): Safe-DOM (`textContent` only) Factory Workbench UI across 3 sub-tabs (`Create Brain`, `Manage & Versions`, `Templates & Taxonomy`).
- `tests/brain/phase5-factory-creation-security.test.js`: Tests Arabic/English NL drafting, unseen specialties (`quantum-cryogenics`, `mojo`, `accounting`), open metadata registration, bounded reference-brain review, confirmation gating, Default-Deny enforcement, security blocks, and real HTTP local-model enrichment + untrusted permission stripping + malformed/executable/500 fallback.
- `tests/brain/phase5-versioning-import-conflicts.test.js`: Tests SemVer creation, diff comparison, sensitive-change permission revocation, rollback preservation/pinning, busy-task active locks (`activeTasks > 0`), safe JSON export/import staging, conflict advisories, and prototype pollution/oversize/secret rejection.
- `tests/brain/phase5-factory-ui.test.js`: Tests safe-DOM `#t-factory` tab rendering, zero dynamic `innerHTML`, edit/re-validate, cancel, approve/register, synchronization with `#t-brains`, Manage & Versions ledger, Templates & Taxonomy open metadata UI, and IDE/Preview non-regression.
- Documentation files: `BRAIN_FACTORY_ARCHITECTURE.md`, `BRAIN_FACTORY_CONTRACT.md`, `BRAIN_FACTORY_SECURITY.md`, `BRAIN_VERSIONING.md`, `BRAIN_IMPORT_EXPORT.md`, `BRAIN_TEMPLATES.md`, `PHASE_5_CHANGELOG.md`, `PHASE_5_TECHNICAL_DEBT.md`, `PHASE_5_REPORT.md`.

## Files Modified
- `brain/brain-registry.js`: Added `pinVersion(brainId, version)`, exposed `pinnedVersion` in `toPublicView()`, and enforced `BRAIN_VERSION_IN_USE` lock when overwriting while `activeTasks > 0`.
- `brain/capability-system.js`: Added persistent extensible metadata store (`registerMetadata(kind, entry)`, `listMetadata(kind)`) for `languages`, `frameworks`, `domains`, `skills`.
- `brain/permission-guard.js`: Added public append-only, secret-redacted `Forge.brain.audit.record(entry)` API for Factory lifecycle auditing.
- `brain/brains-ui.js`: Added `"Open Brain Factory"` shortcut button (`#brain-open-factory-btn`) and subscribed to `brain:factory-registered`, `brain:version-pinned`, and `brain:version-rolled-back`.
- `index.html`: Added `Brain Factory` nav tab (`data-t="factory"`), `#t-factory` / `#factory-root` panel container, and `<script src="brain/brain-factory.js">` + `<script src="brain/factory-ui.js">` loader tags.
- `style.css`: Added clean styling for `.factory-textarea`, `.factory-input`, `.factory-check`, and `.brain-err-box`.
- `scripts/check-syntax.mjs`, `tests/helpers/fixtures.js`, `tests/browser/brains-ui.playwright.mjs`: Registered Phase 5 scripts in syntax checker, `MockDOM` test harness, and Playwright E2E spec.

## Compatibility Guarantee
- `original/` and `public/assets/aistudio/` were left completely untouched.
- Existing IDE, Monaco Editor, Preview, Discuss, Architect, Build, Spec, Diagnostics, Model Gateway, and Reference Brains remain intact.
