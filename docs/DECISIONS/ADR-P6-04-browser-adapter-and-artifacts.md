# ADR-P6-04: browser adapter, Node-harness scope, helper-side requirement
Status: DRAFT r2 - proposed (revised after two design reviews)
Phase: P6 (Quality Engine)
Supersedes: none

## Context
The page cannot launch a browser. The helper `/run` refuses a program containing a path and absolute arguments outside allowed roots, so Chrome by install path is impossible through today's contract. tests/browser/brains-ui.playwright.mjs exits 0 with PENDING when Playwright is missing and imports `playwright`; tests/e2e use `playwright-core`.

## Decision
An adapter interface (open, act, assert, capture) with an honest stub. The real adapter is proven in a Node-side harness only, with headless Chrome driven by playwright-core. The helper-side requirement (an allowlisted browser program name, or a dedicated browser-check endpoint with a fixed artifact directory) is written down and verified on the user's device. A missing browser is inconclusive or not-run, never pass. Dependency: playwright-core as a devDependency of the Node harness only, never loaded by the app, no bundled browser download. The V5 PENDING script stays as V5 evidence and is not a P6 verdict. Artifacts (screenshot, console, page errors, failed requests, visible text) carry sha256 and size and are redacted before storage; a step without its artifact is inconclusive. app13's click-test automation is wrapped, not rewritten, and recorded as an artifact-producing CheckSpec.

## Consequences
- The in-app adapter has no real browser path until the helper contract is extended; the close wording says so.
- Windows deferred (the user's own message of 2026-12-01 07:49:27).

## r2 additions
- A missing browser is `not-run` (tool not installed), stated once.

## Slice 4 as built
- `packages/quality/browser.js`: scenario validation (local http URL only, at least one step), `runScenario` over an injected adapter, hash function and artifact writer, and the honest `createUnavailableAdapter`. Every executed step must produce five artifacts (screenshot, console, page errors, failed requests, visible text), each with size and sha256. A step missing any of them makes the result inconclusive. An uncaught page error, a failed action or an unmet expectation fails the scenario; console errors and failed requests are findings unless the step says `noFailedRequests`.
- Text artifacts pass through the P2 `redact` before hashing and storage. Screenshots are pixels and are NOT redacted: the result carries a `screenshot-not-redacted` finding. Slice 6 decides what may enter a pack.
- `packages/quality/browser-playwright.js`: the real adapter. Node harness only, loads `playwright-core` (devDependency, `^1.65.1`, no browser download) and drives an installed Chrome. The app never imports it. Missing playwright-core or browser gives an unavailable adapter, which is `not-run` / `tool-missing`.
- `packages/quality/click-test.js`: wraps the V5 click test by mapping what `clickErrors` returns (proven against the real V5 runtime) to a `click-test` result. Skipped controls are counted as skipped. V5 is unchanged.
- Vocabulary change: ADAPTERS gains `browser-e2e` and `v5-click-test`.

## Helper-side requirement (NOT built, NOT verified on the user's device)
The in-app path has no real browser: the page cannot launch a browser, and the helper `/run` refuses a program path and absolute arguments outside the roots. For the app to run browser checks, the helper needs either an allowlisted browser program name or a dedicated browser-check endpoint with a fixed artifact directory, plus loopback-only URLs and the same approval and emergency-stop rules as `/run`. Until that exists and is tested on the user's device, the in-app adapter is the unavailable adapter and browser checks read `not-run`.

## Slice 4 r1
- The click-test log is now redacted before hashing, stored through the injected writer, and carries its redaction count. A wrong `executablePath` gives the unavailable adapter (not-run, nothing started).
- `chromium.launch` uses `--no-sandbox`: acceptable in a container, but it disables Chrome's renderer sandbox on a user machine. Only loopback URLs are allowed, so exposure is small.
- Carry: with no writeArtifact injected, artifacts carry no path and a pack row for them is refused; slice 6 requires the writer.
