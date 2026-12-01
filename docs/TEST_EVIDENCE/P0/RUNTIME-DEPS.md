# Runtime-loaded dependency accounting (P0 artifact)

What the built dist loads at runtime, and what is local vs remote. Source: index.html
(48 classic script tags + style.css) plus string references inside the 48 scripts.

## Local, shipped in dist
| Asset | Loaded by | In dist |
|---|---|---|
| 48 classic scripts (app*.js, core/, tools/, editor/, brain/, visuals.js) | index.html | yes |
| style.css (vite-processed -> assets/index-*.css) | index.html | yes |
| vendor/jszip-3.10.1.min.js | app15.js (runtime script tag) | yes |
| vendor/monaco/vs/loader.js | editor/monaco-adapter.js | NO - deliberately excluded (18MB). Editor degrades to textarea; smoke confirms no crash. LABEL: optional component missing |

## Remote (loaded from the internet at runtime) - offline app readiness NOT proven
| Dependency | Loaded by | Note |
|---|---|---|
| cdn.jsdelivr.net jszip | app.js:146 fallback | local vendor copy exists (app15.js path) |
| cdn.jsdelivr.net pyodide v0.26.4 | app2.js, app15.js | Python preview needs network |
| cdn.jsdelivr.net prettier/babel/estree/postcss/html/markdown/marked | tools/web-tools.js | formatter/preview tools need network |
| generativelanguage.googleapis.com | app.js:97 | cloud model listing - V5 behavior preserved; V6 local-only rule governs use, removal is P7 through the gate |

## Verification status
- `check:dist` (CI step): static - every local ref and runtime-named local dep present, no absolute paths.
- Headless Chrome smoke from dist: executed with Chrome DNS blocking (host resolver maps names to NOTFOUND; 0 http(s) requests OBSERVED; DNS rules are not full isolation and no-egress is unproven) - UI renders, only the expected Monaco error. LABEL: baseline diagnostic, not V6 local-only readiness (V5 modal promotes cloud keys; removal P7).
- NOT verified: offline operation (remote deps above), full browser matrix, Windows.
