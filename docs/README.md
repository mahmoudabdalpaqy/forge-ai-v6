# Docs index

Where to look first. The repository root still holds most documents; this page says what each group is for.

## Read these first
- `../README.md` - what Forge is, how to run it, the one Node version and why.
- `ARCHITECTURE.md` (root) - layers, boundaries, module contracts.
- `IMPLEMENTATION_STATUS.md` - what is built, what is stubbed, what is measured.
- `ENFORCEMENT_MIGRATION.md` - which safety checks are enforced, which are advisory, and the numbers behind each.
- `MODULE_MAP.md` - file to responsibility map.

## Safety and permissions
- `HELPER_TRUST.md` - the desktop helper: pairing, origins, what it will and will not run.
- `BROKER.md` - the tool broker and how a request is admitted.
- `BRAIN_SECURITY.md`, `BRAIN_FACTORY_SECURITY.md`, `BRAIN_ISOLATION_TESTS.md` - brain isolation and its tests.
- `ESLINT_CONFIG_DRIFT.md` - the lint baseline and why findings are baselined rather than silenced.

## Models and brains
- `MODEL_GATEWAY.md`, `MODEL_RUNTIME.md` - providers, routing, truncation handling.
- `BRAIN_*` documents - lifecycle, contract, versioning, templates, import/export, factory architecture.
- `REAL_MODEL_VALIDATION.md` - what was run against a real model and what was not.

## Designs and decisions
- `DECISIONS/` - architecture decision records, including ADR-P5-06 (the OS-level sandbox is deferred).
- `P4_DESIGN.md` through `P8_DESIGN.md`, `P8_REGISTER_INVENTORY.md`, `P8_*_NOTES.md` - per-phase designs and slice notes.
- `TECHNICAL_DEBT.md`, `P4_TECHNICAL_DEBT.md`, `P5_TECHNICAL_DEBT.md`, `BRAIN_TECHNICAL_DEBT.md` - known debt with its reason.

## Historical records
`PHASE_*_REPORT.md`, `PHASE_*_CHANGELOG.md` and the root-level phase reports describe work as it stood in that phase. They are records, not current instructions: where they name files that no longer exist (`vite.config.ts`, `/original/`), the current documents above are right and the record was left as written.

## Evidence
- `PLAYWRIGHT_EVIDENCE.md` - browser runs and what each one proved.
- `BASELINE.md` - the frozen measurements later work is compared against.
