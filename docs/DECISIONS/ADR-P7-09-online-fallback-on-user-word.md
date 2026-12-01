# ADR-P7-09: automatic online fallback, on the user's word (proposal)

Status: DRAFT - proposed, decision verified against the record. Design note: `docs/P7_FALLBACK_DESIGN.md`. Nothing built.
PROVENANCE: both messages are now read from the observation record, not from a relay. The 15:35:31 voice note and the
15:36:08 voice note are quoted from the record below, each with its message id. The 15:36:08 one arrived while this ADR was
being written as a relay from main and was recorded as unverified; it has since been indexed and matches main's transcript
word for word, so the boundary that stood here is lifted. What is still open is not the decision but two of its details -
how visible he wants the switch, and which provider it uses - and both are with him.
Phase: P7 (Local Model Runtime)
Supersedes in part: ADR-002 (strict local-only), ADR-P7-01 (local-only contract), ADR-P7-05 (cloud removal), ADR-P7-08
(gateway: no cloud branch, no consent flag). ADR-P7-02's transport rules stand unchanged for the local path; the online
path is a separate, labelled transport, never a route into the daemon and never a tunnel.
Supersedes: the user's own instruction of 2026-12-01 01:38:46 (`wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUNENkVGODFFQTRBRDE1MEE5OUUwREI3MjlDREEyMDEA`,
"لا يستخدم أي API مدفوع أو نموذج سحابي أو Cloud Fallback") - for the fallback mode only, and only on the later word.

## Context: his words, with their sources
- 2026-12-01 15:35:31, WhatsApp voice note, `wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUM3Mjg3QjU4MTdCRTcyMjIxNkE2MTUzNTRBQUFFNTYA`,
  transcript read from the observation record: "لا خليهم عشان لو المحل كان واقف نستخدم الاونلاين." - keep them (the online
  models), because if the local one is down we use online. This is why slice 8 is cancelled: V5's cloud adapters, key
  flows and cloud UI stay.
- 2026-12-01 15:36:08, WhatsApp voice note,
  `wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUM4RUI4RUE3NDA0OEJBNjhDQzFCRDY0QzYzODJFNzUA`, transcript read from the observation
  record: "اه خليه لو المحل وقف يشتغل على الاونلاين يكمل ما يبداش من الاول." - yes, let it: if the local one stops, it works on
  online and continues, does not start from the beginning. It was his answer to main's question whether the switch should
  be automatic or his own manual choice, after main warned him that automatic means his prompts can leave the machine.
- 2026-12-01 01:38:46,
  `wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUNENkVGODFFQTRBRDE1MEE5OUUwREI3MjlDREEyMDEA`: "لا يستخدم أي API مدفوع أو نموذج سحابي أو
  Cloud Fallback" - no paid API, no cloud
  model, no cloud fallback. This is the instruction the later word reverses, for this case, and it is quoted rather than
  deleted so the record shows what changed and when.
Two of his own instructions now conflict. The later one governs the fallback mode; the earlier one still governs
`local-only` mode, which is unchanged.

## Decided by delegation (2026-12-01 15:43)
He answered the two open details, `wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUM1NjI4RDA0QzQ5MDgzMDYwQjc1NkZFODJCN0YzNzYA`, voice
note read from the record: "ماشي يا صاحبي اللي انت شايفه صح انا تعبان والله مش قادر مش مفوق بس اللي انت شايفه صح." - whatever you
see right, my friend; I am tired, I cannot focus, but whatever you see right. He delegated the choice of visibility and of
provider, so these are decided rather than assumed:
- Visibility: the full visible set - the first-in-session notice naming what leaves the machine, a badge on every online
  answer, and the transcript marker at the switch point. Not a dial he has to tune.
- Provider: his existing free path only (Gemini, the one V5 already uses). No new provider, no paid tier, no spend. With no
  key configured, the fallback fails closed with a clear result instead of doing nothing.
The limit of that delegation is recorded so it cannot drift: anything that SPENDS money, adds a provider or changes billing
still needs his explicit approval. A tired "whatever you see right" covers which of the proposed shapes to pick; it does not
cover a bill. He was tired when he said it, so the build keeps his remaining decisions at zero: no new settings he must
choose, no prompt he must answer, unless money is involved.

## Decision
1. A mode decides everything: `forge.model.mode` is `local-only`, `fallback-online` or `online-only`. `local-only` is
   today's behaviour exactly - no online transport constructed, no key read, no provider URL present in the process.
   His app ships in `fallback-online`. `online-only` is kept because V5 offers it and he wants the online models kept.
