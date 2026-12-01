# ADR-P5-06: the OS sandbox adapter choice is deferred to real Windows testing

Status: DRAFT - proposed (builder's call, grounded in the spec's own ordering and EXCEPTION-001).

## Context
The spec's first P5 bullet is to choose and document an OS sandbox adapter AFTER real Windows testing. The user
deferred all Windows validation to the end (EXCEPTION-001, his own message of 2026-12-01 07:49:27), so the input that
choice depends on does not exist yet.

## Decision
No OS sandbox adapter is chosen in this phase. The in-browser capability model (ADR-P5-04) is designed now; the
Windows-dependent adapter choice is recorded as DEFERRED, and any claim that depends on it is marked unproven until the
Windows run happens. Designing against an unproven adapter is refused, because a chosen-on-paper sandbox would be a
load-bearing guess.

## Consequences
- P5 can deliver everything that does not depend on the OS adapter.
- The phase cannot claim the spec's full exit line ("isolation proven in practice") on Windows until EXCEPTION-001 is
  lifted; the close wording must say exactly that.
