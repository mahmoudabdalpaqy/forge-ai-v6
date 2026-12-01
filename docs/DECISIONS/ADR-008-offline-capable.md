# ADR-008 - Offline-capable

Status: ACCEPTED (spec section 2; change requires a new ADR)
Date: 2026-12-01 (recorded during P0)

## Decision
After installation, core functions must not depend on a CDN or an external service.

## What this requires
- All runtime assets for core functions ship locally.
- Remote fetches, if any, are non-core and explicitly labeled.

## Current state in the tree (P0 evidence)
- The built dist is self-contained for the shell: index.html + 48 classic scripts + style.css +
  vendor/jszip, all local, relative paths, no absolute URLs (check:dist gates this).
- It boots in headless Chrome with no remote requests OBSERVED (Chrome DNS blocking; not
  egress proof).
- NOT offline-complete: docs/TEST_EVIDENCE/P0/RUNTIME-DEPS.md lists runtime remote deps
  (Pyodide, prettier/babel/marked via jsDelivr) and the deliberately excluded Monaco bundle
  (editor falls back to textarea). Core-function offline readiness is therefore UNPROVEN.

## Open debt (phase-owned)
- Local packaging of the remaining runtime deps and Monaco: P9 (packaging), tracked in
  MIGRATION_MAP.md.

## What would violate it
Claiming offline capability while a core function still fetches from a CDN, or shipping a
dist that silently degrades a core surface without labeling it.
