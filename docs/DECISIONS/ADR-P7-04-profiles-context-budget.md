# ADR-P7-04: model profiles, context budget, refusal over silent truncation
Status: DRAFT r1 - proposed
Phase: P7 (Local Model Runtime)
Supersedes: none

## Context
Nothing in V5 bounds a prompt. A model with a 4k context receiving a 30k-token prompt either errors or silently drops
part of it, and the answer is presented as complete either way. app10.js has a repo-map budget for its own prompt, which
is a different thing: it bounds what Forge sends for a specific feature, not what the model can hold.

## Decision
Every model the runtime will call has a profile: context window, max output, tools, streaming, and where each number came
from (`declared` by the daemon, `measured` by the runtime, or `default` from a named table). The budget for a call is
`min(profile.context - profile.maxOutput, measured)`. Over budget is `E_CONTEXT_BUDGET`, refused before the request is
sent. There is no truncation path in the runtime: a caller that wants to fit a prompt must shrink it itself, and the
shrink is visible to the caller.
The response's token counts are recorded when the daemon reports them; when it does not, the result is `unverified` and
the profile's numbers are not silently substituted. A model id that does not match the requested id is `E_MODEL_MISMATCH`
unless the profile declares an alias, and an alias must be explicit in the profile.

## Consequences
- A long prompt is refused, not quietly cut; the caller sees the budget and the reason.
- A profile is data, so a wrong profile is a fixable record, not a code change; the table ships small and grows only with
  evidence.
- A daemon that reports no context size cannot serve a call that requires one; that is `unverified`, stated.
- Token accounting is only as good as the daemon's report, and the result says which case it was.
