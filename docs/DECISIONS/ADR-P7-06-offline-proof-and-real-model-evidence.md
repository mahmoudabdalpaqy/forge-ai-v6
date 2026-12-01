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
