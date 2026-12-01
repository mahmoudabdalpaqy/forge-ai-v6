# ADR-P5-04: isolation capability is probed; autonomous execution fails closed to read/plan-only

Status: DRAFT - proposed (builder's call, not the user's own words).

## Context
The spec orders autonomous execution to be disabled when no sandbox is available, leaving reading and planning. In a
browser page there is no process or filesystem isolation to claim, so honesty requires a probe that says what actually
exists rather than a setting that pretends.

## Decision
A capability probe reports what the runtime can isolate (in-browser: advisory path confinement at the app layer; the
paired helper as the only real boundary; nothing else). The broker checks that report for `risk: 'run'` and destructive
writes: when the required isolation is absent, those executions are refused while read and plan paths stay open. The
report is live state, re-checked, not a cached claim.

## Consequences
- "No unsafe autonomous execution" becomes a gate with a test, not a sentence in a doc.
- The app degrades to read/plan-only instead of executing on hope when the helper is absent or unpaired.
