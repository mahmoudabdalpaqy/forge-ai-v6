# ADR-P7-05: cloud removed from the V6 execution path, V5 preserved
Status: DRAFT r1 - proposed
Phase: P7 (Local Model Runtime)
Supersedes: none

## Context
The spec's P7 scope says to remove cloud providers and cloud key flows from the execution path. The user's standing rule
for this build is additive-only and V5 preserved: no V5 file is rewritten. The shipped execution path (app.js) IS V5 and
its cloud UI, key handling and provider failover are V5 behaviour. Both cannot be satisfied by one edit, so the split has
to be named rather than blurred.

## Decision
In P7, cloud is removed from the V6 execution path completely: the V6 gateway has no cloud adapter, no `allowCloud` and
no `cloudConsent` flag, no key input, and no code path that reads a key. A cloud URL is `E_CLOUD_DISABLED` before any
socket, and the refusal is a test, not a comment.
V5 stays byte-identical: `app.js` and `brain/model-gateway.js` keep their provider list and cloud adapters, and the app
keeps its V5 UI. The V5 cloud removal is recorded as a carry for a migration slice with the user's approval, and the
close wording says "V5's own cloud path is carried", not "cloud is gone".
The V6 brain port (`core/forge-brains.js:66`, currently "not wired to a model gateway yet") is wired to the V6 gateway
behind `forge.model.enforce`, off by default, so the switch is one boolean and V5 behaviour does not change when it is off.

## Consequences
- The phase exit "no cloud request" is provable for the V6 path only; the V5 path is stated, not claimed.
- A user who turns the V6 switch on loses the app's cloud providers for V6-driven runs; that is the point, and it is
  visible in Settings rather than silent.
- The carry is written in ADR-P6-06/07 style so it cannot be dropped at the phase close.
