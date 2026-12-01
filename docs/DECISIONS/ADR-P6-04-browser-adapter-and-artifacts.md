# ADR-P6-04: browser adapter interface, honest stub, hashed artifacts

Status: DRAFT - proposed
Phase: P6 (Quality Engine)
Supersedes: none

## Context
V5 has Playwright scripts under tests/browser and tests/e2e but no adapter contract and no artifact record.

## Decision
An adapter interface (open, act, assert, capture) with a stub that reports no browser available, and a real playwright-core adapter when a headless Chromium exists. Each step captures screenshot, console messages, page errors, failed requests and visible text, stored with sha256 and size. A step without its artifact is inconclusive. Running on the user's machine is a helper-run command, so P5 gates apply.

## Consequences
- A browser result without artifacts cannot pass the gate.
- Proven on Linux headless Chrome against the built dist; Windows deferred (EXCEPTION-001).
