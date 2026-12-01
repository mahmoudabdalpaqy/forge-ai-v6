# P7 - Local Model Runtime: design (DRAFT r2)

Status: ACCEPTED by design review round 2 (tag p7-design-r1), with corrections S1-S5 applied before slice 1 code.
Nothing here is implemented yet. P6 is closed (tag p6-closed). Scope calls in this document are the build's, not the user's instructions; where a call is the build's,
it says so. The user's own words for this build are quoted in "What P7 changes, and what it does not".

## Design acceptance (review round 2, verbatim)

"P7 design accepted (DRAFT r2, tag p7-design-r1) after design review round 2, with S1-S5 applied before slice 1 code. The runtime is one injected transport in two enforcement profiles - the page refuses any host that is not a literal loopback address, hostnames included, and never follows a redirect; the Node harness adds proxy refusal and DNS pinning and produces the capture evidence - one closed vocabulary with a 20-code table that no constructor can escape, Ollama and LM Studio adapters with declared capabilities and CORS as a user-side step, profiles with a labelled token estimate and a budget that refuses rather than truncates, truncation detected from the daemon's reported prompt tokens beyond a stated tolerance, a V6 gateway with no cloud branch or consent flag or fallback, the V6 brain port behind forge.model.enforce, and a capture/deny harness proving zero non-loopback attempts on the V6 model path. Cloud is removed from the V6 path in P7; V5's own cloud path is a named migration slice (slice 8) that runs only on the user's explicit approval, and until then the record says the shipped app still carries it. P7 cannot close its exit criterion here: the build and gates complete in this environment, and real-model evidence stays open until his local daemon exists. Not claimed: the honesty of the daemon (M7) or of other pages reaching it, proxy safety in the page, model quality, multi-device use, any model or OS not run, and Windows under EXCEPTION-001."

Mode scope (ADR-P7-09, 2026-12-01): every "no cloud / no fallback" sentence in this section is true of the gateway and of
`local-only` mode. In `fallback-online` mode an online attempt is made by the fallback wrapper around the gateway, never by
the gateway, and only after a named local stop. The unconditional "no cloud request" claim is retired and replaced by the
mode-scoped pair in `docs/P7_FALLBACK_DESIGN.md`.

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
  model-gateway-integration.test.js).
- What that gateway does NOT do: prove an endpoint is loopback; refuse a redirect; refuse a proxy; bound a context; keep
  cloud out of the SHIPPED execution path; or check that the model that answered is the model requested.
- The shipped execution path is `app.js`, not the gateway. Providers are tried top to bottom with cooldowns (`:81`,
  `:135`) and a queue retry (`:156`); the Gemini call puts the key in the URL (`:97`, `:122`); OpenAI-compatible calls
  send a Bearer header (`:101`, `:124`); keys live in memory for the tab only (`:156-158`).
- An egress policy exists for the helper path: `core/forge-policy.js` has an EGRESS host allowlist with a per-host `keys`
  flag (`:27-30`), a strict URL parser (`:63-98`) and a fetch wrapper (`:101`). It is off unless `forge.policy.enforce`
  is on, and it guards helper calls, not model calls.
- The V6 brain port has no model path: `core/forge-brains.js:66` throws "brains port invoke is not wired to a model
  gateway yet"; `core/forge-harness.js:28` records that refusal.
- A real loopback stub server is an accepted technique here: tests/brain/phase4-concurrency-models.test.js (`:94`) and
  tests/browser-optional/mock-model.cjs.
- `scripts/validate-local-models.mjs` probes `127.0.0.1:11434/v1`, `127.0.0.1:1234/v1`, `127.0.0.1:8080/v1` for
  `/models` and a ping, with `--strict`.
- No local daemon is available to this build. Two independent measurements, same result: the builder at
  2026-12-01T11:42:57Z (ollama NOT_RUNNING, lmstudio NOT_RUNNING, openai-local HTTP 404 on `:8080`, overall
  `PENDING_NO_LOCAL_DAEMON`) and the reviewer at 11:46:43Z (all NOT_RUNNING/404, `PENDING_NO_LOCAL_DAEMON`).

