# ADR-P5-02: the broker is the single decision source for every censused entry point

Status: DRAFT - proposed (builder's call, not the user's own words).

## Context
Today only the tool registry goes through the broker, and only when `forge.broker.enforce` is on. The helper client,
the workspace bridge's remaining paths, and legacy app call sites do not. P4 closed with the broker honestly labelled a
tripwire, not a security boundary.

## Decision
Every entry point the census (ADR-P5-01) finds is routed through the broker's decision before it executes, failing
closed when the flag is on: unknown entry point, no guard, a throwing guard, or any non-ok answer refuses. The flag
stays OFF by default so V5 behaviour is unchanged; the tripwire limit is restated wherever the "single source" claim is
made. This does not make the broker a security boundary - page code can still flip the flag - and the docs keep saying
that.

## Consequences
- One place audits and refuses every execution the app initiates when enforcement is on.
- Legacy call sites keep working unchanged when the flag is off.
- What stays true and stated: in-page code can bypass everything; the real OS boundary is the Desktop Helper.
