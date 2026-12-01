# ADR-P4-06: multi role measurement

Status: DRAFT - proposed
Phase: P4 (Agent/Brain Collaboration)
Supersedes: none

## Context
The spec asks to measure multi-role quality against a single-agent baseline. Without a harness and a held-out task set,
any such claim is an opinion.

## Decision
A benchmark harness in the repo runs the same held-out task set through (a) single agent and (b) the multi-role pipeline,
on the same local endpoint with the same budgets, and reports task success, defect escape rate, findings accepted vs
rejected, wall time and token cost. Results are published with the harness version and exact model identifiers. Without
those numbers the result is stated as "not measured".

## Decision recorded (2026-12-01)
P4 ships the stub-based harness only, and every result carries the label "harness only, quality NOT measured". Real
local-model runs belong to the final qualification on the user's device, not to P4.

## Consequences
- The harness must be testable without a model (stub brains), so it is itself covered by the normal gates.
- Held-out tasks must be kept out of prompt tuning, or the numbers mean nothing.
- Slow local runs are expected; the harness is run on demand, not in the normal test loop.

## Alternatives considered
- Anecdotal comparison on one or two tasks: rejected - not measurable.
- Cloud benchmarking: rejected - strict local-only.

## Refinement: the honesty label and what the stub harness can actually show
The stub harness proves the harness, not the product: it runs the same task set through the single-agent path and the
multi-role path against deterministic stub brains and checks that the pipeline produces the expected envelopes, that
budgets and scopes are respected, that a reviewer's rejection is recorded, and that the report contains the fields below.
Every result it prints carries the label "harness only, quality NOT measured" in the header and in each row group. It
cannot show that multi-role output is better; only the final qualification on the user's device with his local model can
attempt that, and that run reports the same fields plus the model identifiers.

Report fields (both modes): task id, mode, outcome (pass/fail/blocked), defect escapes, findings raised, findings
accepted, findings rejected, wall time, prompt+completion tokens, harness version, model ids (or "stub").
