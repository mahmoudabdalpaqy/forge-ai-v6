# ADR-P4-04: review independence

Status: DRAFT - proposed
Phase: P4 (Agent/Brain Collaboration)
Supersedes: none

## Context
The project already relies on independent review, and the practice has caught real defects in P1, P2 and P3. Inside the
product, nothing prevents a writer from reviewing its own work.

## Decision
A review is admissible only with independence on three axes: different brain instance, different model endpoint where one
is available, and no shared mutable context. The reviewer receives the envelope, not the writer's memory. The result
records `independence{instance, endpoint, context}`; when an axis cannot be established the review is labelled
`self-review` and cannot satisfy a gate that requires independence.

## Decision recorded (2026-12-01)
"Different instance + fresh context" is the accepted standard, with the limitation stated in every review result and in
the docs. An independent model endpoint is never claimed: with strict local-only there is usually one endpoint, so the
endpoint axis is recorded as unavailable rather than asserted.

## Consequences
- With one local endpoint (the strict local-only rule) the endpoint axis will often be unavailable; the honest outcome
  is a labelled limitation, not a claimed guarantee.
- Reviews become comparable: the label says what kind of review produced the result.

## Alternatives considered
- Require a second endpoint: rejected for now - it conflicts with strict local-only on a single machine.
- Ignore independence: rejected - it makes "reviewed" meaningless.

## Refinement: what the result records
`independence: {instance: 'different'|'same', endpoint: 'different'|'same'|'unavailable', context: 'fresh'|'shared'}`,
plus `verdict: 'independent'|'self-review'` derived from it. A gate that requires independence accepts only
`verdict: 'independent'`; with one local endpoint the endpoint axis is recorded as `unavailable`, which is stated in the
result and in the docs, and is never reported as "independent endpoint". The reviewer receives the envelope only; the
writer's memory and reasoning are not part of the payload, which is why the schema keeps claims and evidence separate.
