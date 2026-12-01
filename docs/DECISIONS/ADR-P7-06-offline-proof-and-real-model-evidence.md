# ADR-P7-06: offline / no-fallback proof, and what needs a real model
Status: DRAFT r2 - proposed (revised after design review 1, R1 and R6)
Phase: P7 (Local Model Runtime)
Supersedes: none

## Context
"No cloud request" is a claim about network behaviour, so it needs evidence that fails when the behaviour changes. Two
independent measurements agree that no local daemon is available to this build: the builder at 2026-12-01T11:42:57Z
(ollama NOT_RUNNING, lmstudio NOT_RUNNING, openai-local HTTP 404 on :8080) and the reviewer at 11:46:43Z (all
NOT_RUNNING/404). Both report `PENDING_NO_LOCAL_DAEMON`. The user's standing rule is that a missing local model is a
phase blocker, never a reason to use cloud.

## Decision
Two transports carry the proof, in the Node harness profile where proxy and DNS facts are visible:
- a CAPTURE transport that records every attempt (url, host, decision, code) and delegates to the real one;
- a DENY-ALL transport that refuses every request with `E_EGRESS_DENIED` and records the attempt.
A real `http.createServer` stub on `127.0.0.1` serves the cases: `/v1/models`, a chat completion, a stream, a 302 to a
public URL, a wrong-model reply, a hung stream, an empty answer and an origin CORS does not allow. The suite asserts,
phrased exactly this way: zero non-loopback attempts on the V6 model path; every refusal carries its code; no case
returns `served` without a served model id. The deny-all run must produce the same refusals with no socket opened.
Slice 7 is different in kind: real-model evidence needs a daemon on the user's machine - `npm run validate:models
--strict` output plus one recorded V6 run with the served model id and digest. It cannot be produced here, and the
harness needs no new code on his machine: the same suite and the same script produce it.

## Consequences
- Slices 1-6 are provable here; slice 7 is blocked on the user's hardware, not on the builder's willingness, and slice 8
  is blocked on his word.
- The close wording's truncation clause carries the tolerance: truncation is detected from the daemon's reported
  prompt-token count when the shortfall against a labelled estimate exceeds 25%; a smaller truncation is not detected.
- A stub is evidence for the runtime's behaviour, never for a model's; the two are labelled separately.
- The phase report may never read "P7 closed" or "P7 passed". It reads: "build and gates complete; exit criterion open
  pending the user's local daemon", names the two pieces of evidence still owed, and confirms no new code is needed.
- `PLANNED.P7` empties at the close and a test asserts it, mirroring the P6 empty-set test that stays in place.

## Implemented in slice 6
- `tests/model/offline-path.test.js` drives the whole V6 path - gateway, adapters, transport - over a capture transport and
  a deny-all transport against real loopback stubs, and asserts the sentence the design fixes: **zero non-loopback
  attempts on the V6 model path**. The corpus: a served answer, a wrong model, an empty answer, a missing model id, a cut
  prompt, a capability gap, an over-budget prompt, a redirect, a hung daemon and a CORS refusal. Every case returns a
  contract result, and every attempt the capture saw was loopback.
- The deny-all run produces `refused` `E_NO_LOCAL_MODEL` with the attempt recorded and the stub server receiving nothing.
- A cloud endpoint cannot be registered at all (`LOCAL_KINDS`), so the path has no cloud case to exercise; an adapter
  driven straight at a public URL is refused `E_NON_LOOPBACK` before any socket, and the capture records the attempt as
  non-loopback with decision `refused`.
- A malformed base URL counts as a non-loopback attempt, fail-closed, and is asserted as such: the zero-egress assertion
  can never read a malformed attempt as loopback.
- A CORS refusal is `E_CORS` inside the path (surfacing as `E_NO_LOCAL_MODEL` at the gateway) and stays loopback.
- Carried from slice 5: a cancel while discovery hangs settles as `refused` `E_CANCELLED` in milliseconds, which is the
  pin that keeps the caller's signal on `discover`.
- N2 decided and recorded: the port sends the intent as the user message and, when the call carries a role, one system
  message naming it ("You are the <role> brain."). Nothing else is invented; the brain's identity stays on the port.
- Record-only, unchanged: the LM Studio capability vocabulary is Ollama's, and a future LM Studio list is revisited only if
  it documents its own.
