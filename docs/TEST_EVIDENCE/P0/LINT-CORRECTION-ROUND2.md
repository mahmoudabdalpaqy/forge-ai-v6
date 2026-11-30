# Lint correction round 2 (post-triage), evidence summary

Reviewer verdict on round-1 config: 142 no-redeclare were self-inflicted by the flat globals list; generator patterns missed multi-declarator/async/destructuring; module/exports must not be browser globals; load order unchecked.

Corrections (commit pending below):
1. scripts/gen-eslint-config.mjs rewritten on espree (real AST parse — regex scanner desynced on template/regex literals, evidence: missed SYS/parseFiles/KINDS from app.js).
2. Architecture-aware scoping: per-file globals = ONLY defs of scripts loaded BEFORE it in index.html order. A file's own declarations never in its globals. Host-only names (require/module/exports/process/Buffer/global/__dirname/__filename) never browser globals; UMD test shims get module/exports scoped ONLY to files carrying the typeof module guard.
3. globals.d.ts (declare const Forge/JSZip/loadPyodide) — cleared all 172 TS2304 Forge findings per reviewer recommendation.
4. Vendor CDN globals (JSZip/loadPyodide/pyodide) declared readonly with ADR-008 debt comment — documented dependency, not hidden.

Results:
- eslint: 459 -> 6 findings, all genuine architecture observations, categorized:
  - app.js:48,143,224 no-undef runPy/runJs/busy: FORWARD REFERENCES to app2.js (loads later); call-time resolution works, load-order violation is real debt. Verified uses are inside function bodies (app.js:48 rb.onclick handler).
  - app3.js:23,67 no-redeclare ask/postChecks: the documented V5 rebind chain (function redeclaration across scripts; legal for function/var, P1 target: typed state ownership).
- tsc: 218 -> 93 (64 TS2339 typing gaps incl. window expandos/EventTarget/error expandos; 29 TS2630 rebind anti-pattern). TS2339 count rose from 17 to 64 because resolving Forge:any unmasked downstream property checks — all cataloged.
- Reviewer's two unverified names RESOLVED with full source: idbPut = function in app6.js (top-level, espree-derived; app7/app9 load after app6); run = `let run=null` in app5.js:2 multi-declarator (app6/7/9 load after app5). Both in scripts/script-globals.txt with evidence.
- Gate: npm run lint PASS (zero new findings vs baselines). Suite: 147/147 (131 legacy + 16 characterization).

Reviewer recommendation noted: "don't fix code P7 deletes" — per main, that is NOT approval to drop V5 functions; cloud KINDS, provider transport and the rebind chain are PRESERVED and inventoried; their replacement happens through the V6 phase gates with compatibility, not deletion.
