# Model runtime threat rows (P7)

The rows P7 has to answer, one per way a local-only model runtime can quietly stop being local or quietly report success
it does not have. The gate is the same module as the P5 threat model and the P6 quality model
(`scripts/threat-gate.mjs`, `P7_CONFIG`), checked by `tests/quality/model-runtime-doc.test.js`: a row is defended only
with a `Test: "<exact substring of a real title>"` marker, PLANNED only when its id is in the explicit planned set with
that slice, and undefended only when its id is in the explicit cannot-defend/carry set with a reason in code. The phase
close asserts `PLANNED.P7` is empty.

## Rows
- M1 cloud fallback on local failure: a local call fails and something answers from a cloud provider. In `local-only` mode (the default) the runtime refuses instead, and the gateway itself has no cloud branch to reach; in `fallback-online` mode the fallback answers only from the fixed provider host set, the result carries both attempts and names the provider, and the first reply carries the notice. Test: "gateway: a local failure is refused as E_NO_LOCAL_MODEL and nothing else is tried - no cloud adapter, no fallback", "port modes: fallback-online wraps the gateway, and with no key the online side is not built"
- M2 a key or a prompt reaching a non-loopback host: the request goes somewhere other than the local daemon. Test: "transport: a public host is refused as E_NON_LOOPBACK before any socket is opened"
- M3 escape through a redirect, a DNS-rebinding name, a proxy variable or a non-literal host. Page: literal-IP rule and redirect refused; harness: proxy, DNS pinning, capture. Test: "transport: a 302 to a public URL is refused as E_REDIRECT and never followed", "transport: the node-harness profile refuses a proxy environment variable as E_PROXY"
- M4 silent model substitution: a different model than the one requested answers and nothing says so. Test: "profiles: a different model than the one requested is refused as E_MODEL_MISMATCH unless the profile declares the alias"
- M5 silent context truncation: a prompt over the budget is cut and the answer is presented as complete. Test: "profiles: a prompt over the budget is refused as E_CONTEXT_BUDGET before any request body exists, never truncated", "profiles: truncation is detected from the daemon prompt-token count beyond the 25% tolerance"
- M6 capability misdeclaration: tools, streaming or a context size claimed by a daemon that does not serve it. Test: "adapters: a capability the daemon did not declare is refused as E_CAPABILITY_REQUIRED, never assumed", "adapters: a daemon that reports no capabilities leaves every field unverified"
- M7 a loopback daemon that itself proxies to cloud: the runtime cannot see behind loopback. CANNOT DEFEND - the daemon is the user's to trust, and any other page in the same browser can reach it too; P7 neither causes nor prevents that.
- M8 an empty or truncated answer read as success. Test: "gateway: an empty answer is E_EMPTY_ANSWER and a cut prompt is E_TRUNCATED, never served"
- M9 a stream that hangs or is cancelled and leaves a run in limbo. Test: "gateway: its own timeout is an unavailable E_STREAM_TIMEOUT at any step, and a caller cancel is a refused E_CANCELLED", "gateway: a daemon wedged before chat is an unavailable E_STREAM_TIMEOUT, never E_NO_LOCAL_MODEL", "gateway: a caller cancel that arrives first sends nothing at all"
- M10 the V5 cloud path still reachable on the V5 path: CANNOT DEFEND in P7 - a statement about V5's code that P7 may not touch without the user's approval (the P6 Q9 pattern); the user declined slice 8 on 2026-12-01 15:35, so V5's cloud path stays and this remains a stated carry, not a planned defence. ADR-P7-09 proposes making that same V5 cloud path the mechanism of an automatic online fallback in `fallback-online` mode; the row gains a fallback-specific defence when that slice is built, and until then the carry stands for both readings.

## What these rows do not cover
Model quality, speed, GPU behaviour, multi-device use, and anything on a model or OS not run here. Windows stays deferred
under EXCEPTION-001. The machine the local model is sized for, its real numbers, the model-cache placement and what is
measured there versus only calculated are in `docs/LOCAL_MACHINE.md`.
