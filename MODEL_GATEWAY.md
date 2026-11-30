# Model Gateway Foundation — Forge AI (Phase 3)

Module: `brain/model-gateway.js` (`Forge.models`, `Forge.brain.models`)

## 1. Local-First Philosophy & Zero Surprise Cloud/Paid Usage

- **Decoupled from Brains**: Brains never call provider HTTP endpoints directly; they invoke `Forge.models.invoke({ brainId, ... })` or `ctx.model.invoke(...)`.
- **Local First**: Built-in local adapters (`ollama` on `localhost:11434/v1`, `lmstudio` on `localhost:1234/v1`, and `openai-local` on `localhost:8080/v1`) are prioritized by default (`preferLocal !== false`).
- **Real Health Checks Required**: `checkHealth(providerId)` verifies live HTTP connectivity and valid JSON `/models` output with timeout protection (`AbortController`). Local engines are never assumed installed or running.
- **No Automatic Local -> Cloud Fallback**: If local providers are offline, time out, or return errors, the gateway **never** silently falls back to cloud/paid adapters (`gemini`, `groq`, `openrouter`). Cloud adapters require explicit `cloudConsent: true` (and `allowCloudFallback: true` if fallback), plus a session-only key in `Forge.security`.

## 2. Adapter Contract

Every adapter registered via `Forge.models.registerAdapter(adapter)` provides:
- `providerId` (e.g., `'ollama'`, `'lmstudio'`, `'openai-local'`, `'gemini'`, custom adapter id)
- `adapterType`: `'local' | 'cloud'`
- `isPaid`: `boolean`
- `requiresKey`: `boolean`
- `capabilities`: `string[]` (`chat`, `code`, `streaming`, ...)
- `contextLimits`: `{ maxInputTokens, maxOutputTokens }`
- `healthCheck(config)` -> `Promise<{ available, models, error }>`
- `invoke(request, config)` -> `Promise<{ modelId, content, usageMetadata }>`

## 3. Normalized Response & Events

`Forge.models.invoke()` always returns `{ ok, providerId, adapterType, modelId, content, usageMetadata, latencyMs, fallbackUsed, error }` and emits:
- `model:connected`
- `model:disconnected`
- `model:error` (with `Forge.security.redactSecrets()` applied to all error strings).
