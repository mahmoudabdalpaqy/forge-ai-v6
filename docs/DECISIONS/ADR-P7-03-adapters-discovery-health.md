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

## Slice 3 as built
- `packages/model/adapters.js`: `createOllamaAdapter` and `createLmStudioAdapter`, both over the injected transport, no SDK and no dependency. Ollama reads `/api/tags` for discovery, `/api/show` for capabilities (its `capabilities` array and its `*context_length` field) and `/api/version` for health; LM Studio reads `/v1/models` for discovery, capabilities and health.
- Capabilities are a closed record with a provenance per field: `declared` by the daemon, or `unverified`. `requireCapabilities(record, needed)` refuses with `E_CAPABILITY_REQUIRED` and names the missing fields, so a caller that needs tools or a context size gets a refusal, never a guess. A daemon that reports nothing usable leaves every field unverified.
- A transport failure keeps the state its code belongs to: a refusal (`E_NON_LOOPBACK`, `E_REDIRECT`, `E_PROXY`, `E_CANCELLED`) stays a refusal; a transport-level failure (`E_DAEMON_UNREACHABLE`, `E_CORS`) is unavailable. A non-2xx answer is `E_HEALTH_FAILED`, never healthy.
- CORS: in the page a fetch failure is indistinguishable from a CORS refusal, so the browser profile returns `E_CORS` with a reason naming both, and the adapter passes it through as unavailable. The harness, where the distinction is visible, returns `E_DAEMON_UNREACHABLE`.
- Discovery is read-only: the test asserts the stub saw exactly one `GET /api/tags` and no `/api/pull`.
- Proven against a real loopback stub: 7 tests. A daemon that is not running is unavailable in both profiles; an adapter cannot bypass the transport (a public base URL is `E_NON_LOOPBACK`).
- Not in slice 3: no chat call (the gateway is slice 5), no budget (slice 4), no streaming.
