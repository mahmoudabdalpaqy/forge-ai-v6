# ADR-P5-06: define the sandbox adapter interface now; CHOOSING an adapter is deferred to Windows testing

Status: DRAFT - proposed, revised after design review round 1 (builder's call, grounded in the spec's own ordering and
EXCEPTION-001).

## Context
The spec's first P5 bullet is to choose and document an OS sandbox adapter AFTER real Windows testing. The user
deferred all Windows validation to the end (EXCEPTION-001, his own message of 2026-12-01 07:49:27). The design review
added: the deferral covers the Windows run only - no other spec bullet is dropped - and the interface work is due now.

## Decision
The sandbox adapter INTERFACE and its capability contract are defined in this phase, with a stub implementation that
reports "no OS sandbox available" so the capability probe (ADR-P5-04) and the read/plan-only gate can be built and
tested against a real contract. CHOOSING the actual adapter is deferred to real Windows testing: a chosen-on-paper
sandbox would be a load-bearing guess, and no claim that depends on a real adapter is made until then.

## Consequences
- Every P5 consumer codes against the interface and is testable against the stub today.
- The Windows run later picks the adapter without re-opening this phase's contracts.
- P5's close wording (docs/P5_DESIGN.md) stays short of "isolation proven" until the real adapter is chosen and the
  helper is verified on the user's device.
