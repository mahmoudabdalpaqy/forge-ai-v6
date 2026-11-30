# V5 Feature Inventory (P0) — mechanical first pass, evidence-derived

Status: INITIAL mechanical pass (script structure, globals, storage, events). Module-by-module functional review continues before P0 exit.

## Load architecture (evidence: index.html, 48 script tags)
- Script-loader app, no bundler for app code; vendor assets under vendor/ (Monaco).
- Load order groups: core/ (bus, storage, state, engine, hardening, tools, agent, helper-client, roles), tools/ (web, pc, game-templates, game), app.js + app2..appN (UI/features), editor/ (editor-state, diagnostics, monaco-adapter, ide-shell), brain/ (contract, permission-guard, memory, model-gateway, registry, capability-system, manager, reference-brains, workflow, factory UI + more).
- Full ordered list: scripts/script-files.txt (48 files).

## Cross-file contract (evidence: grep of definitions)
- core/*.js: strict-mode IIFEs exposing window.Forge.* namespaces (evidence: core/forge-bus.js "root.Forge = {}").
- app*.js: SLOPPY-mode scripts communicating via UNDECLARED implicit globals ($=, LS=, J=, cfg=, files=, FIRST_MS=, ...) and monkey-patch rebinding (evidence: app11.js saves "const _ask11=ask" then rebinds "ask=async function..."; same pattern in app9/app10/etc.).
- 154 evidence-derived globals cataloged in scripts/script-globals.txt (3 derivation patterns: declared top-level, window/root.X=, implicit col-0 assignments; plus module/exports feature-detect guards).
- DEBT (P1, per spec "prevent undocumented wrapping/redefining"): the app*.js implicit-global + rebind chain is exactly the undocumented mutable state V6 P1 must replace with typed ownership. Not changed in P0 (no wide rewrite).

## Persistence (evidence: storage key grep)
localStorage keys found: forge.cfg, forge.files, forge.mem, forge.fx, forge.brain.mem.spec.reviewer, forge.brains.registry (+ more via J()/S() helpers — full enumeration pending module review). IndexedDB usage present (idbPut refs). No secrets may be added to these (V6 rule).

## Events (evidence: emit/on grep, 40+ names)
Namespaces: brain:* (lifecycle, factory, permissions, skills, versions, workflows), ide:* (command, cursor, diagnostics, dirty, draft), gate:* (held, held-applied, passed), files:changed, hist:changed, checkpoints:changed, error:recorded, actions.find, csp. Full list in TEST_EVIDENCE on request.

## Known package defects found during P0 (all recorded in docs/BASELINE.md)
- D1: esbuild/vite peer conflict made clean install impossible (fixed: esbuild ^0.27.0).
- D2: lint broken (tsc no tsconfig: exit 1, checked zero files — measured) -> real two-gate lint now.
- D3: rm -rf clean script (Windows-breaking) -> scripts/clean.mjs.

## Legacy diagnostic debt (documented, NOT waived)
- tsc checkJs: 218 (172 TS2304 cross-file globals, 29 TS2630 rebind anti-pattern, 17 TS2339 incl. REAL bug candidates: forge-bus.js ForgeError.retryAfter/.text, forge-helper-client.js Error.status).
- eslint: 222 (142 no-redeclare rebind pattern, 80 no-undef incl. probable function-body implicit globals hist/snaps/ctl/runPy and vendor globals JSZip/pyodide — triage with reviewer pending).
- Gates block NEW findings; acceptance waiver for legacy debt is a user-owned decision, separated at P0 exit.
