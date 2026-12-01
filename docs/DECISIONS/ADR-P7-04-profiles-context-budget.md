# ADR-P7-04: model profiles, context budget, an estimate and truncation detection
Status: DRAFT r2 - proposed (revised after design review 1, R3)
Phase: P7 (Local Model Runtime)
Supersedes: none

## Context
Nothing in V5 bounds a prompt, and a model with a 4k context receiving a 30k-token prompt either errors or silently
drops part of it - Ollama truncates quietly. The first draft's budget formula used a `measured` term that nothing
defined, and there is no tokenizer in this build, so there is no exact prompt-token count before sending.

## Decision
Every model the runtime will call has a profile: context window, max output, tools, streaming, and the provenance of each
number (`declared` by the daemon, `measured` by the runtime, or `default` from a named table).
- Prompt size is an ESTIMATE from `estimateTokens()`, a documented heuristic (Latin ~3.6 characters per token, CJK ~1.8,
  plus a fixed per-message overhead). It is labelled an estimate everywhere and is never described as a tokenizer.
- The budget is the profile's context minus its max output, and the request sends the profile's context size explicitly
  (Ollama `options.num_ctx`; output cap via `max_tokens`), so the daemon is told what it may use instead of choosing.
- Over budget is `E_CONTEXT_BUDGET`, refused before the request is sent. There is no truncation path in the runtime.
- Truncation is detected after the fact: the daemon's reported prompt-token count is compared with the estimate, and a
  shortfall beyond a stated 25% tolerance is `E_TRUNCATED` (`unverified`), never `served`. A daemon that reports no
  prompt-token count cannot be checked this way and yields `E_NO_USAGE` (`unverified`) when the caller required the check.
- A served model id that does not match the requested one is `E_MODEL_MISMATCH` unless the profile declares an explicit
  alias.

## Consequences
- A long prompt is refused or reported as unverified, never quietly cut and presented as complete.
- The estimate can be wrong; that is why it is labelled one, and why truncation is detected from the daemon's own count
  rather than from the estimate alone.
- A profile is data, so a wrong profile is a fixable record, not a code change; the table ships small and grows only with
  evidence.
- Token accounting is only as good as the daemon's report, and the result says which case it was.

## Implemented in slice 4
- `packages/model/profiles.js`. `estimateTokens()` is a labelled ESTIMATE: Latin 3.6 characters per token and CJK 1.8, as the design states, plus a third band the design did not name - every other non-ASCII script, Arabic included, at 2.2. The reason is the user's own prompts: counting Arabic as Latin under-counts a prompt by roughly 40%, and an under-count is the silent cut this slice exists to prevent, while an over-count refuses a prompt that would have fitted and is visible. Per-message overhead 4 tokens, request framing 3, every part rounded up.
- `resolveProfile()` gives every field a provenance: `measured` (the runtime measured it) beats `declared` (the daemon said so) beats `default` from the named `PROFILE_TABLE` entry. `conservative-4k` is the only shipped entry (4096 context, 1024 output), and the default output cap never exceeds a quarter of the context. `tools` and `streaming` are `declared` only for a declared boolean, otherwise the table's `false`: an undeclared capability is never upgraded here. A profile whose output cap leaves no prompt room is refused at construction.
- `planChatRequest()` sends the profile's context explicitly - Ollama `options.num_ctx`, output cap as `max_tokens` in both adapters - and returns `E_CONTEXT_BUDGET` before any body exists when the estimate exceeds the budget. There is no truncation path: messages are copied, never cut, and the refusal carries no body.
- `checkTruncation()` compares the daemon's reported prompt-token count (`prompt_tokens` or Ollama's `prompt_eval_count`) with the estimate. The shortfall is measured against the ESTIMATE, and the tolerance is exclusive: exactly 25% is inside it, above it is `E_TRUNCATED` (`unverified`). No reported count is `E_NO_USAGE` (`unverified`) when the caller required the check, and an explicit `checked: false` when it did not. An over-count is never truncation.
- `checkModelIdentity()` refuses a served id that is neither the requested one nor a profile alias, as `E_MODEL_MISMATCH`. The gateway that calls it is slice 5.
- Not claimed: the estimate is not a token count, a daemon that ignores `num_ctx` is M7's problem, and a truncation smaller than the tolerance is not detected - the close wording says so.