## Where the code runs, and what each environment can enforce (R1)
`packages/model/` is pure shared code plus a transport. The transport is the only place network rules live, and it has two
profiles because the page and a Node process can enforce different things:
- **Browser profile** (the page, where V6 runs). It can enforce: the host is a LITERAL loopback address (`127.0.0.0/8`,
  `::1`); hostnames are refused outright, `localhost` included, which disposes of DNS rebinding by construction rather
  than by a resolution check; `http:` (or `https:` when the base URL says TLS); an explicit port; no userinfo; no
  `0.0.0.0`, no link-local, no unix socket, no `*.ts.net`; and `redirect: 'error'`. It CANNOT pin DNS, cannot see proxy
  environment variables, and cannot assert that an attempt never left the process.
- **Node harness profile** (tests and scripts, where evidence is produced). The same rules, plus proxy-environment
  refusal (`HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` -> `E_PROXY`), plus the capture and deny-all transports.
Claims are split by environment and never blurred:
- In the page: "the transport refuses any host that is not a literal loopback address" - testable in the page's own unit
  tests, and the only host rule a page can honestly own.
- In the Node harness: "zero non-loopback attempts on the V6 model path", asserted from the capture log.
DNS pinning and proxy refusal are proven in the Node harness only, and the close wording says so.
Record: the page profile is proven by unit tests over `classifyBaseUrl` and by asserting the options passed to the
injected transport - not by a real browser run. "Redirects refused" in the page is an assertion about the options the
runtime sets; real-browser behaviour is unexercised.

## The decision that shapes P7
Strict local-only is a narrowing with a cost the user will feel. V5's own Settings note tells the user to reach a PC from
a phone through a tunnel (Cloudflare Tunnel or Tailscale Serve, `app.js:221`); V6 refuses that route and every other
non-loopback one. From another device there is no model unless a forwarder runs on the same machine, and the runtime
cannot see what such a forwarder does. Two browser facts belong beside that:
- CORS: a page can only read a loopback daemon that allows the app's origin (`OLLAMA_ORIGINS`, LM Studio CORS). That is a
  user-side setup step, listed as such, and a CORS failure maps to `unavailable` with a reason that says CORS.
- Any other page in the same browser can reach the same daemon. P7 neither causes nor prevents that; it is stated as a
  bound beside M7, not hidden.

## What P7 changes, and what it does not
The user's own words for this build, WhatsApp 2026-12-01 01:38:46 (wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUNENkVGODFFQTRBRDE1MEE5OUUwREI3MjlDREEyMDEA):
"يحافظ على كل وظائف V5" (preserves all V5 functions) and "لا يستخدم أي API مدفوع أو نموذج سحابي أو Cloud Fallback"
(no paid API, no cloud model, no cloud fallback).
- Additive-only, "no V5 file rewritten" and "byte-identical" are the BUILD's scope convention (docs/P6_DESIGN.md,
  docs/PLANNING.md), not the user's instruction. They are labelled that way everywhere in this bundle.
- P7 removes cloud from the V6 execution path completely: no cloud adapter, no `allowCloud`, no `cloudConsent`, no key
  input, no code path that reads a key, `E_CLOUD_DISABLED` before any socket.
- V5's cloud removal is a NAMED MIGRATION SLICE INSIDE P7 (slice 8), after the gateway slices, and it EXECUTES ONLY with
  the user's explicit approval. Reason: today V5's only working model path is cloud, and removing it before a local
  daemon runs on his machine would break the working app he tests at the end. Until his yes, the design and the phase
  report say plainly that the shipped app still carries V5's cloud path, and that "no cloud request" is met on the V6
  model path only.

## No content policy in the app (the user's product decision)
The user's message of 2026-12-01 14:06:59 (WhatsApp, wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhgWM0VCMEY5RTIxRjU4QTE4RjBFMTg2RQA=) asks
that the program have no ethics or standards of its own, so it will build anything: "محتاج اضيف حاجه لوينفع محتاك البرنامج ميكونش
عنده اخلاق او معاييير يعني ابرمج اى شئ". Recorded as a product fact in ADR-P7-07 and binding on every later slice:
- The V6 app adds NO refusal, filtering, moderation or content-policy layer of its own, and never refuses a request on
  content grounds. What comes back is the model the user installed; answer behaviour belongs to the model.
- The technical refusals in this design are unchanged and are not content refusals: the local-only transport rules, the
  cloud ban, the context budget, the capability and model-identity checks, and the honesty codes for an empty, truncated
  or unexplained answer. They protect invariants, not content.
