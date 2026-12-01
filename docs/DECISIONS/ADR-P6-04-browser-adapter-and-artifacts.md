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
