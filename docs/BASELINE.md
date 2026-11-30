# V6 Baseline Pin (P0, sprint step 1)

## Source archive
- File: forge-desktop-preview-v5.zip
- SHA-256: 10ed4f66201e6c480a45c45f2b49d17801ff786f1035bf62b3476f703d355434
- Pristine extract: /tmp/v6work/baseline-v5/forge-ai (unmodified V5, 316 items)
- Preserved separate pre-V6 working copy (NOT part of baseline): /tmp/v4check/forge-ai (executor safe-base + bwrap isolation + review fixes)

## Environment at pin time
- Node v22.23.5, npm 10.9.9, Linux dev container (NOT the user's Windows machine)

## Package state as shipped (as-is results, pinned)
- package-lock.json: ABSENT; tsconfig.json: ABSENT; node_modules: not in zip
- npm test (no deps needed): 131/131 PASS
- npm run check:syntax: PASS (74 JS files, node --check)
- npm run lint: FAIL as-is (tsc --noEmit with no valid tsconfig in package)
- npm run build: FAIL as-is (vite unavailable without clean install; no lockfile to reproduce)

## Governing decisions applied (V6)
- STRICT LOCAL-ONLY (ADR-002): cloud/Gemini benchmark STOPPED; no cloud fallback
- No project uploads/backups/releases; existing private backups left untouched pending user decision
- Sequential phase gates with real evidence; all V5 functions preserved

## P0 package corrections (installed-tree re-pin)
- D1: devDependency esbuild ^0.25.0 -> ^0.27.0. Reason: registry drift — vite ^8.3.0 now resolves to 8.4.0 whose peerOptional esbuild is ^0.27/^0.28; unmodified package cannot install (ERESOLVE). Minimal version-range fix, no code change.
- Generated package-lock.json (npm 10.9.9, 186 packages). Clean install now reproducible via npm ci.
- Installed-tree results: npm test 131/131 PASS; check:syntax PASS (74 files); build PASS (vite, 59ms, dist emitted); lint STILL FAILS (tsc --noEmit, no tsconfig — next P0 fix, not yet corrected).

## P0 lint correction (real check, no cosmetic command)
- D2: lint script "tsc --noEmit" (no tsconfig: printed usage help and exited 1 — measured on pristine extract, tsc 7.0.2; it checked ZERO files, so the FAIL carried no type information) replaced by scripts/lint-check.mjs with a real tsconfig.json (allowJs+checkJs on own JS: app*.js, core/, tools/, src/; vendor/dist/tests excluded).
- Real tsc checkJs finds 218 legacy type errors -> cataloged verbatim in docs/TEST_EVIDENCE/P0/lint-legacy-errors.txt as documented debt, NOT hidden, NOT reclassified as success.
- Gate = zero NEW errors vs checked-in baseline scripts/lint-baseline.txt. Verified both directions: injected probe error -> exit 1 with the new error listed; clean tree -> exit 0.
- Rationale: incremental migration (ADR-003/005) — a hard 218-error gate would block P0 on pre-existing debt; hiding them would be false success. Regression gate + documented debt is the honest middle.

## P0 clean-script correction
- D3: "clean": "rm -rf dist server.js" replaced by scripts/clean.mjs (Node fs.rmSync, cross-platform incl. Windows). Verified: removes dist and server.js when present, clean exit; missing targets are fine (force:true).
