# Test strategy (owned by P6; written in slice 1)

What each gate proves, and what it does not. Gates are run by `npm run ci` in this order: clean-install, check:syntax, lint, unit-tests (`npm test`), build, check:dist.

| gate | what it proves | what it does NOT prove |
| --- | --- | --- |
| `npm test` (`scripts/run-tests.mjs`) | every `tests/**/*.test.js` was discovered, node's own quoted glob ran them, node reported at least as many tests as discovered files, and the exit code is 0. An empty or missing test tree exits non-zero (node itself exits 0 on a glob that matches nothing; reproduced) | that the tests are good. A new test directory runs automatically; a test that asserts nothing still passes |
| `check:syntax` | every .js/.mjs/.cjs under packages/, scripts/ and tests/ plus the V5 list parses (`node --check`) | behaviour |
| `lint` | tsc (allowJs, checkJs) and eslint match their committed baselines, which can only shrink | that the baselined findings are harmless |
| `build` and `check:dist` | the classic scripts, bundles and runtime dependencies are copied and complete | that the built app works in a browser (`test:browser` is separate evidence, not part of CI) |
| document gates (`scripts/threat-gate.mjs`) | each row of THREAT_MODEL.md and QUALITY_MODEL.md names a real test title, or is in the explicit cannot-defend set, or is in the explicit planned set with its slice | that the named test is sufficient. A title match is a convention check, not proof |

## Rules
- A regression test for a review finding must fail on the old code (mutation-prove it: revert the fix, see it fail).
- A gate is proven only when a deliberate failing probe makes it exit non-zero.
- Windows is deferred and untested by the user's own instruction (WhatsApp 2026-12-01 07:49:27); that waives no other gate.
- Convention checks are weaker evidence than a declared command. An accepted ADR is a decision, not a guarantee.
- Evidence from reviewers is a claim until reproduced by a command anyone can run.