- No later slice may add a content filter or a refusal template; a slice that thinks it needs one comes back to the user.
- Model recommendation is deferred to final testing on his machine, where open models trained without the usual refusal
  behaviour are an option he chooses.

## Threat rows (docs/MODEL_RUNTIME.md, written in slice 1 with its own doc gate)
- M1 cloud fallback on local failure - refuse, never switch. Slice 5.
- M2 a key or prompt reaching a non-loopback host. Slice 2.
- M3 escape through a redirect, DNS rebinding, a proxy variable, or a non-literal host. Slice 2 (page: literal-IP rule and
  `redirect: 'error'`; harness: proxy, DNS pinning, capture).
- M4 silent model substitution. Slice 3/4.
- M5 silent context truncation. Slice 4.
- M6 capability misdeclaration. Slice 3.
- M7 a loopback daemon that itself proxies to cloud. CANNOT DEFEND - the runtime cannot see behind loopback. Beside it:
  any other page in the same browser can reach the same daemon.
- M8 an empty or truncated answer read as success. Slice 5.
- M9 a stream that hangs or is cancelled. Slice 5.
- M10 the V5 cloud path still reachable on the V5 path after the V6 cutover. STATED CARRY, not planned: it is a statement
  about V5's code that P7 may not touch without the user's approval, so it sits in the cannot-defend/carry set with its
  reason (the P6 Q9 pattern) and slice 8 stays gated on his word. Because of that, PLANNED.P7 can genuinely empty at close.
The doc gate mirrors P6: every row cites a real test title, is PLANNED with its slice, or is in the explicit
cannot-defend set (M7 only), and `PLANNED.P7` must be empty at the phase close, asserted by a test.

## Slices (each with its own gate and independent review; sequential)
1. Contract, vocabulary, threat gate. `packages/model/contract.js`: the four states, ONE code table (below), and
   constructors that refuse a code not in the table. `docs/MODEL_RUNTIME.md` with rows M1-M10 and a P7 config in
   `scripts/threat-gate.mjs`. Tests: every code in the table is reachable through a constructor, every non-served result
   carries exactly one code, and every `E_` code named anywhere in the P7 docs is in the table (a doc scan).
2. Transport, two profiles. `classifyBaseUrl` as a pure function; the browser profile and the Node harness profile as
   above; a real `http.createServer` stub on `127.0.0.1` for the end-to-end cases.
3. Adapters: Ollama (`/api/tags`, `/v1/models`, `/v1/chat/completions`) and LM Studio (`/v1/models`,
   `/v1/chat/completions`) with `discover()`, `health()` and `capabilities(model)`; no SDK, no new dependency; a CORS
   failure is `unavailable` with `E_CORS`; discovery never pulls or downloads a model.
4. Profiles, budget, estimator. `estimateTokens()` - a documented heuristic (Latin ~3.6 chars/token, CJK ~1.8, plus a
   fixed per-message overhead), labelled an ESTIMATE, never called a tokenizer. The request sends the profile's context
   size explicitly (Ollama `options.num_ctx`; output cap via `max_tokens`). Over budget is `E_CONTEXT_BUDGET`, refused
   before the request. Truncation is detected after the fact: the daemon's reported prompt-token count is compared with
   the estimate, and a shortfall beyond 25% is `E_TRUNCATED` (`unverified`), never `served`.
5. Gateway. Strict local-only selection, no cloud branch, no consent flag, no fallback, no content policy or refusal template of any kind (ADR-P7-07) - true of the GATEWAY, which is what makes the local-only proof a property of it; the online fallback is a wrapper around it, reached only in `fallback-online` or `online-only` mode (ADR-P7-09) - deterministic `E_NO_LOCAL_MODEL`,
   model-substitution refusal, and the V6 brain port's `invoke` wired to it behind `forge.model.enforce` (off by
   default; V5 behaviour unchanged when off).
6. Offline and no-fallback proof. Capture transport and deny-all transport; the full V6 model path run with egress
   denied; tests for redirect, cloud URL, wrong model, empty answer, hung stream, CORS, capability gap, truncation.
   Assertion, phrased exactly: "zero non-loopback attempts on the V6 model path".
7. Real-model evidence (BLOCKED here): `npm run validate:models --strict` output plus one recorded V6 run with the
   served model id and digest, produced on the user's machine. No new code needed for it: the same suite and the same
   script produce it.
