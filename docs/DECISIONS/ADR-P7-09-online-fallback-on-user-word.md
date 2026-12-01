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
- 2026-12-01 01:38:46, `wamid ...M0QjAA`: "لا يستخدم أي API مدفوع أو نموذج سحابي أو Cloud Fallback" - no paid API, no cloud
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
