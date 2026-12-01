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
