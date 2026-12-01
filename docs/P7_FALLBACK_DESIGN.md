# P7 online fallback - design note

Status: DRAFT for reviewer review. NOTHING HERE IS BUILT. Both messages are read from the observation record (15:35:31 and
15:36:08, ids in ADR-P7-09). Visibility and provider are decided by delegation (15:43, ADR-P7-09); money is not delegated. Decision record: `docs/DECISIONS/ADR-P7-09-online-fallback-on-user-word.md`.
No code, no test, no bundle changed for this note.

## What he asked for, with sources
- 15:35:31 voice note (`wamid ...QUM3Mjg3...`, read from the record): "لا خليهم عشان لو المحل كان واقف نستخدم الاونلاين." -
  keep the online models, because if the local one is down we use online. Slice 8 cancelled; V5's cloud path stays.
- 15:36:08 voice note (`wamid ...QUM4RUI4...`, read from the record): "اه خليه لو المحل وقف يشتغل على الاونلاين يكمل ما يبداش
  من الاول." - if the local stops, it goes online by itself and continues, does not start from the beginning. He was told
  his prompts could leave the machine before he answered, and this was his answer to automatic versus manual.

## 1. The switch, and the exact trigger set
`forge.model.mode` in localStorage, read on every call: `local-only` (today, byte for byte), `fallback-online` (his
app's mode), `online-only` (kept, untouched by this design). The decision is made in `packages/model/fallback.js`, a
wrapper around the unmodified gateway.

| local result | automatic fallback? | why |
| --- | --- | --- |
| `E_DAEMON_UNREACHABLE` | YES | nothing is listening: the local model is not there. Exactly his "المحل واقف". |
| `E_NO_LOCAL_MODEL` | YES | every endpoint was tried and none answered, or none had a model installed. Same shape. |
| `E_HEALTH_FAILED` | YES | something answers on the port but is not a healthy daemon: the local model is not usable. Judgement call - a wrong service on the port could be a misconfiguration worth surfacing; ruled YES because the alternative is a dead app for a one-line fix he cannot see. |
| `E_STREAM_TIMEOUT` | YES | wedged past the deadline - "local stops" includes "stopped answering". Judgement call recorded: the deadline (120s default) is already spent before the switch, and it is NOT shortened when fallback is on, because a shorter deadline would cut good slow local answers. If the reviewer wants the switch to be quicker, that is a separate, visible setting. |
| `E_CAPABILITY_REQUIRED` | NO | deterministic property of the installed model, not a stop. Spending an external call for something the local model can never do is the wrong default; the answer surfaces with a manual "ask online". |
| `E_CONTEXT_BUDGET` | NO | same, and worse: the same oversized prompt sent to a paid provider is the most expensive silent mistake available. Manual action only, and only after re-planning for the online window. |
| `E_EMPTY_ANSWER`, `E_TRUNCATED` | NO | an answer did arrive; it is marked unverified and offers "ask online". Falling back silently would hide a bad local model. |
| `E_MODEL_MISMATCH`, `E_NO_MODEL_ID` | NO | configuration facts he must see; a fallback would hide a daemon serving the wrong model. |
| `E_CANCELLED` | NEVER | he stopped it. Going online would do the thing he cancelled. |
| `E_NON_LOOPBACK`, `E_REDIRECT`, `E_PROXY`, `E_BAD_URL`, `E_EGRESS_DENIED`, `E_CLOUD_DISABLED` | NEVER | transport-security refusals. Falling back would defeat the guard that refused; `E_CLOUD_DISABLED` is what `local-only` raises on purpose. |

One fallback per call, never a loop: local attempt, at most one online attempt, then a result. No retry chain, no second
provider.

## 2. No restart: what carries, where the handover happens, no repeated work
- Where: inside the port, after the local attempt returns and before the app consumes the answer. The app never sees a
  failure - it sees one result carrying `via` and the fallback trail - so nothing above the port restarts.
- What carries: the messages array (the whole conversation), the app's plan and task state, and the caller's model
  preference. The fallback re-sends exactly that to the online model.
- What does not carry: the local model's hidden generation state. "Continues" means the online model reads the same
  conversation, not that it resumes the same generation. V6 has no streaming today; when streaming arrives a partial
  answer is DISCARDED and the answer marked online - two models' tokens are never stitched.
- No repeated half-finished tool call: model calls are pure and tools execute after an answer. A fallback happens before
  any tool runs for that call, and tool results that already ran are in the transcript and are re-sent as context, so
  nothing is executed twice. Pin when built: a fallback after an executed tool result sends the transcript and executes
  nothing.
- The transcript shows the switch point: a visible marker at the message where the local model stopped ("switched to
  online here: local model did not answer"), so the record stays legible later.

## 3. The proofs, mode-scoped and not deleted
Claim 1 - fallback off (`local-only`): the slice 6 corpus unchanged (zero non-loopback attempts across served, wrong
model, empty answer, missing model id, cut prompt, capability gap, over-budget, redirect, hung daemon, CORS); plus a
construction proof that the wrapper in `local-only` never builds an online transport and never reads a key (mutation:
making it build one must die); plus the existing fact that the gateway accepts only `LOCAL_KINDS`.
Claim 2 - fallback on (`fallback-online`): a local `served` records zero external attempts; a local `E_CANCELLED`
records zero; each eligible cause records exactly one attempt, with its destination (provider host and model id) on the
result and in a local record; the capture transport stays fail-closed (an unparseable URL counts as non-loopback); the
deny-all transport still refuses everything and proves the fallback path testable with no real network and no key.
Wording everywhere: "zero external attempts with fallback off; with fallback on, an external attempt only after a named
local stop, once per call, never after a cancel, always recorded with its destination."

## 4. Visible notice at the switch, naming what leaves the machine
He did not ask for this; it is proposed because the switch changes where his words go.
- First fallback in a session, before it happens where the app can: a notice - "the local model did not answer. This
  reply will come from <provider>/<model>. What is sent: your conversation so far and this request. What is not sent:
  your API keys, your local file paths, and anything not in the conversation." One confirmation, remembered for the
  session.
- Every online answer carries a badge in the conversation naming the provider and model.
- The transcript marker from section 2 doubles as the switch point.
- Settings show the mode, the provider, and the time of the last online call.
- The event `model:fallback` fires with the local cause and the destination, so anything else in the app can react.
Decided by delegation (ADR-P7-09, 15:43): the full set above is what ships - the notice, the badge and the transcript
marker - because he delegated the choice with "whatever you see right". Not a dial he has to tune, and not silence.

## 5. Provider, key and cost
- Only the existing free path he already uses in V5: his own provider configuration and his own key storage. No new key
  flow, no key in a URL, no key in a log, no key in chat - keys are entered in the app's settings, as today.
- No spend: no paid tier is enabled by this design, no provider is added, and the design does not upgrade anything. If a
  provider needs billing that is not already configured, the fallback fails closed rather than spending.
- Provider, decided by delegation (ADR-P7-09, 15:43): his existing free Gemini path only - the one V5 already uses. No
  new provider, no paid tier, no spend.
- No key configured, or the provider unset: fail closed with a clear result ("online fallback is on but no provider is
  configured"), never a silent no-op.
- The delegation covers these choices, not money: adding a provider or anything that spends still needs his explicit
  approval before it is built.

## 6. When online fails too
The result carries both attempts in order - the local trail first, then the online attempt with its own code - and the
reason says "the local model stopped, and the online model did not answer either". It is `unavailable`, with a proposed
new code (name `ONLINE_UNAVAILABLE`, state `unavailable`; it becomes an `E_` code only when it enters the table with its
test in the build slice - deliberately not written as one here, so the P7 doc gate keeps refusing codes the table lacks).
Never a plain local failure, and never an empty answer.

## 7. What this does not claim
- Not that prompts stay on his machine in `fallback-online` mode. They do not, by design, and every surface says so.
- Not that the provider is trustworthy, cheap or available, nor that its answer is as good; it is his existing free path,
  chosen by delegation rather than by him naming it.
- Not that the task continues inside the model; it continues in the app's context.
- Not that keys are handled better than V5 handles them today; this reuses V5's handling.
- Not that the automatic path covers a capability gap, an over-budget prompt, an empty or cut answer: those are manual,
  by design, so an external call is never spent on something the local model could never serve.

## 8. Order of work after review
- 9a: `fallback.js`, the mode switch, the trigger table above, and the fallback-off inertness proof (mutation-proven).
- 9b: `online-transport.js` (allowlist of the configured provider host, redirects refused, deny-all variant for tests),
  `via`, the badge, the notice, `ONLINE_UNAVAILABLE`, exercised against a local stub of the provider API.
- 9c: the fallback-on corpus, and the mode-scoped rewording of every document listed in ADR-P7-09.
Each slice keeps its own gate and its own review. Slice 7 (real-model evidence on his machine) is unaffected and open.
