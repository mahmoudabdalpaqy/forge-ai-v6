# P7 online fallback - design note (r3, after review 1)

Status: accepted (r3) with F1/F2 applied; slices 9a and 9b are built against it, 9c remains (port wiring, rendered badge, mode-scoped rewording). Both of his messages are read from the observation record (ids in
ADR-P7-09); visibility and provider are decided by his 15:43 delegation; money is not delegated.
Review 1 required four changes (R1 trigger keying, R2 dead-endpoint retry, R3 online identity, R4 notice truthfulness);
this revision applies them, and every claim about what the wrapper sees is measured, not assumed: the reviewer's probe was
re-run against this tree and its output is quoted in section 1.

## What he asked for, with sources
- 15:35:31 voice note (`wamid ...QUM3Mjg3...`, from the record): "لا خليهم عشان لو المحل كان واقف نستخدم الاونلاين." - keep the
  online models, because if the local one is down we use online. Slice 8 cancelled; V5's cloud path stays.
- 15:36:08 voice note (`wamid ...QUM4RUI4...`, from the record): "اه خليه لو المحل وقف يشتغل على الاونلاين يكمل ما يبداش من
  الاول." - if the local stops, it works on online and continues, does not start over. His answer to automatic versus manual.
- 15:43:08 voice note (`wamid ...QUM1NjI4...`, from the record): "ماشي يا صاحبي اللي انت شايفه صح" - whatever you see right.
  Delegation of visibility and provider; money excluded.

## 1. The trigger: measured shapes, then one ordered rule
`forge.model.mode` in localStorage, read on every call: `local-only` (today, byte for byte), `fallback-online` (his app's
mode), `online-only` (kept, untouched). The decision is made in `packages/model/fallback.js`, a wrapper around the
unmodified gateway.

Review 1 was right: the wrapper does NOT see the cause in the top-level code for most local failures. Re-running the
reviewer's probe against this tree gives, exactly:

| probe case | state | top-level code | attempt trail |
| --- | --- | --- | --- |
| nothing listening | refused | `E_NO_LOCAL_MODEL` | `E_DAEMON_UNREACHABLE` |
| unhealthy daemon | refused | `E_NO_LOCAL_MODEL` | `E_HEALTH_FAILED` |
| redirect | refused | `E_NO_LOCAL_MODEL` | `E_REDIRECT` |
| CORS block | refused | `E_NO_LOCAL_MODEL` | `E_CORS` |
| non-loopback endpoint | refused | `E_NO_LOCAL_MODEL` | `E_NON_LOOPBACK` |
| deny-all transport | refused | `E_NO_LOCAL_MODEL` | `E_EGRESS_DENIED` |
| capability gap | refused | `E_CAPABILITY_REQUIRED` | (empty) |
| over budget | refused | `E_CONTEXT_BUDGET` | (empty) |
| wrong model | refused | `E_MODEL_MISMATCH` | (empty) |
| empty answer | unverified | `E_EMPTY_ANSWER` | (empty) |
| no model id | unverified | `E_NO_MODEL_ID` | (empty) |
| wedged past deadline | unavailable | `E_STREAM_TIMEOUT` | `E_CANCELLED` |
| caller cancel | refused | `E_CANCELLED` | (empty) |

