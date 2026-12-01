# V5 Feature Inventory (P0) — mechanical first pass, evidence-derived

Status: INITIAL mechanical pass (script structure, globals, storage, events). Module-by-module functional review continues before P0 exit.
Machine-checked floor: this prose inventory is still a first pass and is NOT the gate. `packages/quality/data/v5-manifest.json` (P6 slice 7) is the enforced list - one entry per script here and per global group, each either mapped to a real test or marked unmapped with an owner and a reason.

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

## Module-by-module purposes (evidence: file header comments, this run)
- core/forge-bus.js: central namespace, EventBus, error normalization, module registry
- core/forge-storage.js: storage helpers, sanitization, memory-only API key vault, safe DOM
- core/forge-state.js: central app state + UI panel/hook registries
- core/forge-engine.js: plain program logic (mode detection, reply-to-files parsing), no AI
- core/forge-hardening.js: pure helpers for additive safety layer (app15)
- core/forge-tools.js: tool kill switches via localStorage
- core/forge-agent.js: agent runs model output as DATA with safety policy
- core/forge-helper-client.js: desktop helper client, device-local token
- core/forge-roles.js: roles = prompt + allowed tools (honest: not separate minds)
- tools/web-tools.js: web tools, CORS-checked URLs, jsDelivr+SRI (NOTE: CDN dependence — V6 ADR-008 forbids for core functions; migration item)
- tools/pc-tools.js: PC tools via helper with approvals
- tools/game-templates.js / game-tools.js: game templates
- app.js..app16.js: UI + feature modes (chat, review, memory, runs/queue, build mode, gate/temp-copy checks, spec-plan-tasks mode, model ordering, hardening layer, tools UI)
- editor/*: IDE state, diagnostics aggregator, Monaco adapter (OFFLINE local vendor bundle), IDE shell
- brain/*: contract, permission-guard (default-deny), memory scopes, MODEL GATEWAY with Local-First adapters (Ollama/LM Studio/local OpenAI-compatible — V6 P7 foundation already present), registry, capability system, manager (lifecycle/concurrency), reference brains, workflow runner, factory + UIs, skill registry + UIs
- visuals.js: pure SVG/CSS, no network

## V6-relevant findings from inventory
- CLOUD CONFIG PRESENT: app6.js KINDS includes Gemini/Cerebras cloud providers with key fields (app6 header: "Gemini free text models verified 2026-11-29"). Per V6 phase plan, cloud adapter/key removal is P7 scope; P0 preserves V5 as-is (ADR-005) while NO new cloud use happens. Listed for P7 removal: cloud KINDS, cloud key fields in Settings.
- LOCAL MODEL FOUNDATION EXISTS: brain/model-gateway.js already implements local-first adapters — P7 builds on it.
- CDN USE: tools/web-tools.js loads libraries from jsDelivr with SRI — ADR-008 offline rule: must become optional/vendored (migration item, likely P1/P9).
- 27 existing test files across architecture/brain/browser/editor/engine/helper/e2e dirs — characterization gap analysis next (app*.js chain appears untested).

## app*.js functional surface + rebind chain (evidence: col-0 assignments + function defs)
The `ask` function (the chat-send pipeline) is rebound SIX times across the chain: app5 (queue integration), app8 (edit mode), app9 (gate), app11 (spec mode), app12 (model ordering), app13 (review routing). chainList rebound by app12/app13. This is the highest-risk migration area: every rebind wraps the previous (_askNN pattern). Rebinds are undeclared implicit globals (sloppy mode).

- app.js: core UI/pipeline — stream, assemble, parseFiles, save, settings, listModels, pick, render/redraw, statusLine (base ask/send defined here)
- app2.js: sandbox/preview runtime — runPy (Pyodide), newSandboxSessionId, isSandboxMessage, sandboxRun, sandboxTargetOrigin, postChecks, runEp, checkDeps, loadScript (CDN loader w/ SRI)
- app3.js: model chain/collab — chainList, collab, whyShort, failIt, light, runCheck
- app4.js: project export + provider test — buildProjectExport, testProv
- app5.js: runs — runLight/runLoad/runSave, resumeBanner; rebinds ask, send
- app6.js: IndexedDB layer — idb, idbGet, idbPut (+ cloud KINDS config: Gemini/Cerebras — P7 removal list)
- app7.js: queue — qadd/qdraw/qgo/qkey/qnext/qsave
- app8.js: build/edit mode — parseEdits (SEARCH/REPLACE), applyEdits, applyOne; rebinds ask
- app9.js: GATE — buildGateSnapshot, cpMake/cpRevert/cpSave (isolated temp copy), gateCheck, staticErrs; rebinds ask
- app10.js: context engine — repoMap, symbolsOf, words, relevance (>30k chars sends file map, P2 foundation); rebinds ctx
- app11.js: spec/plan/tasks mode — specStage, parseTasks; rebinds ask
- app12.js: model ordering — cheapFirst, strength, recentlyBad, noteOk, mstSave; rebinds chainList, ask, stream, failIt
- app13.js: review routing + browser click-tests — clickScript/clickTest/clickErrors, isSafeClickTarget; rebinds specStage, chainList, ask, runCheck
- app14.js: post-reply UI — afterReply, noticeButton, paint
- app15.js: hardening layer (kill switches forge.hard.*)
- app16.js: tools UI (kill switches forge.tools*)

## Characterization coverage plan (P0)
DONE: core/forge-bus + core/forge-storage (8 tests). NEXT: forge-state store, app9 staticErrs/gate snapshot, app10 repoMap/symbolsOf, app11 parseTasks, app12 cheapFirst — pure/vm-loadable functions first; DOM-bound functions (cpDraw, paint*) via DOM stubs only if needed.
