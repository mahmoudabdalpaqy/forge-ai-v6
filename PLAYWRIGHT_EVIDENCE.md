# Playwright / real-browser evidence

Run on 2026-11-29 against https://mahmoudabdalpaqy.github.io/forge-ai/ (commit 85b71be) with playwright-core 1.x driving system Google Chrome (headless). Script: tests/e2e/editor.e2e.cjs.

Measured results:
- Monaco loads from ./vendor/monaco/vs (loader 200); Forge.ide.editor mode is "monaco", not the fallback.
- A new file e2e/hello.ts opens in a real .monaco-editor instance (1 instance in the DOM).
- Real keystrokes typed into the editor reach the workspace draft; the file becomes dirty, saveFile clears the dirty flag.
- The TypeScript worker runs: "Type 'number' is not assignable to type 'string'." reported as a marker on the typed file.
- Console: only a favicon 404. No page errors. No HTTP status 400 or higher on app resources.
- The first-run "how it works" overlay (#howx) covers the page on first visit and must be dismissed before clicking tabs. This is by design.

Not covered: live Ollama / LM Studio / cloud model calls, mobile layout interaction, multi-file refactors.

## Real AI model end to end (2026-11-29)

Harness: tests/e2e/relay-pollinations.cjs is a localhost relay (127.0.0.1:8181) that exposes an OpenAI-compatible /v1 API (including SSE streaming) in front of the free, keyless Pollinations text endpoint. Forge talks to it as an "ollama"-kind local endpoint. The model is a real hosted LLM (reported as gpt-6-luna-classic); no API key was used. This is not a local Ollama run and not Gemini.

- tests/e2e/gateway-real-model.e2e.cjs: Forge.models.checkHealth is available, Forge.models.invoke returned real code (function add(a, b) { return a + b; }) in about 6.5 s.
- tests/e2e/chat-real-model.e2e.cjs: Build mode, prompt "counter page". Forge streamed the reply, wrote index.html (2,896 bytes) and THIRD_PARTY.md in about 6 s, the pre-write gate and specialist review passed, the preview rendered, and two real clicks on the button moved the counter 0 to 2. No page errors.

Bugs found by this run and fixed:
1. Preview iframe (#frame) stayed unrendered in Chrome: layout boxes were 0x0, so the preview showed a blank white area. Fix: render() now replaces the iframe element with a fresh one on every render (same for the IDE preview frame). After the fix the button measured 48 px high and was clickable.
2. A relay without SSE gave "empty reply" in the chat (the chat path streams). Harness only, not Forge.

Not covered: Gemini with a real key, local Ollama or LM Studio, long multi-file builds, mobile layout.
