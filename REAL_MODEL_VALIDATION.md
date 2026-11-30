# REAL_MODEL_VALIDATION.md — Model Gateway & Local Endpoint Validation

## Summary
Phase 4 tested the Model Gateway at two distinct levels and distinguishes strictly between **real local TCP/HTTP loopback integration** and **live external daemon availability (Ollama / LM Studio)**:

1. **Real HTTP/TCP Loopback Validation (Verified Passing in Container)**
   - Suite: `tests/brain/phase4-concurrency-models.test.js`
   - Method: Launches a real `node:http` server bound to `127.0.0.1:0` and routes real `globalThis.fetch` calls from `Forge.models` over real TCP sockets.
   - Verified scenarios:
     - `Forge.models.discoverLocalEndpoints()` detects configured local endpoints alongside default adapters (`ollama`, `lmstudio`, `openai-local`).
     - `Forge.models.testConnection('ollama', ...)` performs a real `GET /v1/models` health probe followed by a real `POST /v1/chat/completions` ping.
     - Single local model capacity pooling (`setProviderMaxConcurrent('ollama', 1)`) queues concurrent requests cleanly (`waitedForSlot: true`) without overloading local VRAM/RAM.
     - HTTP `500` errors on the local endpoint fail cleanly with **zero automatic fallback** to configured Gemini cloud endpoints.
     - Malformed JSON (`{not-json`) fails safely without uncaught exceptions.
     - Slow responses respect `AbortController` timeouts cleanly.
     - Connection-refused ports (`127.0.0.1:1`) return `{ available: false }` with redacted error metadata.

2. **Live External Daemon Probe (`npm run validate:models` / `scripts/validate-local-models.mjs`)**
   - Executed in container on `2026-11-29T15:06:43Z`:
     - `ollama` (`http://127.0.0.1:11434/v1`): `NOT_RUNNING` (`fetch failed` — no Ollama daemon running in container).
     - `lmstudio` (`http://127.0.0.1:1234/v1`): `NOT_RUNNING` (`fetch failed` — no LM Studio daemon running in container).
     - `openai-local` (`http://127.0.0.1:8080/v1`): Non-JSON HTML response (`<!doctype ...`) from an unrelated local service; rejected cleanly as non-OpenAI endpoint.
     - Overall Probe Status: **`PENDING_NO_LOCAL_DAEMON`**.

---

## How to Run Live Local Model Validation on a Workstation
1. Start **Ollama** (`ollama serve` with at least one pulled model such as `qwen2.5-coder:7b`) or **LM Studio** local server (`http://127.0.0.1:1234/v1`).
2. Run:
   ```bash
   npm run validate:models
   ```
   (Use `node scripts/validate-local-models.mjs --strict` in CI/local checks to require at least one live local model ping to pass.)
3. In the Forge UI, open **Brains** -> click **Check Local Models** and **Ping Selected Local Model** to inspect live connectivity directly in the browser.
