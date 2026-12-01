# P6 (Quality Engine) - phase report

Status: CLOSED (seven slices, each gated and independently reviewed; slice 7 closed after review round 1).

## What P6 ships, plainly
Libraries and gates, not user-visible behaviour. The app has no in-app caller of the quality gate or the evidence pack:
`forge.gate` and app9's gate button are untouched, there is no Quality and Delivery screen, and nothing in the shipped
UI can produce a pack. What exists is invoked from tests and scripts (`npm test`, `scripts/p6-evidence.mjs`,
`npm run check:v5`).

## Slices
1. Quality model, closed result vocabulary, evidence schema, `npm test` wrapper.
2. Command resolver, check adapters, parsers proven against real toolchain output, injected runner.
3. Rule-based Test Plan with a project-type rule and explicit gaps.
4. Browser E2E adapter with hashed artifacts (Node-side harness; the in-app browser path waits for the helper contract).
5. Offline security, dependency-hygiene and secret checks with a fixture policy.
6. Evidence pack, waiver, quality gate, pack store, user-initiated export.
7. V5 regression manifest with a coverage floor, a minimum mapped set, and a built-runtime gate.

## Threat rows at close
Q3, Q7, Q8, Q10, Q13 and Q11: defended when invoked (each with its limit in docs/QUALITY_MODEL.md).
Q9 (in-page forgery of evidence and verdict): CANNOT DEFEND - the page can forge both.
PLANNED.P6 is empty and the doc gate asserts it stays empty.
Windows: deferred by the user's own WhatsApp of 2026-12-01 07:49:27 (wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUM0N0ZFNEQyQzQ4QzU0MEMzNDkxRUZFRDRERkI4ODcA), recorded as EXCEPTION-001. The deferral waives no other gate.

## Carries that cross the phase boundary (must not be dropped)
- app9's gate button and the `forge.gate` read are untouched; V5 runs unchanged.
- A future wiring slice must pass `now` and `agentActors` to `qualityGate` (the default `agentActors` fails open) and
  must call `extendPlan` before `buildPack`.
- The helper-side real-browser requirement from ADR-P6-04 is unbuilt.
- No IndexedDB pack adapter, no Quality and Delivery UI, no helper-endpoint proof (that endpoint is verified on the
  user's device, not here).

## Bounds of the slice 7 manifest (review closure, narrowed wording)
- A marker proves a test title exists; it does not prove meaningful coverage of the mapped file.
- Markers and the test-file reference check are substring matches, so a short marker can match a longer or unrelated
  title.
- Minimum-set markers are not bound to a file: they resolve against any real test title.
- An unmapped entry's owner is not checked against the repo, and a whitespace-only reason passes.
- The built-runtime half checks presence, not intactness: a listed script present but emptied would pass it.
- The global owner check is declaration-shaped: it proves the named file contains a declaration of that name, not that
  the name is what the app resolves at runtime.
- Script completeness means exactly the lines of `scripts/script-files.txt`; a V5 script missing from that list is
  outside the gate.
- Freshness of `scripts/script-globals.txt` is manual (`gen-eslint-config.mjs` has no `--check`), so a new global added
  to V5 without regenerating the list is outside the gate too.

## Hardening list for the next phase (non-blocking, from the slice 7 review)
- H1: `MINIMUM_SET_MARKER` and `MINIMUM_SET_STALE` work but no test pins them; only the missing and unmapped refusals
  have named tests. (The docs do not overstate this; keep it that way.)
- H2: 17 of the reviewer's 38 mutations survive on coverage, not correctness: `MANIFEST_VERSION`, `MANIFEST_SHAPE`,
  `SCRIPT_DUPLICATE`, `GLOBAL_DUPLICATE`, `GLOBAL_STALE_ENTRY`, `GLOBAL_UNMAPPED_NO_REASON`, `GLOBAL_OWNER_MISSING`,
  `MAPPED_INCOMPLETE`, `TEST_FILE_MISSING`, `BASELINE_SHAPE`, both global baseline directions, the two minimum-set
  guards above, and the `check:v5` step in `scripts/ci.mjs`. Six to eight small tests close the worst of it.
- H3: check an unmapped entry's owner against the repo and refuse a whitespace-only reason.
- H4: bind minimum-set markers to a test file.
- H5: markers and the reference check are substring matches with no minimum length; consider a minimum marker length and
  stripping comments before the reference check.
- H6: record only - the runtime half checks presence, not content; the owner check is declaration-shaped.
- H7: record only - script completeness is `script-files.txt` exactly, and `script-globals.txt` freshness is manual.
