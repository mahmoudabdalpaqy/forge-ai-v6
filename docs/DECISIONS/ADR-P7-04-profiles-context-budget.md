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
