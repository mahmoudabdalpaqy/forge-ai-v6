# ADR-P5-01: the execution surface is enumerated by a runtime census, not a hand-written list

Status: DRAFT - proposed (builder's call under the main agent's instruction, not the user's own words).

## Context
P5 requires the Permission Broker to be the single source of execution decisions. That claim is only as strong as the
list of execution entry points it covers, and a hand-written list goes stale the day someone adds a helper call or a new
tool module. P4 already learned this: the first broker coverage test used a fixed module list and did not detect a new
module.

## Decision
The set of execution entry points - the tool registry, the Desktop Helper client (`call`, `run`, `approve`, `kill`),
the brain workspace bridge, the model gateway - is enumerated by a runtime census: a test that discovers the effect
paths from what the app actually loads and fails when an uncovered one appears. The census is the contract; the docs
map it.

## Consequences
- "Single source of decisions" becomes measurable: every censused path must show a broker decision, the way every tool
  id did in P4 slice 5.
- A new effect path breaks the build until it is routed, instead of quietly bypassing the broker.
- Cost: the census must recognise genuinely new surfaces; unknown shapes fail loudly rather than pass silently.
