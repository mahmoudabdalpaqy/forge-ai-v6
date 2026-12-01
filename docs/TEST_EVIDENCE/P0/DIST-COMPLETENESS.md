# dist completeness: root cause, fix, acceptance (P0)

## Root cause (confirmed by inspection, not guesswork)
`index.html` loads 48 classic (non-module) `<script src>` tags plus `style.css`.
`vite build` with no vite.config uses index.html as the entry, but only bundles
ES-module graphs; classic script tags are left untouched and their target files
are never copied into dist. Result before the fix: `dist/index.html` + one CSS
asset only, referencing 48 files that did not exist in dist -> artifact not runnable.

## Fix (additive, V5-preserving)
- `scripts/check-dist.mjs` - acceptance check: parses dist/index.html, resolves every
  LOCAL ref (skips http(s)/data/#), fails listing anything missing.
- `scripts/build-app.mjs` - `vite build` (toolchain/CSS proof) then copies every local
  asset index.html references into dist, preserving structure. No V5 source file modified.
- package.json: `build` -> `node scripts/build-app.mjs`, new `check:dist` script.
- scripts/ci.mjs: new `check:dist` step after `build`.

## Acceptance evidence
Before fix (same tree, HEAD~1 build output): `dist check: 49 local refs, 1 present, 48 missing` -> exit 1.
After fix: `dist check: 49 local refs, 49 present, 0 missing` -> PASS; dist = 51 files, 888K.
CI: all 6 steps PASS including check:dist; suite 158/158.
Note: the check gates the defect class (missing referenced asset), not runtime behavior in a browser.

## Round-4 follow-up: browser smoke (executed, not static)

Built dist copied to a temp dir, a small error-collector probe injected into the COPY
(not the artifact), loaded in headless Chrome (file://, 1400x900, 9s virtual time).
Result: 1 resource error only - `vendor/monaco/vs/loader.js` (Monaco deliberately excluded
from this package; the editor falls back to a plain textarea, no exception). 0 script errors,
0 unhandled rejections, 3 stylesheets applied, 274 DOM elements, key ids present
(app, ide-shell, nav, inp, send). Screenshot: dist-smoke.png (inspected: full Forge UI with
CSS, Arabic/English onboarding modal, tabs Chat/Preview/Skills/Settings, composer, Send).

Two artifact defects the smoke caught that the static check could not:
1. vite emitted an ABSOLUTE `/assets/index-*.css` href -> under file:// it 404s. Fixed with
   vite.config.mjs `base: './'`; check-dist now also FAILS on any absolute ref.
2. vite marks the stylesheet `crossorigin`, which blocks it under file://. Fixed: build-app
   strips crossorigin from dist/index.html.
Also: `vendor/jszip-3.10.1.min.js` is loaded at runtime by a script string, not named in
index.html, so the first copy missed it. build-app now also copies runtime-named local deps
and check-dist asserts they exist.

LIMITS: static presence check + one headless Chromium run. Not a cross-browser matrix, not
user interaction flows, not offline app readiness (CDN deps below), not the Windows path.
