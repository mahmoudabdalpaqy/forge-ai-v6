# P7 - Local Model Runtime: design (DRAFT r1)

Status: DRAFT for review. Nothing here is implemented. P6 is closed (tag p6-closed); no P7 code is merged before this
design and its ADRs are accepted. The product-scope calls below are the builder's calls, not the user's own words.

Scope from the V6 spec (P7, "Local Model Runtime"; phase exit: every inference is local, proven; no cloud request):
1. Redesign the Model Gateway for strict local-only.
2. Ollama and LM Studio adapters with endpoint, model and capability discovery.
3. Loopback enforcement and redirect / DNS / proxy protection.
4. Model profiles, context budget, health checks.
5. Remove cloud providers and cloud key flows from the execution path.
6. Offline mode and no-fallback tests using network capture / deny.

## What already exists, measured (this design builds on it, it does not replace it)
- `brain/model-gateway.js` (727 lines) registers three local OpenAI-compatible adapters - ollama `:11434`, lmstudio
  `:1234`, openai-local `:8080` (`:281-283`) - and three cloud contract adapters - gemini, groq, openrouter
  (`:284-286`). The Gemini adapter builds a URL with the key in the query string (`:237-238`). Selection skips a cloud
  adapter unless `allowCloud && cloudConsent` (`:318-327`), and the no-model message names the blocked cloud fallback
  (`:353-354`). V5 therefore already refuses a SILENT local->cloud fallback, and two tests pin that (tests/brain/
  model-gateway-integration.test.js: "Model Gateway blocks automatic fallback from failed local providers to cloud/paid
  adapters", "Model Gateway prioritizes local providers, blocks silent local->cloud fallback, ...").
- What that gateway does NOT do: prove the local endpoint is loopback; refuse a redirect; refuse a proxy; bound the
  context; keep cloud out of the SHIPPED execution path; or check that the model that answered is the model requested.
- The shipped execution path is `app.js`, not the gateway. Providers are tried top to bottom with cooldowns (`:81`,
  `:135`) and a queue retry (`:156`); the Gemini call puts the key in the URL (`:97`, `:122`); OpenAI-compatible calls
  send a Bearer header (`:101`, `:124`); keys live in memory for the tab only (`:156-158`) and legacy persisted keys are
  removed (`:158`).
- An egress policy already exists, for the helper path: `core/forge-policy.js` holds an EGRESS host allowlist with a
  per-host `keys` flag (`:27-30`), a strict URL parser that refuses userinfo, odd ports and non-http(s) (`:63-98`), and
  a fetch wrapper (`:101`). It is OFF unless `forge.policy.enforce` is on, and it guards helper calls, not model calls.
- The V6 brain port has no model path: `core/forge-brains.js:66` throws "brains port invoke is not wired to a model
  gateway yet". `core/forge-harness.js:28` records that refusal.
- A real loopback stub server is already an accepted technique in this repo: tests/brain/phase4-concurrency-models.test.js
  (`:94`, "real HTTP/TCP loopback server integration") and tests/browser-optional/mock-model.cjs.
- `scripts/validate-local-models.mjs` probes `127.0.0.1:11434/v1`, `127.0.0.1:1234/v1` and `127.0.0.1:8080/v1` for
  `/models` and a ping, with a `--strict` flag.
- Measured in this environment today (2026-12-01T11:42:57Z): ollama NOT_RUNNING, lmstudio NOT_RUNNING, openai-local
  HTTP 404 on `:8080`. Overall `PENDING_NO_LOCAL_DAEMON`. No local model is available to this builder.

## The decision that shapes P7
Strict local-only is a narrowing with a cost the user will feel: V6 talks only to a model on the same machine over
loopback. V5's own Settings note tells the user to reach their PC from a phone through a tunnel (Cloudflare Tunnel or
Tailscale Serve, `app.js:221`), and that is exactly what V6 will refuse. From another device V6 has no model unless the
user runs a forwarder on the same machine, and the runtime cannot prove what such a forwarder does with the request.
The design states this once, plainly, rather than discovering it at cutover.

## What P7 changes, and what it does not
Changes, additively, under `packages/model/`: one injected transport, Ollama and LM Studio adapters, model profiles, a
strict local-only gateway, and an evidence harness. The V6 brain port is wired to that gateway behind a switch.
Does not change: `app.js`, `brain/model-gateway.js` and the rest of V5 stay byte-identical in P7. The app keeps its V5
provider list, its cloud UI and its V5 gateway until a migration slice the user approves.
This is the one place where the spec's wording and the additive-only rule pull apart: "remove cloud providers and cloud
key flows from the execution path" is done for the V6 execution path in P7, and removing them from V5's path is carried
explicitly, not claimed. The design review should settle whether that split is acceptable or whether the V5 removal is
its own slice here.