2. The fallback lives in a WRAPPER around the gateway (`packages/model/fallback.js`), never inside it. The gateway keeps
   no cloud branch, no consent flag and no fallback, because that is what makes the local-only proof a property of the
   gateway rather than a promise about a wrapper.
3. Only a local STOP falls back automatically: unreachable, unhealthy, wedged past the deadline, or no model installed.
   A deterministic property of the local model (a capability gap, an over-budget prompt) and an arrived-but-unusable
   answer (empty, truncated) do NOT spend an external call; they surface with a manual "ask online" action. A caller
   cancel NEVER falls back. The full table with reasons is in the design note.
4. Nothing is silent: the switch is announced the first time in a session, naming what leaves the machine; every online
   answer is badged; the transcript shows the switch point; settings show the mode and the last online call.
5. No spend and no new key flow: the online path reuses V5's existing provider configuration and key storage, and with
   no key configured it fails closed with a clear result instead of pretending. Which provider is used is his answer to
   give; main is asking him, and until he answers the design does not choose one.
6. If online fails too, the result carries both attempts in order - local first, then online - and reads as "local
   stopped, and online did not answer either", never as a plain local failure.

## Decisions taken inside the accepted shape (design review 1)
The reviewer accepted the shape and required four changes; these are the decisions, recorded here so the design note does
not carry them alone:
- Trigger keying: the wrapper classifies by the top-level code when it is specific, and by the most specific code in the
  attempt trail only when the top-level code is the aggregate `E_NO_LOCAL_MODEL`. Security refusals in the trail
  (`E_REDIRECT`, `E_NON_LOOPBACK`, `E_EGRESS_DENIED`, `E_PROXY`, `E_BAD_URL`, `E_CLOUD_DISABLED`) win over availability, so
  a redirect, a non-loopback endpoint and a deny-all transport each produce zero external attempts. An unrecognised code
  means no external attempt: the default is fail-closed. A cancel is the top-level `refused` `E_CANCELLED` with an empty
  trail, never a trail `E_CANCELLED` under `E_STREAM_TIMEOUT` (that is the adapter's own deadline).
- A dead endpoint is not re-waited on before every call: session-sticky "local is down" state, memory only, local attempt
  skipped while down, a read-only health probe before the first call after 60 seconds and at most once a minute, back in
  service on success, reset by a reload. Visible in settings.
- The online call is planned against the online profile and carries the online model id and provider; the local model id is
  never sent, and identity is checked against the online model, so a fallback is not `E_MODEL_MISMATCH` by construction. A
  conversation larger than the online window is `E_CONTEXT_BUDGET`, never a silent cut.
- The notice says what actually leaves: the whole conversation, including the contents and paths of files the task has read,
  plus the request; keys and credentials do not. It also says the free tier may use content to improve the provider's
  products (the paid tier says it does not), and he is being told that separately.
- `ONLINE_UNAVAILABLE` ships with its plain sentence and category in the same slice; the exact-coverage test in
  `tests/model/explain.test.js` makes a code without one a build failure.
- Design review 2 (F1): the online transport's allowlist is a FIXED host set in code (`generativelanguage.googleapis.com`
  for the free Gemini path), and the configured base URL must match it; anything else is refused before any socket opens,
  the same shape as the local literal-loopback refusal, with its own refusal and its own deny-all test. A configured host
  cannot be its own allowlist. Adding a host is a code change with a test and his explicit approval.
- Design review 2 (F2): the ordered rule gains its `online-only` step - local skipped entirely, the skip recorded, exactly
  one online attempt - with the mirror guarantee that `online-only` makes zero local attempts while `local-only` reads no key
  and makes zero external attempts.
- "No spend" is stated precisely: the free tier's quota can run out, and then the call fails closed - no paid retry, no key
  switch, no silent upgrade.

## What stays true, and what is retired
Stays true: the local path's transport rules (literal loopback, redirects refused, hostnames refused); the gateway's
absence of any cloud branch; `local-only` mode's zero external attempts, proven; the contract's closed code table (it
grows by one, with its test); no content policy (ADR-P7-07 stands - the fallback changes where an answer is computed,
not what may be said).
Retired: the unconditional sentence "no cloud request on the V6 path". It becomes mode-scoped and two-part: zero
external attempts with fallback off; with fallback on, an external attempt happens only after a named local stop, once
per call, never after a cancel, and always recorded with its destination.

## Doc lines this re-scopes (all rewritten to name the mode)
- `docs/P7_DESIGN.md`: the phase-summary sentence that cloud is removed from the V6 path with "no cloud adapter, no
  allowCloud, no fallback"; the slice list's slice 5 "no cloud branch or consent flag or fallback"; and the close-wording
  proposal's "no cloud request on the V6 model path".
