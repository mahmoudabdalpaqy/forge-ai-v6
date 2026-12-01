# ADR-P6-07: the V5 regression gate with a coverage floor
Status: DRAFT r2 - proposed (revised after two design reviews)
Phase: P6 (Quality Engine)
Supersedes: none

## Context
docs/V5_FEATURE_INVENTORY.md is prose (77 lines, 0 test markers, a first pass). scripts/script-files.txt lists 49 lines and scripts/script-globals.txt 189. "One entry per feature" plus "report unmapped as a number" would allow a three-entry manifest to pass.

## Decision
Every script in script-files.txt has an entry (owner file and a `Test: "..."` marker, or `unmapped: owner, reason`); every global group in script-globals.txt is mapped or listed unmapped with an owner; the gate fails on a missing entry, not only a broken one. The marker resolves as an exact substring of a real test title across every directory npm test runs. A V5 script or global missing from a built runtime fails, as does a removed characterization test. The unmapped count is printed and held by a committed baseline that can only shrink. app9's gate and app13's click-test automation are named entries. The gate runs inside npm test.

## Consequences
- Every migration is checked against V5 automatically.
- It proves mapped entries exist and pass, not that the inventory is complete.

## r2 additions
- P6 closes with a minimum mapped set (facade, state-write path, the twelve storage keys, app9 gate, app13 click-test, editor save path) and states the real N.

## Slice 7 as built (builder's calls, not the user's words)
- `packages/quality/v5-manifest.js` (pure validators plus one repo loader) and the committed data `packages/quality/data/v5-manifest.json`. The gate runs inside npm test as `tests/quality/v5-manifest.test.js`.
- Coverage: every line of `scripts/script-files.txt` (49) and of `scripts/script-globals.txt` (189) has an entry. A missing entry fails, and so does an entry for a file or global that no longer exists.
- A mapped script entry carries `owner`, `file` (the test file) and `test` (the marker). The gate checks the owner is a real file, the named file is one npm test runs, that file names the script (with or without `.js`), and the marker is an exact substring of a real title IN THAT FILE. So a marker lifted from another test, or a characterization test that was deleted or renamed, fails.
- An unmapped entry carries an owner and a reason, and may not also claim a marker. The count is held by `baseline.unmappedScripts` / `unmappedGlobals` in the manifest: more than the baseline fails, and fewer fails too ("lower the baseline"), so the cap can only shrink.
- Globals are mapped to the file that declares them, re-derived by the gate from the sources (const/let/var including multi-declarator statements, function, class, `window.X =`), so an owner that does not declare the name fails. No global group is unmapped.
- Minimum mapped set (`minimum[]` in the manifest, ids from ADR-P6-07 r2): facade, state-write, storage-keys, app9-gate, app13-click, editor-save. Each must be present, mapped, and its marker real; a missing, unmapped or stale id fails.
- The built-runtime half is `scripts/v5-runtime-gate.mjs` (`npm run check:v5`, run by scripts/ci.mjs after check:dist): every listed script must exist in `dist`, and every mapped global must be declared somewhere in the built runtime. It refuses to run without `dist` rather than passing.
- Real numbers at slice 7: 21 of 49 scripts mapped, 28 unmapped with owners and reasons; 189 of 189 global groups mapped. The unmapped 28 are the app2..app16 UI scripts, `visuals.js` and the V5 `brain/*` modules: no characterization test loads them (the brain tests exercise `packages/brains`, the V6 port).
- Not claimed: the inventory is not proven complete; a mapped entry proves the mapped behaviour ran, not that the file has no other behaviour; and a behaviour change inside a mapped file that its mapped test still tolerates is not detected.
