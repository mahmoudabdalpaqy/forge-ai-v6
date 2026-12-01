# ADR-P7-03: Ollama and LM Studio adapters - discovery, capabilities, health
Status: DRAFT r2 - proposed (revised after design review 1, R4)
Phase: P7 (Local Model Runtime)
Supersedes: none

## Context
brain/model-gateway.js models three local daemons as OpenAI-compatible endpoints and scripts/validate-local-models.mjs
probes `/models` on each. Neither discovers what a model can do, and a browser has one extra constraint the first draft
missed: CORS. A page can only read a loopback daemon that allows the app's origin.

## Decision
Two adapters over the injected transport, no SDK and no new dependency:
- Ollama: `/api/tags`, `/v1/models`, `/v1/chat/completions`. LM Studio: `/v1/models`, `/v1/chat/completions`.
- Each exposes `discover()`, `health()` and `capabilities(model)`. Capabilities are a closed record (streaming, tools,
  context window, max output); anything the daemon does not report is `E_CAPABILITY_UNVERIFIED`, and a caller that
  REQUIRES that capability gets `E_CAPABILITY_REQUIRED` instead of a guess.
- CORS is a user-side setup step, documented as one: `OLLAMA_ORIGINS` for Ollama, the server CORS setting for LM Studio.
  A CORS failure is `unavailable` with `E_CORS`, and the reason text says CORS so the user knows what to fix.
- Health is per endpoint and records the daemon's reported version. A health probe that passes and a call that then
  fails is `unavailable` for the call (`E_DAEMON_UNREACHABLE` or `E_STREAM_TIMEOUT`), never a pass for the endpoint.
- Discovery is read-only: it never pulls, downloads or updates a model.

## Consequences
- No new dependency and no bundled model.
- Two adapters share one transport, so loopback enforcement cannot be bypassed by choosing the other adapter.
- A daemon that reports nothing usable yields refusals with named codes, not silent degradation.
- Ollama's native API and its OpenAI-compatible view can disagree; the adapter records which one answered.
