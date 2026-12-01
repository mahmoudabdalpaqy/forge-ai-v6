# ADR-P7-01: strict local-only contract, closed vocabulary, threat rows

Superseded in part: ADR-P7-09 (2026-12-01) adds an online fallback mode outside this contract; the contract's own local-only states and codes are unchanged and remain the proof basis.
Status: DRAFT r2 - proposed (revised after design review 1, R2)
Phase: P7 (Local Model Runtime)
Supersedes: none

## Context
V5's gateway already refuses a silent local->cloud fallback (brain/model-gateway.js:318-327) and two tests pin it, but
nothing in the shipped path proves an endpoint is loopback, refuses a redirect or a proxy, bounds a context, or keeps
cloud out of the shipped path. "Local-only" today is a selection rule, not a property of the transport. Review 1 found
the first draft's code list was not closed: it omitted `E_EGRESS_DENIED`, had no code for an undeclared capability, an
empty answer or a hung stream, and `unavailable` carried no code at all.

## Decision
P7 adds a V6 model runtime under `packages/model/` with four states - `served`, `refused`, `unavailable`, `unverified` -
and ONE code table. Every non-served result carries exactly one code, `unavailable` included:
- `refused`: `E_NO_LOCAL_MODEL`, `E_NON_LOOPBACK`, `E_REDIRECT`, `E_PROXY`, `E_BAD_URL`, `E_CLOUD_DISABLED`,
  `E_CONTEXT_BUDGET`, `E_MODEL_MISMATCH`, `E_CANCELLED`, `E_EGRESS_DENIED`, `E_CAPABILITY_REQUIRED`.
- `unavailable`: `E_DAEMON_UNREACHABLE`, `E_HEALTH_FAILED`, `E_CORS`, `E_STREAM_TIMEOUT`.
- `unverified`: `E_EMPTY_ANSWER`, `E_TRUNCATED`, `E_NO_MODEL_ID`, `E_NO_USAGE`, `E_CAPABILITY_UNVERIFIED`.
The constructors (`refuse`, `unavailable`, `unverified`) refuse a code that is not in the table, so the table is the only
source of truth. `served` requires the served model id and the evidence used to accept the call; an empty answer is
`E_EMPTY_ANSWER` (`unverified`), never `served`.
`docs/MODEL_RUNTIME.md` lists threat rows M1-M10 and is gated by the SAME module as the P5 and P6 documents
(`scripts/threat-gate.mjs`, a P7 config): every row cites a real test title, is PLANNED with its slice, or is in the
explicit cannot-defend/carry set: M7 (a loopback daemon that proxies to cloud) and M10 (a statement about V5's cloud code
that P7 may not touch without the user's approval - the P6 Q9 pattern), each with its reason in code. `PLANNED.P7` must be empty at the phase close, and a test asserts it - mirroring
the P6 empty-set test, which stays.

## Consequences
- Three slice-1 tests: every code in the table is reachable through a constructor; every non-served result carries
  exactly one code; and a doc scan fails when a P7 document names an `E_` code the table does not hold, so the table and
  the prose cannot drift apart.
- The vocabulary is additive; V5's gateway and app.js are untouched by this ADR.
- M7 (a loopback daemon that proxies to cloud) is cannot-defend and is stated in the close wording, not argued away.
