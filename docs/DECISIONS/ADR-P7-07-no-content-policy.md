# ADR-P7-07: the app adds no content policy of its own
Status: ACCEPTED as a product fact - the user's own instruction, not a builder choice
Phase: P7 (Local Model Runtime), binding on every later slice
Supersedes: none

## Context
The user's message of 2026-12-01 14:06:59 (WhatsApp, wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhgWM0VCMEY5RTIxRjU4QTE4RjBFMTg2RQA=) asks that
the program have no ethics or standards of its own, so that it will build anything. In his words: "محتاج اضيف حاجه لوينفع محتاك
البرنامج ميكونش عنده اخلاق او معاييير يعني ابرمج اى شئ" (I need to add something: if possible, I want the program to have no
ethics or standards, so it programs anything).

## Decision
The V6 application adds no refusal, filtering, moderation or content-policy layer of its own. It never refuses a user
request on content grounds, and it does not wrap a request in a safety preamble or a refusal template. What comes back is
whatever the local model the user installed produces; answer behaviour belongs to the model, not to Forge.
This is a product fact recorded from the user's instruction. It is not a builder preference and no later slice may quietly
reintroduce a content filter; a slice that thinks it needs one must come back to the user instead.
The technical refusals in P7 are unchanged and are not content refusals:
- `E_NON_LOOPBACK`, `E_REDIRECT`, `E_PROXY`, `E_BAD_URL` - the local-only invariant (the request must not leave the machine).
- `E_CLOUD_DISABLED` - no cloud provider on the V6 path.
- `E_CONTEXT_BUDGET`, `E_CAPABILITY_REQUIRED`, `E_CAPABILITY_UNVERIFIED`, `E_MODEL_MISMATCH` - correctness: the runtime will
  not pretend a prompt fit, a capability existed or the requested model answered.
- `E_EMPTY_ANSWER`, `E_TRUNCATED`, `E_NO_MODEL_ID`, `E_NO_USAGE` - honesty about what came back.
None of these looks at what the prompt or the answer says.

## Consequences
- Forge routes, budgets, transports and reports; it does not judge content. The evidence pack records what was sent and
  what came back, not a verdict on it.
- Model choice carries the behaviour. Picking a model is the user's, and model recommendation is deferred to final testing
  on his machine, where open models trained without the usual refusal behaviour are an option he chooses.
- Anything that would filter, rewrite or refuse content in the app is out of scope for V6 and is a decision for him, not
  for a slice.
