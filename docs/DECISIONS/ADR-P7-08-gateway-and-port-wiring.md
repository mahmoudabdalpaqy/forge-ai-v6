# ADR-P7-08: the V6 gateway, and how the brain port reaches it

Superseded in part: ADR-P7-09 (2026-12-01). The gateway itself keeps no cloud branch and no consent flag - that is now what makes the local-only proof a property of the gateway - and the online fallback lives in a wrapper around it.
Status: proposed (slice 5)
Phase: P7 (Local Model Runtime)
Supersedes: none

## Context
Slices 1-4 built the vocabulary, the transport, the adapters and the profiles. Nothing yet turns a brain port's invoke
into a model call, and V5's own gateway (`brain/model-gateway.js`) still carries cloud contract adapters, an `allowCloud`
flag and a consent gate. V6's execution path must have none of those, and the page is classic scripts, so the ESM package
reaches it through a generated bundle.

## Decision
- `packages/model/gateway.js` produces every answer the app can receive, and every one of them is a contract result. Its
  selection rule is the order of the endpoints it was given: `ollama` then `lmstudio` by default, both literal loopback.
  `LOCAL_KINDS` is the only set of endpoint kinds the constructor accepts, so a cloud endpoint cannot be registered - there
  is no cloud adapter, no `allowCloud`, no consent flag and no fallback branch to reach. When nothing answers the result is
  `refused` `E_NO_LOCAL_MODEL` with the attempt trail, never a switch to something else.
- A requested model that a daemon does not list is skipped for the next endpoint; a daemon that answers with a different
  model than the one asked for is `E_MODEL_MISMATCH`, and one that answers with no model id is `unverified`
  `E_NO_MODEL_ID`. An empty message is `unverified` `E_EMPTY_ANSWER`; a prompt that filled the window, or a reported count
  short of the estimate beyond the tolerance, is `unverified` `E_TRUNCATED`. None of these is `served`.
- N4 resolved: the adapter cannot tell its own timeout from a caller abort, and the gateway can, because it knows whether
  the caller's signal was aborted. Its own deadline is `unavailable` `E_STREAM_TIMEOUT` with a reason that says "a slow or
  wedged daemon, not a refusal of the request"; a caller abort is `refused` `E_CANCELLED`.
- N1 resolved: a DECLARED output cap above three quarters of the context window is clamped to the default quarter, and the
  clamp is recorded on the profile as `clampedFrom`, so a daemon cannot shrink the prompt budget to nothing while a normal
  declared cap is left exactly as declared.
- No content policy and no refusal template (ADR-P7-07): the prompt is sent verbatim and the answer returned verbatim. The
  gateway refuses on technical grounds only.
- The page reaches the package through `packages/model/browser-entry.js` bundled to `core/forge-v6-model.bundle.js` by
  `scripts/build-v6-core.mjs` (the P4 pattern), and `core/forge-model-port.js` installs `Forge.modelInvoke` only when
  `localStorage['forge.model.enforce'] === 'on'`. With the flag off nothing is installed and the brain port throws exactly
  what it threw before.
- `core/forge-brains.js` (a V6/P4 file, not a V5 one) gains a three-line seam: the port's invoke reads `Forge.modelInvoke`
  at call time and falls back to the original refusal. A test pins that exact message, so the V5/P4 behaviour is unchanged
  when the hook is absent.

## Consequences
- The app's model path is local-only by construction, not by a flag: the cloud code is not present to disable.
- The port wiring is opt-in and off by default, so nothing in the shipped app changes until someone turns the flag on, and
  the browser transport refuses every non-literal-loopback host even then.
- Not claimed: that the daemon is honest (M7), that a model is good, or that the page profile behaves the same in a real
  browser as in these tests (R1: the page profile is proven by unit tests over the transport's rules and options).

## Slice 5, review round 1
- F1: cancellation is real. `discover`, `capabilities`, `chat` and `health` take an optional per-call `init` whose signal
  reaches `call()`, where it is combined with the adapter's own deadline (`AbortSignal.any`, with an `addEventListener`
  fallback for runtimes without it). The gateway refuses at entry when the caller's signal is already aborted, so a cancel
  that arrives first sends nothing at all, and it stops the loop when a cancelled discovery was the caller's cancel. A
  mid-flight cancel now settles in tens of milliseconds instead of waiting for the deadline.
- F2: a daemon wedged before chat - it accepts the connection and never answers discovery - is `unavailable`
  `E_STREAM_TIMEOUT`, not `refused` `E_NO_LOCAL_MODEL`. When the attempt trail holds a timeout-cancel and the caller did
  not abort, the answer is the wedged-daemon one, which is the whole point of N4.
- N1: the cross-endpoint fallback for a requested model is pinned - a model only the second endpoint lists is served
  there, and the first endpoint never answers a chat.
- N2, recorded for slice 6: the port reduces a call to one user message built from `call.intent`, so a brain's role and
  identity are not carried into the prompt. Whether the prompt should carry them (and in what shape) is a slice 6 decision,
  not something this wiring should invent.
- N3: the port refuses a missing or blank intent as a caller error instead of sending an empty prompt.
- N4: the arithmetic in the P1 characterization comment is corrected to 53 V5 + 12 V6 = 65.
- N5, deliberate and recorded: a `capabilities` refusal returns immediately while a `discover` refusal falls through to
  the next endpoint. The first says something about the installed model (it cannot satisfy the requirement, or the daemon
  does not list it), which is an answer worth returning; the second says only that this endpoint cannot be used, which is
  what the next endpoint is for.
