# P0 phase report (spec section 25 fields)

## Goal
Pin the V5 baseline immutably, correct the package so it installs and checks itself for real,
inventory every V5 function, and map its migration, without changing product behavior.

## Files changed (all in the local repo, no remote)
- package.json / package-lock.json (dependency range fix, engines >=22.13, build + check:dist scripts)
- scripts/: ci.mjs, ci-windows.ps1, clean.mjs, lint-check.mjs, lint-lib.mjs, lint-baseline.txt,
  eslint-baseline.txt, gen-eslint-config.mjs, script-files.txt, build-app.mjs, check-dist.mjs, cli.mjs
- vite.config.mjs (base './')
- tests/characterization/*.test.js (27 tests added)
- docs/: BASELINE.md, IMPLEMENTATION_STATUS.md, V5_FEATURE_INVENTORY.md, MIGRATION_MAP.md,
  DECISIONS/ADR-001..008.md, RUNBOOKS/INSTALL_WINDOWS.md, TEST_EVIDENCE/P0/*
- No V5 application source file was modified.

## Decisions
ADR-001..ADR-008 recorded in docs/DECISIONS/. P0-specific: esbuild range fix (D1), real lint
gates with baselines (D2), cross-platform clean.mjs (D3), artifact packaging = vite build +
classic-script copy with a completeness gate.

## Commands run (representative, all local)
- npm ci ; node scripts/ci.mjs (6 steps) ; npm test
- npm run lint (also from a renamed tree, plus positive control)
- node scripts/build-app.mjs ; node scripts/check-dist.mjs (plus negative controls)
- headless Chrome smoke on dist with Chrome DNS blocking (--host-resolver-rules "MAP * ~NOTFOUND")

## Test results
- Unit suite: 158 tests, 158 pass, 0 fail (27 characterization tests among them).
- Lint: tsc 93 baselined / eslint 6 baselined, 0 new; gates fail on a new finding (proven).
- Build: dist complete - 49/49 html refs + 1/1 collected runtime local dep, no absolute paths.
- Browser: dist boots, UI renders with CSS, only the expected Monaco 404 (excluded component),
  0 script errors, 0 rejections, no remote requests observed under DNS blocking.
- Windows: NOT RUN. No Windows host here.

## Evidence
docs/TEST_EVIDENCE/P0/: ci-run.txt, DIST-COMPLETENESS.md, RUNTIME-DEPS.md,
LINT-CORRECTION-ROUND2.md, lint-legacy-errors.txt, eslint-legacy-findings.txt.
Independent reviewer verdicts: rounds 1-5 plus the final reconciliation verdict (suitable for a
bounded Windows diagnostic, no new blocker).

## Defects found and fixed in P0
1. Package could not install (dependency range conflict) - fixed, reproducible npm ci.
2. npm run lint was decorative - replaced with two real gates and baselines.
3. rm -rf in scripts - replaced with a Node fs implementation.
4. Lint gate path handling broke on Windows and on renamed folders - fixed with portable keys.
5. engines claimed >=22 while 12 locked packages need 22.13 - fixed.
6. Launcher could exit 0 on a null exit code / missing node - fixed.
7. npm/npx cannot be spawned on Windows (.cmd) - scripts now run node <npm-cli.js> and node <bin>.
8. dist was incomplete (classic scripts never copied) and had absolute/crossorigin CSS refs -
   fixed, plus check:dist gates completeness and the build copy refuses unsafe paths.
9. Runtime-loaded jszip was not packaged - now copied and gated.

## Remaining (not defects, open items)
- Windows execution of the bounded diagnostic: PENDING, needs a Windows host.
- Cloud KINDS gating (ADR-002 enforcement), Monaco/CDN local packaging (ADR-008), contract
  extraction (ADR-003), project pipeline (ADR-004), isolation backend (ADR-006): all
  phase-owned per MIGRATION_MAP.md; no P1 work started.

## Exit Gate verdict
**PASSED WITH RECORDED EXCEPTION (EXCEPTION-001).**
All P0 line items are done with evidence and independently reviewed (final reconciliation
verdict: suitable for a bounded Windows diagnostic, no new blocker). The one gate that cannot be
executed here is the Windows run. The user explicitly deferred it to final qualification
(WhatsApp 2026-12-01 07:49:27,
wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUM0N0ZFNEQyQzQ4QzU0MEMzNDkxRUZFRDRERkI4ODcA,
"نا هختبر فى الاخر لما تخلص المراحل كلها"), which the spec's own exception mechanism allows
(record the reason and an explicit approval).

Windows status: **DEFERRED BY USER until final qualification - NOT PASSED, NOT TESTED.**
The exception defers only the user-machine Windows run; it waives no other gate and authorizes no
cloud inference, uploads or spending. See docs/DECISIONS/EXCEPTION-001-windows-validation-deferred.md.
