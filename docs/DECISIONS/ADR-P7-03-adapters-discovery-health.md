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

## Slice 3, review round 1
- F1 (required): LM Studio claimed `streaming` as declared for any model. It now reports `unverified` unless the entry actually declares a capability list, and `requireCapabilities(record, ['streaming'])` refuses on a bare entry.
- F2 (required): a malformed model list threw out of the adapter, and a nameless entry became a model with an empty id that a later slice could have selected. Discovery now drops a null entry, a non-object and an entry without a usable id, so anything can listen on a port without crashing the runtime or inventing a model.
- N1: a per-model 404 is `E_MODEL_MISMATCH` ("that model is not installed") in both adapters, not `E_HEALTH_FAILED`.
- N2: `requireCapabilities` with no list or an empty list fails closed with `E_CAPABILITY_REQUIRED`; an omitted requirement is never a pass.
- N3: adapter successes carry no `state` field. `state` and the four contract states belong to results the gateway produces (slice 5); `isResult` is false for an adapter result, and a test pins that.
- N5: an adapter refuses construction without a transport and without a base URL, instead of throwing a TypeError at call time.
- N4, recorded for slice 5: a timeout surfaces as `E_CANCELLED` "the request was cancelled", and the adapter cannot tell its own timeout from a caller abort. Slice 5's user-facing copy must not tell someone with a wedged daemon that the request was refused.

## Slice 3, follow-up
- The N1 alignment is scoped to per-model calls. A 404 from a per-model `capabilities(model)` call is `E_MODEL_MISMATCH`; a 404 from discovery or health means the daemon does not serve that endpoint at all (another service holding the port, or an older build), so it stays `unavailable` / `E_HEALTH_FAILED`. Unscoped, the mapping told a user with a foreign service on 11434 that their model was missing and turned an unavailable daemon into a policy refusal that slice 5 would report as a refusal.
- Coverage pins adopted: a 404 on discovery and on health stays `E_HEALTH_FAILED` in both adapters while a per-model 404 stays `E_MODEL_MISMATCH`; a passing `requireCapabilities` carries no `state`; LM Studio reads a present capability array in the vocabulary it speaks (a declared absence is a declared `false`, never a guess); a base URL with a trailing slash reaches `/api/tags`, not `//api/tags`; a daemon that never answers is cancelled by the timeout as `E_CANCELLED`; a daemon that answers without a model list is `unavailable`, not an empty library.
- Recorded, no code change: LM Studio's capability vocabulary here is Ollama's (`completion`/`chat`). If LM Studio ever ships its own vocabulary, an array in that vocabulary reads as a declared absence, which fails closed rather than assuming streaming.