- `docs/DECISIONS/ADR-P7-01-local-only-contract.md` (local-only contract) and
  `docs/DECISIONS/ADR-P7-05-cloud-removal-and-v5-preservation.md` (step 1's absolute removal).
- `docs/DECISIONS/ADR-P7-08-gateway-and-port-wiring.md` (no cloud branch, no consent flag - true of the gateway, and now
  explicitly not a claim about the wrapper).
- `docs/MODEL_RUNTIME.md`: M10 (V5's cloud path reachable) stops being migration debt and becomes the mechanism the
  fallback uses; a new row is added for the fallback itself when it is built.
- `docs/IMPLEMENTATION_STATUS.md`: the slice 5 and slice 6 sections' "no cloud fallback" sentences, marked mode-scoped.

## Consequences
- Prompts can leave his machine in `fallback-online` mode. That is the point of the decision and every surface says so.
- The proof surface grows: two corpora (fallback off, fallback on) instead of one, and every document that carried the
  old unconditional sentence must name its mode or it is wrong.
- The online path is new code that touches other people's services; it gets its own transport, its own allowlist, its
  own deny-all test, and its own review before it runs anywhere near his keys.

## Implemented in slice 9a
`packages/model/fallback.js` with `readMode`, `classifyLocalResult`, `createFallback`, and the constants the rule is built
from (`MODES`, `SECURITY_REFUSALS`, `LOCAL_STOPPED`). The ordered rule is implemented as designed: mode first (`local-only`
returns the gateway result untouched and never builds the online side), then the top-level cancel, then the wedged daemon,
then the aggregate `E_NO_LOCAL_MODEL` classified from its trail with security refusals winning, then the specific codes,
then fail-closed for anything unrecognised. The sticky local-down state, the health probe, the skip record, the `via`
marker and the both-trails result are in. `tests/model/fallback.test.js` pins each of them against the measured shapes.
Not yet: the online transport and its fixed host set, the notice, `ONLINE_UNAVAILABLE` with its explain entry, and the
fallback-on corpus - all slice 9b, which may not touch his key or make a real external call.

## Implemented in slice 9b
`packages/model/online-transport.js` with the fixed `ONLINE_PROVIDER_HOSTS` set and `classifyOnlineUrl`;
`packages/model/online-adapters.js` with the Gemini adapter over any injected transport; `packages/model/notice.js` with the
cause-specific notice and the badge label; and the two codes `E_ONLINE_HOST_REFUSED` and `E_ONLINE_UNAVAILABLE` in the closed
table with their explain entries. The corpus in `tests/model/online-path.test.js` drives the fallback wrapper and the real
adapter over a loopback stub of the provider API, so the path is proven without the provider, without his key and without a
quota. Not yet: the port choosing the modes, the rendered badge, and the mode-scoped rewording - slice 9c.

## Design review 3 (slice 9a) folded into 9b
The reviewer's 9a verdict found two behaviour defects and one note, all fixed here with tests that fail on the old code:
- F1a: with no online provider configured, a local stop no longer marks the endpoint down (it would disable the only working
  path) and the local result is returned with the reason "no online provider is configured".
- F1b: with no health probe injected, the down state expires after the probe interval, so local is retried on a timer.
- F2: a throwing online factory or a throwing provider call is caught and returned as `E_ONLINE_UNAVAILABLE` with both
  attempts and a reason naming only the failure class.
- Note: the design note now states the probe timing (first call after the stop is probed immediately, then at most once per
  interval), and an online answer naming no served model is `E_NO_MODEL_ID`, so `via.model` never overstates.

## Slice 9c decisions (port wiring)
- The mode is read ONCE, at install: changing it takes a reload, which is also what makes status().mode the truth for the
  session. A downgrade (no fallback in the bundle, or the fallback refusing to build) is recorded in status().reason instead
  of being silent.
- The key lives in settings (`forge.model.onlineKey`, plaintext in the browser's own localStorage, exactly like V5's own
  provider keys). That is the storage decision for now: it is the user's own browser profile, it is never logged, never put
  in a URL, and never sent anywhere but the provider header. A passphrase or OS keychain is a later decision, not something
  this slice pretends to have.
- The notice is first-per-session and the badge goes with every online answer; `model:fallback` carries the notice once,
  `model:served-online` carries the badge each time, and `model:online-failed` is emitted (no badge, no notice) when an
  online attempt did not serve. Nothing claims "answered online" unless the result is `served`.
- status().onlineCount counts answers (served), status().onlineFailures counts online attempts that did not serve.
