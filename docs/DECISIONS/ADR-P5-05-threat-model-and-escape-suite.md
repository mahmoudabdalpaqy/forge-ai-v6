# ADR-P5-05: the threat model is a maintained document with a named test per threat

Status: IMPLEMENTED in P5 slice 5 (tests/architecture/escape-suite.test.js; the living-document gate keeps docs/THREAT_MODEL.md and the suite from drifting). The suite proves the app-side contract only. (Design text below as accepted.)

## Context
The spec asks for a threat model plus escape, approval-race and process-cancellation tests. A threat model that is not
tied to tests is decoration, and a test that is not tied to a named threat is noise.

## Decision
docs/THREAT_MODEL.md lands in slice 1 - the census, gates and tests derive from it, not the other way round (design review change 4). It lists assets, actors, entry points, trust boundaries, and an explicit "cannot defend against"
list (code already executing in the page with the user's privileges). Every named threat gets a named test: path
traversal past a scoped path, token reuse, expired token, scope mismatch, double-approve, approve-after-expiry,
approve-wrong-id, and kill-stops-the-run for process cancellation. The suite proves the app-side contract; it does not
claim to prove the desktop helper.

## Consequences
- Each security claim in the docs points at a test that fails without it.
- The limits of the defence are written down as boundaries, so nothing overclaims.
