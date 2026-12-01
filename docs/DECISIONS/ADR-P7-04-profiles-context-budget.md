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

## Slice 4, review round 1
- F1: a usage count is accepted only as a real number (`typeof === 'number'`, finite, `>= 0`). Coercion read `null`, `''`, `false` and `[]` as "processed 0 tokens" and reported a 100% shortfall, telling the user their prompt was cut when the daemon had said nothing; `E_NO_USAGE` exists for that case and is now reached. A reported `0` is still a real count and still means everything was cut.
- F2: `checkTruncation` takes an optional `contextWindow`. When the daemon reports a prompt-token count at or above the window, a cut cannot be excluded, so the result is `E_TRUNCATED` (`unverified`) and never `checked: true`, whatever the estimate-based shortfall says. This is the case an under-counted estimate creates: 5000 emoji estimate to 2280 tokens (the astral band under-counts them), the plan admits it under a 3072 budget, and the daemon cuts at its own 4096 window. The same arithmetic holds for base64 and minified code. Slice 5 passes `profile.contextWindow.value`. The over-count-is-never-truncation rule is unchanged: it applies only when no window was supplied or the reported count is below it.
- F3: `planChatRequest` requires a positive numeric `.value` on both `contextWindow` and `maxOutput` and uses those values in the body and the budget. A hand-built profile of plain numbers passed the old truthiness check and emitted `max_tokens: undefined` with no `options.num_ctx`, so the daemon chose its own context - the silent choice this slice exists to prevent.
- N1: recorded for slice 5 - consider clamping a DECLARED output cap to a quarter of the context, so a daemon cannot shrink the prompt budget to nothing (a declared 4000 against a 4096 context leaves a budget of 96; a declared 5000 is refused at construction). The ADR's quarter rule is about the DEFAULT cap, and that wording is unchanged.
- N2: `checkModelIdentity` returns `unverified` `E_NO_MODEL_ID` for a missing or blank served id instead of throwing, so the closed table's `E_NO_MODEL_ID` finally has its producer and slice 5 reports an honest "cannot tell which model answered". A missing requested id is still a caller error and still throws.
- N3: `estimateTokens` stringifies message content for counting only; `planChatRequest` rejects non-string content first, so nothing counted from an object is ever sent. Recorded in the code.
- N4: pins added for the 2.2 band as an exact number, Hangul inside the CJK band, "a flag is declared only for a declared boolean" (a declared `'yes'` is not a declaration), and "a reported 0 is a real count". The ruling's emoji caveat is recorded in the band comment: astral symbols fall in the other band and are denser than 2.2 characters per token, which is one route into F2's window check.
