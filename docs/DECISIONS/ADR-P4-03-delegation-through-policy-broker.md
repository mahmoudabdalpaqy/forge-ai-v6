# ADR-P4-03: delegation through policy broker

Status: DRAFT - proposed
Phase: P4 (Agent/Brain Collaboration)
Supersedes: none

## Context
The spec's P4 deliverable ends with "no tool bypasses the Policy Broker". Today the permission guard is authoritative
where it is called, but nothing proves every path calls it, and delegation has no scope rules at all.

## Decision
Delegation is a policy decision evaluated by the same broker that authorizes tools: `canDelegate(from, to, action)`, with
the envelope carrying the scopes and budget it may pass on. A delegate can never receive a scope its parent did not
hold; widening is refused with a typed error. Per-role context budgets bound what a delegate sees (tokens and refs).

## Consequences
- A direct tool-registry call that skips the broker becomes a detectable defect rather than a design choice; a test
  enumerates tool entry points and fails on any that bypass it.
- Role boundaries become data (scopes, budgets), so they can be tested without a model.
- Delegation chains are bounded by construction: no scope growth means no escalation by depth.

## Alternatives considered
- Convention plus review: rejected - the deliverable is a structural guarantee, not a habit.
- Per-role hard-coded allowlists: rejected - they drift from the registry and cannot express a delegated subset.

## Refinement: what the coverage test actually is (corrected after review, 2026-12-01)

V5 exposes tools through `core/forge-tools.js` (`Forge.tools`: registry with kill switches, health checks and rule-based
selection), with tool modules in `tools/web-tools.js`, `tools/pc-tools.js` and `tools/game-tools.js`. `brain/brain-manager.js`
also exposes a project/IDE workspace bridge, which is a second path that can touch files.

As it stands today, `tests/architecture/tool-broker-coverage.test.js` is a text scan: a regex for a broker reference
(`Forge.brain.permissions` / `brain.permissions.authorize|grant|check`) over four hard-coded module paths, a detector
self-check, and a recorded baseline in `tests/architecture/tool-broker-baseline.txt`. It bites on text, not on behaviour,
and it does **not** detect a new tool module automatically: adding `tools/new-tools.js` and loading it from `index.html`
leaves the test green. An earlier draft of this ADR claimed three enumeration steps; none of them existed. They are the
target, and the deliverable is NOT met until each one exists:

1. every tool id registered in `Forge.tools` is enumerated at runtime, and each one is asserted to resolve a broker
   decision before it executes;
2. every exported path that can write a file (the manager's workspace bridge included) is enumerated and asserted the same;
3. a deliberate bypass probe: a call that goes straight to a registered tool implementation fails, proving the
   enumeration actually bites.
A tool that is registered but unreachable through the broker is a defect to report, not a tool to leave alone.

## What the broker is (added after review, 2026-12-01)

A **policy tripwire, not a security boundary**. Page code can call `Forge.broker.grant/enable/disable` or set the `forge.broker.enforce` flag directly, so the broker cannot stop code that means to go around it; it puts one visible, refusable decision in front of the registry and makes a bypass testable. Its permission classes are coarse: `file.read` admits every `risk: 'read'` tool, including network reads (`github.*`, `wiki.*`, `npm.info`). No real tool backend has been exercised under it.

Status 2026-12-01 (slice 5, tag p4-slice5): steps 1 and 3 now exist as tests that bite - every registered tool id resolves
a decision at runtime, and a live bypass probe proves a refused call never reaches the implementation; step 2 exists for
the tool modules by discovery from index.html, and for the manager's workspace bridge only as a source tripwire. The
wiring (core/forge-broker.js) is behind the forge.broker.enforce flag and OFF by default, so the deliverable is still NOT
met in the shipped configuration. Until the flag is on by default with per-tool permissions granted, the status doc says
"not met" and no close wording may say otherwise.