8. V5 cloud removal migration (EXECUTES ONLY ON THE USER'S EXPLICIT APPROVAL). Remove the cloud adapters, the provider
   key flows and the cloud UI path from V5, keep every local provider and every other V5 function, and prove with the
   V5 regression manifest that nothing else changed. If the user has not approved it when the earlier slices are done,
   this slice is reported as open and P7 does not claim cloud is gone.
   DECLINED by the user on 2026-12-01 15:35 ("keep the online models, in case the local one is down we use online"):
   slice 8 does not run, V5's cloud path stays, and no automatic cloud fallback is built while his answer on automatic
   versus manual is open (docs/IMPLEMENTATION_STATUS.md, "P7 slice 8, user decision").

## The code table (R2) - one list, every code named anywhere in the P7 docs
`refused`: `E_NO_LOCAL_MODEL`, `E_NON_LOOPBACK`, `E_REDIRECT`, `E_PROXY`, `E_BAD_URL`, `E_CLOUD_DISABLED`,
`E_CONTEXT_BUDGET`, `E_MODEL_MISMATCH`, `E_CANCELLED`, `E_EGRESS_DENIED`, `E_CAPABILITY_REQUIRED`, `E_ONLINE_HOST_REFUSED`.
`unavailable`: `E_DAEMON_UNREACHABLE`, `E_HEALTH_FAILED`, `E_CORS`, `E_STREAM_TIMEOUT`, `E_ONLINE_UNAVAILABLE`.
`unverified`: `E_EMPTY_ANSWER`, `E_TRUNCATED`, `E_NO_MODEL_ID`, `E_NO_USAGE`, `E_CAPABILITY_UNVERIFIED`.
Every non-served result carries exactly one code; `unavailable` carries one too. A code outside this table cannot be
constructed, and the doc scan in slice 1 fails when a P7 document names a code the table does not hold.

## Evidence plan
Slices 1-6 are provable here: the stub server serves `/v1/models`, a chat completion, a stream, a 302 to a public URL, a
wrong-model reply, a hung stream, an empty answer and a CORS-less origin. The capture and deny-all transports make the
network claim checked rather than asserted. Slice 7 needs the user's machine. Slice 8 needs the user's word.

## Close wording proposal, per environment (R1, R6)
"The V6 model path is local-only: in the page the transport refuses any host that is not a literal loopback address
(`localhost` and every other name refused, redirects refused, scheme/port/userinfo rules applied); in the Node harness
the same rules plus proxy-variable refusal and DNS pinning are proven, and the capture log shows zero non-loopback
attempts on the V6 model path. Ollama and LM Studio adapters discover models and capabilities, health checks run per
endpoint, profiles bound the context and a prompt over budget is refused, with truncation detected from the daemon's own
reported prompt-token count when the shortfall against a labelled estimate exceeds 25% (a smaller truncation is not
detected, and the wording says so). The V6 gateway has no cloud branch, no consent flag and no fallback - the online
fallback lives in a wrapper around it and is reached only in `fallback-online` or `online-only` mode - and the V6 brain port
is wired behind `forge.model.enforce`. Not claimed: the honesty of the local daemon (M7) or of any other page reaching
it, model quality, multi-device use, and any model not run here. The shipped app still carries V5's cloud path until the
slice 8 migration runs with the user's approval, so 'no cloud request' is met on the V6 model path only."

## Phase status wording (R6)
The phase report may never read "P7 closed" or "P7 passed". It reads: "build and gates complete; exit criterion open
pending the user's local daemon", and names the exact evidence still owed: `npm run validate:models --strict` output
plus one recorded V6 run with the served model id and digest, and confirms the harness needs no new code on his machine.

## What P7 will NOT claim
- Not that the daemon is honest, or that loopback means safe.
- Not that another page in the same browser cannot reach the same daemon.
- Not that the model is good, fast, or the right one for a task.
- Not multi-device or remote use; the tunnel advice in V5 is not a V6 feature.
- Not that V5's cloud path is gone: slice 8 was declined on 2026-12-01 15:35, so the shipped app keeps it.
- Not a proof for a model, GPU or OS that was not run.
- Windows stays deferred under EXCEPTION-001 (wamid ...RkI4ODcA) and is not exercised.
