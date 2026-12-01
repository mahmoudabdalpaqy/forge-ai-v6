# ADR-P5-04: isolation capability is probed; autonomous execution fails closed to read/plan-only

Status: IMPLEMENTED app-side in P5 slice 4 (core/forge-policy.js, flag forge.policy.enforce off by default;
docs/POLICY.md; tests/architecture/policy.test.js). Placement deviation, recorded: the ADR text says "the broker
checks that report"; the live check landed in the policy layer's ASYNC wrapper instead, because the broker's decide
path is synchronous and a live pairing check is not. The fail-closed semantics are the ADR's. (Design text below as
accepted.)

## Context
The spec orders autonomous execution to be disabled when no sandbox is available, leaving reading and planning. In a
browser page there is no process or filesystem isolation to claim, so honesty requires a probe that says what actually
exists rather than a setting that pretends.

## Decision
A capability probe reports what the runtime can isolate, through the sandbox adapter interface (ADR-P5-06) whose stub
honestly reports "no OS sandbox". In-browser: advisory path confinement at the app layer; the paired helper as the only
real boundary - ASSUMED here, verified on the user's device; "paired" means a live health/info answer, not a stored
token. The broker checks that report for `risk: 'run'` and destructive writes (defined in docs/P5_DESIGN.md): when the
required boundary is absent, those executions are refused while read and plan paths stay open. The report is live
state, re-checked, not a cached claim. The word "isolation" is not claimed for this phase.

## Consequences
- "No unsafe autonomous execution" becomes a gate with a test, not a sentence in a doc.
- The app degrades to read/plan-only instead of executing on hope when the helper is absent or unpaired.
