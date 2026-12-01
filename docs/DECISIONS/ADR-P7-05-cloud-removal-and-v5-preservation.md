# ADR-P7-05: cloud removed from the V6 path now; V5 cloud removal is a gated migration slice

Superseded in part: ADR-P7-09 (2026-12-01). Slice 8 was declined by the user, and V5's cloud adapters become the mechanism an online fallback uses rather than debt to remove.
Status: DRAFT r2 - proposed (revised after design review 1, R5)
Phase: P7 (Local Model Runtime)
Supersedes: none

## Context
The spec's P7 scope says to remove cloud providers and cloud key flows from the execution path. The user's own words for
this build, WhatsApp 2026-12-01 01:38:46 (wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUNENkVGODFFQTRBRDE1MEE5OUUwREI3MjlDREEyMDEA): "يحافظ على كل وظائف V5" (preserves all V5 functions) and
"لا يستخدم أي API مدفوع أو نموذج سحابي أو Cloud Fallback" (no paid API, no cloud model, no cloud fallback). Review 1 corrected a provenance error in the first draft: additive-only, "no V5 file rewritten" and
"byte-identical" are the BUILD's scope convention (docs/P6_DESIGN.md, docs/PLANNING.md), not the user's instruction, and
they must not be attributed to him. The shipped execution path is V5 app.js, and today V5's only working model path is
cloud; the user tests at the end.

## Decision
Two steps, both named:
1. In P7's own path, cloud is removed completely: no cloud adapter, no `allowCloud`, no `cloudConsent`, no key input, no
   code path that reads a key. A cloud URL is `E_CLOUD_DISABLED` before any socket, and the refusal is a test.
2. V5's cloud removal is slice 8, a NAMED MIGRATION SLICE INSIDE P7, after the gateway slices. It removes V5's cloud
   adapters, provider key flows and cloud UI path while keeping every local provider and every other V5 function, and it
   uses the V5 regression manifest to show nothing else moved. It EXECUTES ONLY ON THE USER'S EXPLICIT APPROVAL, because
   removing the only working model path before a local daemon runs on his machine would break the app he tests at the
   end. Until that approval the design and the phase report state plainly: the shipped app still carries V5's cloud path,
   and "no cloud request" is met on the V6 model path only.
The V6 brain port (`core/forge-brains.js:66`) is wired to the V6 gateway behind `forge.model.enforce`, off by default, so
V5 behaviour is unchanged when the switch is off.

## Consequences
- The phase exit "no cloud request" is provable on the V6 model path only; the V5 path is stated, not claimed.
- Slice 8 is open until the user says yes, and the phase report says so rather than quietly closing it.
- The build's scope convention is labelled as the build's, and the user's two sentences are quoted as his.

## User decision, 2026-12-01 15:35
The approval this ADR makes step 2 conditional on was asked for and declined. His answer, relayed by main from a 15:35
voice note: keep the online models, "in case the local one is down we use online". So step 2 does not run, V5 keeps its
cloud adapters, key flows and cloud UI, and the phase record states that rather than closing it. The answer also conflicts
with his own 2026-12-01 01:38 instruction (no paid API, no cloud model, no cloud fallback): an automatic cloud fallback is
therefore NOT built, and whether he wants an automatic fallback or a manual choice is open with him. Step 1 is unaffected -
the V6 gateway has no cloud branch at all; the automatic online fallback the user later asked for (2026-12-01 15:36) lives
in a wrapper around that gateway, in `fallback-online` / `online-only` mode, and never inside it (ADR-P7-09).
