# ADR-P6-06: the evidence pack and the quality gate

Status: DRAFT - proposed
Phase: P6 (Quality Engine)
Supersedes: none

## Context
A run needs a result built on actual, repeatable evidence; today a done report carries none.

## Decision
The Evidence Pack is a content-addressed manifest: tree hash, planned CheckSpecs, CheckResults (exit code, counts, status, duration, output sha256, truncated flag), artifact refs with sha256, the environment from /toolchains, and the Test Plan gap list; time is injected. qualityGate(plan, pack, tree) returns pass only when every required kind has a pass, the pack tree hash equals the current tree hash, no required result is inconclusive, not-run or truncated, no required kind rests on convention-sourced evidence alone, and every waiver has a reason and actor. Otherwise fail or incomplete with reasons. A P3 task or run can be labelled verified only when the gate passed.

## Consequences
- Stale, truncated, zero-evidence and unwaived results cannot read as success.
- The pack is tamper-evident for accidents only; in-page forgery is Q9, a stated boundary.