## Threat rows (docs/MODEL_RUNTIME.md, written in slice 1 with its own doc gate)
- M1 cloud fallback on local failure - the gateway must refuse, not switch. Slice 5.
- M2 a key or prompt reaching a non-loopback host. Slice 2.
- M3 escape through a redirect, DNS rebinding, a proxy environment variable, or a non-literal host. Slice 2.
- M4 silent model substitution: a different model than requested answers and nothing says so. Slice 3/4.
- M5 silent context truncation: a prompt over the budget is cut and the answer is presented as complete. Slice 4.
- M6 capability misdeclaration: tools, streaming or a context size claimed by a daemon that does not serve it. Slice 3.
- M7 a loopback daemon that itself proxies to cloud. CANNOT DEFEND - the runtime cannot see behind loopback; stated, with
  what the user can do about it (run the daemon they trust).
- M8 an empty or truncated answer read as success. Slice 5.
- M9 a stream that hangs or is cancelled and leaves a run in limbo. Slice 5.
- M10 the V5 cloud path still reachable after the V6 cutover. Stated as a carry until the migration slice.

## Slices (each with its own gate and independent review; sequential)
1. Contract, vocabulary and threat gate. `packages/model/contract.js` with closed states (`served`, `refused`,
   `unavailable`, `unverified`), error codes, and `docs/MODEL_RUNTIME.md` rows M1-M10 gated by `scripts/threat-gate.mjs`
   (a P7 config) plus `tests/quality/model-runtime-doc.test.js`. No execution change.
2. Transport and loopback enforcement. One injected `transport` (fetch-shaped). Base URL must be a literal loopback
   address (`127.0.0.0/8`, `::1`) or `localhost` whose resolution is loopback; http only (https only if the daemon
   serves TLS on loopback); no userinfo, no odd port, no unix socket, no `*.ts.net`; `redirect: 'error'`; proxy
   environment ignored and refused if set for this path. Codes: `E_NON_LOOPBACK`, `E_REDIRECT`, `E_PROXY`,
   `E_BAD_URL`. Proven against a real loopback stub server plus a public-host attempt that must never leave the process.
3. Adapters: Ollama (`/v1/models`, `/api/tags`) and LM Studio (`/v1/models`), discovery, capability probe (streaming,
   tools, context size) and health checks through the injected transport, with `unavailable` when the daemon is absent.
   No SDK, no new dependency.
4. Profiles and budget. Per-model profile (context window, max output, tools, streaming), budget = min(profile,
   measured), refusal over silent truncation, token accounting from the response when present and `unverified` when not.
5. Gateway. Strict local-only selection with no cloud branch, no consent flag and no fallback; deterministic
   `E_NO_LOCAL_MODEL`; model-substitution refusal (the served model id must match the requested one or the result is
   `refused`/`unverified` by rule); the V6 brain port's invoke wired to it behind `forge.model.enforce`.
6. Offline and no-fallback proof. A capture transport records every attempt (URL, host, decision); a deny-all transport
   runs the whole V6 path with egress denied; tests for redirect, rebinding, proxy, cloud-URL, and a matrix of
   no-silent-success cases. Assertion: zero non-loopback attempts on the V6 path.
7. Real-model evidence (BLOCKED here): `npm run validate:models --strict` on the user's machine plus one recorded V6 run
   with the served model id and digest. Measured today: `PENDING_NO_LOCAL_DAEMON`. Under the user's standing rule a
   missing local model is a phase blocker, never a reason for cloud, so P7 cannot close its exit criterion in this
   environment.

## Evidence plan
Slices 1-6 are provable here: a real `http.createServer` stub on `127.0.0.1` (the technique tests/brain/
phase4-concurrency-models.test.js already uses) serves `/v1/models`, a chat completion, a stream, a 302 to a public URL,
a wrong-model reply and a hung stream. The capture and deny-all transports make "no cloud request" a checked assertion
rather than a claim. Slice 7 is the only part that needs hardware and a daemon this builder does not have.

## Close wording proposal (to be fixed by the design review)
"P7: a local-only model runtime. One transport that refuses anything but loopback, with redirect, rebinding and proxy
paths refused; Ollama and LM Studio adapters with discovery, capabilities and health; model profiles and a context
budget that refuses rather than truncates; a gateway with no cloud branch, no consent flag and no fallback; the V6 brain
port wired behind a switch; and a capture/deny harness that proves the V6 path makes zero non-loopback attempts. Not
claimed: the honesty of the local daemon (M7), model quality, multi-device use, V5's own cloud path (carried until a
migration slice), and any model or toolchain not run here. Real-model evidence on the user's machine is pending: this
builder measured PENDING_NO_LOCAL_DAEMON."

## What P7 will NOT claim
- Not that the daemon is honest, or that loopback means safe.
- Not that the model is good, fast, or the right one for a task.
- Not multi-device or remote use; the tunnel advice in V5 is not a V6 feature.
- Not that V5's cloud path is gone; that is a migration slice with the user's approval.
- Not a proof for a model, GPU or OS that was not run.
- Windows stays deferred under EXCEPTION-001 (wamid ...RkI4ODcA) and is not exercised.
