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

## Slice 7 closure and the P6 close (review closure, narrowed wording)
Bounds of what this gate proves (the reviewer's own sentences):
- A marker proves that a test title exists in the named file. It does not prove that the test is meaningful, or that it covers the mapped file.
- Markers and the test-file reference are substring matches with no minimum length, so a one-character marker passes and a script named only inside a comment counts as referenced.
- A minimum-set marker is not bound to a file: those entries carry no file, so a title from any test file satisfies them.
- An unmapped entry's owner is never checked against the repo, and a whitespace-only reason passes.
- The built-runtime half checks that a listed script file is present, not that it is intact: a script emptied to zero bytes passes unless it was the declarer of a mapped global.
- The global owner check is declaration-shaped, not scope-aware: a function-local const registers as the declaring file.
- Script completeness means exactly the lines of scripts/script-files.txt; a file added under a V5 root but not to that list has no entry requirement.
- scripts/script-globals.txt is refreshed only by a manual run of gen-eslint-config.mjs, which has no --check mode, so global completeness is bounded by a list whose freshness nothing verifies.

P6 closes with Q3, Q7, Q8, Q10, Q13 and Q11 defended-when-invoked, Q9 cannot-defend, PLANNED.P6 empty, and Windows deferred under EXCEPTION-001. The carries recorded in ADR-P6-06, ADR-P6-07 and docs/IMPLEMENTATION_STATUS.md are not dropped by the close: app9's gate button and the `forge.gate` read are untouched, a future wiring slice must pass `now` and `agentActors` to `qualityGate` and call `extendPlan` before `buildPack`, the helper-side real-browser requirement from ADR-P6-04 is unbuilt, and there is no IndexedDB adapter, no Quality and Delivery UI and no helper-endpoint proof. P6 ships libraries and gates, not user-visible behaviour: the app has no in-app caller of the gate or the pack. The slice 7 hardening list is in docs/TEST_EVIDENCE/P6/PHASE-REPORT.md.

## Trap: regenerating the eslint config also rewrites the globals file this gate reads

`scripts/gen-eslint-config.mjs` writes two files, not one: `eslint.config.mjs` **and** `scripts/script-globals.txt`, which is the
declaration-owner list this gate validates the manifest against. Running it on its own therefore changes the gate's input, and the
manifest test starts reporting `GLOBAL_MISSING_ENTRY` for globals nobody touched (`sh`, `_paint2`, `_paint5` were the ones it named
when a register pass made one script use another's helper). If a new script-to-script global is genuinely needed, the manifest and
the baseline counts are what move, in the same commit, deliberately. Never leave `script-globals.txt` regenerated as a side effect:
revert it (`git checkout -- scripts/script-globals.txt`) unless the change is the point.
