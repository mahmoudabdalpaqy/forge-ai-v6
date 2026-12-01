# ADR-P7-01: strict local-only contract, closed vocabulary, threat rows
Status: DRAFT r1 - proposed
Phase: P7 (Local Model Runtime)
Supersedes: none

## Context
V5's gateway already refuses a silent local->cloud fallback (brain/model-gateway.js:318-327) and two tests pin it, but
nothing in the shipped path proves an endpoint is loopback, nothing refuses a redirect or a proxy, nothing bounds a
context, and the shipped app.js path talks to a cloud provider directly. "Local-only" today is a selection rule, not a
property of the transport.

## Decision
P7 adds a V6 model runtime under `packages/model/` with one closed vocabulary for every call:
- `served` - a model answered on loopback. Carries the endpoint, the requested model id, the served model id, the token
  counts as reported, and the evidence used to accept them.
- `refused` - the runtime decided not to call, or the call was not acceptable. Carries one code from a closed list
  (`E_NO_LOCAL_MODEL`, `E_NON_LOOPBACK`, `E_REDIRECT`, `E_PROXY`, `E_BAD_URL`, `E_CLOUD_DISABLED`, `E_CONTEXT_BUDGET`,
  `E_MODEL_MISMATCH`, `E_CANCELLED`).
- `unavailable` - the loopback endpoint did not answer or failed its health check.
- `unverified` - something answered but a fact the runtime needs is missing (no model id, no finish reason, no usage).
A result is never a bare string and never a silent success: `served` requires the served model id, and an empty answer
is `unverified`, not `served`.
`docs/MODEL_RUNTIME.md` lists threat rows M1-M10 and is gated by the SAME module as the P5 and P6 documents
(`scripts/threat-gate.mjs`, a P7 config): every row is defended with a real test title, PLANNED with a slice, or in the
explicit cannot-defend set (M7 only).

## Consequences
- A caller cannot receive a plain text answer without a state: every path returns the vocabulary object.
- The vocabulary is additive; V5's gateway and app.js are untouched.
- The doc gate makes an undefended row a test failure, so M1-M10 cannot quietly become claims.
- M7 (a loopback daemon that proxies to cloud) is cannot-defend and is stated in the close wording, not argued away.
