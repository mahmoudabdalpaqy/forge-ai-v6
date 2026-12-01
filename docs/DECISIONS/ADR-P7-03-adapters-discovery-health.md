# ADR-P7-03: Ollama and LM Studio adapters - discovery, capabilities, health
Status: DRAFT r1 - proposed
Phase: P7 (Local Model Runtime)
Supersedes: none

## Context
brain/model-gateway.js models three local daemons as OpenAI-compatible endpoints and scripts/validate-local-models.mjs
probes `/models` on each. Neither discovers what a model can actually do, and neither checks that the daemon serving a
request is the daemon that answered the health probe.

## Decision
Two adapters, both over the injected transport, no SDK and no new dependency:
- Ollama: `/api/tags` for the model list, `/v1/models` for the OpenAI-compatible view, `/v1/chat/completions` for the
  call. A model's capabilities come from the daemon when it reports them; otherwise they are `unverified`.
- LM Studio: `/v1/models` and `/v1/chat/completions`.
Each adapter exposes `discover()`, `health()` and `capabilities(model)`. Capabilities are a closed record: streaming,
tools, context window, max output. Anything the daemon does not report is recorded as `unverified`, never assumed - the
gateway then treats the call as `unverified` rather than `served` if the caller required that capability.
Health is per endpoint and includes the daemon's reported version; a health probe that passes and a call that then fails
is `unavailable` for the call, not a pass for the endpoint.
Discovery is read-only and never downloads, pulls or updates a model.

## Consequences
- No new dependency and no bundled model.
- A capability the daemon does not report cannot be relied on; callers that need tools get a refusal, not a guess (M6).
- Two adapters share one transport, so loopback enforcement cannot be bypassed by choosing the other adapter.
- Ollama's native API and its OpenAI-compatible view can disagree; the adapter records which one answered.
