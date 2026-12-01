# ADR-P7-06: offline / no-fallback proof, and what needs a real model
Status: DRAFT r1 - proposed
Phase: P7 (Local Model Runtime)
Supersedes: none

## Context
"No cloud request" is a claim about network behaviour, so it needs evidence that fails when the behaviour changes. This
builder has no local model: measured 2026-12-01T11:42:57Z, ollama NOT_RUNNING, lmstudio NOT_RUNNING, openai-local HTTP
404 on :8080, overall PENDING_NO_LOCAL_DAEMON. The user's standing rule is that a missing local model is a phase blocker,
never a reason to use cloud.

## Decision
Two transports carry the proof:
- a CAPTURE transport that records every attempt (url, host, decision, code) and delegates to the real one;
- a DENY-ALL transport that refuses every request with `E_EGRESS_DENIED` and records the attempt.
A real `http.createServer` stub on `127.0.0.1` (the technique tests/brain/phase4-concurrency-models.test.js:94 already
uses) serves the cases: `/v1/models`, a chat completion, a stream, a 302 to a public URL, a wrong-model reply, a hung
stream and an empty answer. The suite asserts, on the whole V6 path: zero non-loopback attempts in the capture log, every
refusal carries its code, and no case returns `served` without a served model id. The deny-all run must produce the same
refusals with no socket opened.
Slice 7 is different in kind: real-model evidence needs a daemon on the user's machine - `npm run validate:models
--strict` plus one recorded V6 run with the served model id and digest. It cannot be produced here. P7 therefore closes
its build and its gates, and its exit criterion stays open until that evidence exists; the phase report says exactly
that rather than substituting a stub for a model.

## Consequences
- Slices 1-6 are provable here; slice 7 is blocked on the user's hardware, not on the builder's willingness.
- A stub is evidence for the runtime's behaviour, never for a model's; the two are labelled separately.
- If the user later runs a model, the same suite plus `--strict` produces the missing evidence without new code.