So six causes arrive as the aggregate `E_NO_LOCAL_MODEL`, and three of them (redirect, non-loopback, deny-all) are
refusals this runtime made. A table keyed on the top-level code alone would fall back on a redirect, a non-loopback
endpoint and a deny-all transport. And the wedged-daemon row shows the second trap: its trail contains `E_CANCELLED`
(the adapter's own deadline), so "trail contains `E_CANCELLED`" is not a safe cancel check.

The rule, in order, first match wins. Anything unrecognised means NO external attempt: the default is fail-closed, because
the default spends money and sends his words out.

0a. Mode is `local-only`: no external attempt, ever. Nothing below is reached, no online transport is constructed and no
   key is read.
0b. Mode is `online-only`: the local attempt is skipped entirely and the skip is recorded on the result (`localSkipped:
   'online-only'`); exactly one online attempt follows. The mirror guarantee holds both ways: `online-only` makes zero
   local attempts, `local-only` reads no key and makes zero external attempts.
1. Top-level `refused` `E_CANCELLED` with an empty trail: the caller cancelled. NO. (The top-level code is authoritative
   for a cancel; a trail `E_CANCELLED` under `E_STREAM_TIMEOUT` is the adapter's deadline and is NOT a cancel.)
2. Top-level `unavailable` `E_STREAM_TIMEOUT`: the local daemon is wedged past the deadline. YES.
3. Top-level `refused` `E_NO_LOCAL_MODEL` (the aggregate): classify by the most specific code in the trail, in this
   precedence:
   a. any of `E_REDIRECT`, `E_NON_LOOPBACK`, `E_EGRESS_DENIED`, `E_PROXY`, `E_BAD_URL`, `E_CLOUD_DISABLED` present: NO. A
      guard refused; falling back would defeat the guard that refused.
   b. otherwise any of `E_DAEMON_UNREACHABLE`, `E_HEALTH_FAILED`, `E_CORS` present: YES.
   c. otherwise (only `E_MODEL_MISMATCH`, `E_NO_MODEL_ID`, or an empty trail): NO - a configuration fact, not a stop.
4. Top-level specific codes: `E_CAPABILITY_REQUIRED` NO (a property of the installed model, and the local model can never
   serve it); `E_CONTEXT_BUDGET` NO (the same oversized prompt sent to a paid provider is the most expensive silent
   mistake available); `E_MODEL_MISMATCH` NO; `E_EMPTY_ANSWER` / `E_TRUNCATED` NO (an answer arrived; marked unverified
   with a manual "ask online"); `E_NO_MODEL_ID` NO; `E_CANCELLED` NO.
5. Everything else: NO.

One external attempt per call, never a loop, no second provider, no retry chain.

Pins that must exist before the code is believed (each a test that fails on the old behaviour):
- redirect: zero external attempts;
- non-loopback endpoint: zero external attempts;
- deny-all transport: zero external attempts;
- wedged daemon (`E_STREAM_TIMEOUT` with `E_CANCELLED` in the trail): exactly one, and it is not read as a cancel;
- caller cancel (top-level `E_CANCELLED`, empty trail): zero;
- nothing listening / unhealthy / CORS: exactly one each;
- capability gap, over budget, wrong model, empty answer, no model id: zero each.

## 2. A dead endpoint is not re-waited on every call (review 1, R2)
Decided, as recommended: session-sticky "local is down" state, in memory only.
- After a fallback-eligible local stop, the endpoint is marked down with a timestamp; that call waits the local deadline
  once (the cost of the first switch), and it is not shortened, because a shorter deadline would cut good slow local
  answers.
- Later calls in the same session skip the local attempt and go straight online, so a dead daemon does not cost the full
  deadline before every answer.
- A read-only health probe (`adapter.health`, never a chat) runs before the first call after 60 seconds, and at most once
  per 60 seconds while the endpoint is down. On success the endpoint returns to service and the next call tries local first
  again, so a daemon he starts mid-session is picked up without a reload. In short: the first call after the stop is probed
  immediately, then at most once per interval.
- With no health probe injected, the down state expires after the same interval instead of lasting the session, so local is
  retried on a timer rather than abandoned (design review 3, F1b).
- When no online provider is configured, a local stop marks nothing down and returns the local result with the reason
  "no online provider is configured": marking it down would disable the only path that works (design review 3, F1a).
- The state is per endpoint and never persisted: a reload tries local first, once.
- When the local attempt is skipped because the endpoint is marked down, the result records it in the trail as
  "local skipped: down since HH:MM", so a fallback caused by a skip is distinguishable from a fresh failure.
- Settings show it plainly: "local: down since 15:41 - online in use", so the state is visible, not a hidden cache.
- An online side that throws - the factory or the provider call - is caught and returned as `E_ONLINE_UNAVAILABLE` with both
  attempts on the record and a reason naming only the failure class, never what the provider sent back (review 3, F2).
- `via.model` is the provider's own served model id or null: an online answer that names no model is `E_NO_MODEL_ID`, so the
  badge can never claim a model the provider did not name (review 3, note).

## 3. The online call does not inherit the local model's identity (review 1, R3)
- The online request is planned against the ONLINE profile: its own context window and output cap, resolved from the
  provider's declared model limits, with the same conservative default the local path uses when nothing is declared.
- The local model id is never sent to the provider, and the online model id is never compared with the local one:
  `checkModelIdentity` runs against the online model id and the online alias set. Otherwise every fallback would be
  `E_MODEL_MISMATCH` by construction, which is exactly what review 1 caught.
- The result carries the online model id and the provider in `via` (`{ where: 'online', provider, model }`), so nothing
  downstream can mistake the answer for a local one.
- A conversation larger than the online window is `refused` `E_CONTEXT_BUDGET` with a reason that says so ("this
  conversation is larger than the online model's window"), never a silent cut and never a partial send.

## 4. No restart: what carries, where the handover happens, no repeated work
- Where: inside the port, after the local result and before the app consumes it. The app never sees a failure; it sees one
  result carrying `via` and the fallback trail.
- What carries: the conversation, the app's plan and task state, and the caller's preference. The fallback re-sends exactly
  that to the online model.
- What does not carry: the local model's hidden generation state. "Continues" means the online model reads the same
  conversation, not that it resumes the same generation. V6 has no streaming today; when streaming arrives a partial answer
  is discarded and the answer marked online - two models' tokens are never stitched.
- No repeated half-finished tool call: model calls are pure and tools run after an answer; a fallback happens before any
  tool runs for that call, and tool results that already ran are in the transcript and are re-sent as context. Pin when
  built: a fallback after an executed tool result sends the transcript and executes nothing.
- The transcript shows the switch point: a visible marker where the local model stopped.

## 5. The notice, corrected (review 1, R4)
The first version said keys and local file paths are not sent. That was wrong: the conversation is what is sent, and if the
task read a file, that file's contents and its path are in the conversation. Corrected text, first fallback in a session:
- "The local model did not answer, so this reply comes from <provider>/<model>.
  What is sent: the whole conversation so far - including the contents and paths of any files this task has read - and this
  request.
  What is not sent: your API keys, your credentials, and anything outside this conversation.
  On the free tier, the provider may use what you send to improve its products."
- Every online answer carries a badge naming provider and model; the transcript marker marks the switch; settings show the
  mode, the provider and the last online call.
- On the free tier's data use: Google's Gemini API pricing page (fetched 2026-12-01) says content sent on the free tier may
  be used to improve Google's products, while the paid tier says it is not used for that. The provider here is the free
  tier, so the notice says the free-tier sentence. Main is telling him this separately.
- The notice's first line is cause-specific, taken from the same plain-words layer as everything else: a CORS block says
  "the page could not read the local model's answer" (the daemon may be running), an unreachable endpoint says nothing is
  listening, a wedged daemon says it did not answer in time. A user who reads "the local model is down" when the browser
  blocked the read would go and restart a daemon that had been running all along.
- The event `model:fallback` fires with the local cause and the destination.
- Settings also carry a session counter of online calls, so the cost of the fallback is visible at a glance rather than
  discovered later.
- Which object the port calls: `core/forge-model-port.js` calls `packages/model/fallback.js` (`invokeWithFallback`), which
  calls the gateway. One line in this note and one line in the port, so nobody has to guess the chain.

## 6. The online transport's allowlist is a fixed set (design review 2, F1)
"An allowlist of the configured host" guards nothing: if the configuration can choose the host, the configuration is the
allowlist. The rule is therefore fixed in code and the configuration must MATCH it, exactly the shape the local path uses
for literal loopback:
- `ONLINE_PROVIDER_HOSTS = ['generativelanguage.googleapis.com']` - the free Gemini path only, hard-coded.
- The configured online base URL must be https on one of those hosts, with no userinfo and no path tricks; anything else is
  refused before any socket opens, with its own refusal (not a local one), so an online attempt to an unlisted host is a
  named refusal and a test.
- The online transport gets its own deny-all variant and its own capture, so the fallback path can be proven with no real
  network, no key and no quota.
- Adding a host is a code change with a test and, because it changes where his words go, his explicit approval.

## 7. Provider, key and cost
- Provider: his existing free Gemini path only (decided by his 15:43 delegation). No new provider, no paid tier.
- Keys: V5's existing storage, entered in the app's settings, never in chat, never in a URL, never in a log.
- No spend, stated precisely: nothing in this design enables billing. The free tier has a quota, and if that quota runs out
  the call fails closed with a clear result ("the online model's free quota is exhausted") - no paid retry, no key switch,
  no silent upgrade. Running out is not a reason to spend.
- No key configured, or the provider unset: fail closed with a clear result, never a silent no-op.
- Anything that spends money, adds a provider or changes billing still needs his explicit approval before it is built.

## 7. The proofs, mode-scoped and not deleted
Claim 1 - fallback off (`local-only`): the slice 6 corpus unchanged (zero non-loopback attempts across served, wrong model,
empty answer, missing model id, cut prompt, capability gap, over-budget, redirect, hung daemon, CORS); a construction proof
that the wrapper in `local-only` never builds an online transport and never reads a key (mutation: making it build one must
die); and the gateway still accepts only `LOCAL_KINDS`. The P4 pin that the brain port's refusal message is byte-identical
to what P4 shipped gains a mode clause: byte-identical with the flag off and in `local-only`, and explicitly allowed to
differ in `fallback-online`, where the message carries the fallback outcome. Without that clause the pin would either block
the feature or be quietly deleted; neither is acceptable.
Claim 2 - fallback on (`fallback-online`): the pins in section 1, plus: a local `served` records zero external attempts; the
destination is recorded on the result and in a local record; the capture transport stays fail-closed (an unparseable URL
counts as non-loopback); the deny-all transport still refuses everything, so the whole fallback path is testable with no
network, no key and no quota.
Wording everywhere: "zero external attempts with fallback off; with fallback on, an external attempt only after a named
local stop, once per call, never after a cancel, always recorded with its destination."

## 8. When online fails too
Both attempts in order - local trail first, then the online attempt with its own code - and a reason that says "the local
model stopped, and the online model did not answer either". `unavailable`, with the new code (proposed name
`ONLINE_UNAVAILABLE`, state `unavailable`). It ships in the same slice as its plain sentence and its category in
`packages/model/explain.js`: the exact-coverage test there asserts every code in the table has exactly one explanation and
the table has no extras, so a code added without its sentence fails the build. Deliberately not written as an `E_` code
here, so the P7 doc gate keeps rejecting any code the table does not yet hold.

## 9. What this does not claim
- Not that prompts stay on his machine in `fallback-online` mode. They do not, by design, and the notice says exactly what
  leaves.
- Not that the provider is trustworthy, cheap or available, nor that its answer is as good; it is his existing free path,
  chosen by delegation rather than named by him.
- Not that the free tier keeps its current terms or quota.
- Not that the task continues inside the model; it continues in the app's context.
- Not that the automatic path covers a capability gap, an over-budget prompt, an empty or cut answer: those are manual, so
  an external call is never spent on something the local model could never serve.

## 10. Order of work after this re-read
- 9a: `fallback.js` with the ordered rule and the pins in section 1, the mode switch, the local-down state, and the
  fallback-off inertness proof (mutation-proven).
- 9b: `online-transport.js` (the fixed provider host set, redirects refused, deny-all variant), the online
  profile and identity rules, `via`, the badge, the notice, `ONLINE_UNAVAILABLE` with its explain entry, all exercised
  against a local stub of the provider API - never against the real provider, and never with his key.
- 9c: the fallback-on corpus, the P4 pin's mode clause, and the mode-scoped rewording of every document listed in ADR-P7-09.
Each slice keeps its own gate and its own review. Slice 7 (real-model evidence on his machine) is unaffected and open.
