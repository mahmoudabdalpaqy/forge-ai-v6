# Planning engine (V6 P3) - slices 1-4 (pure core)

`packages/planning/` - pure modules (no Node, no DOM, no clock, no randomness; enforced by tests/architecture/planning-boundaries.test.js). Storage and hash are injected. Does not depend on packages/project-intelligence (P2 is closed with narrowed wording, but P3 does not import it).

| Module | What it does |
|---|---|
| dag.js | Task DAG validation: duplicate ids, unknown deps, self-dependency, cycles (the cycle path is named), bad retry limits, absolute/escaping file scopes; reports ALL problems at once. Topological order and WBS levels (deterministic). File scopes (path, dir/, dir/**) with overlap and read/write conflict rules. |
| scheduler.js | Event-sourced scheduler (pure reducer). Dependency gating, write/write and write/read locks, maxParallel, retry limit (1 + retryLimit attempts, then failed and all dependants blocked), cooperative cancel, conflict pause, stale re-queue. |
| journal.js | Append-only hash-chained run journal over injected storage. Detects an altered byte, removed or reordered line, sequence gap; tolerates a torn last line. |
| run.js | scheduler + journal: state is rebuilt only by replaying the journal. Resume: verify chain, replay, interrupted tasks count as failed attempts, done tasks whose recorded output hash changed or vanished go stale with their dependants. Read inputs are hashed at first start; a later change pauses the task as a conflict (retry budget not spent). A journal from a different plan is refused. |
| spec.js | Specification model: requirements, assumptions register (open/confirmed/rejected with who), clarification workflow, ADR records with supersede, readiness blockers, immutable spec versions and plan versions with diff. |

## Tested (tests/planning, 33 tests)
Cycles (self, 2, long), all validation errors; gating; lock/parallel/read-share; retry boundary; cancel; conflict; stale; reducer rejects impossible transitions; event replay equals live state; 50 randomized runs with failures keep every invariant; journal tamper cases; crash/resume at EVERY journal prefix (state consistent, finished work not re-run, run completes, journal still verifies); changed output hash on resume; input change between attempts; cancel survives restart; spec/assumption/clarification/ADR/version rules. Gate probes: injecting `Date.now()` fails the architecture test; disabling the lock check fails 3 scheduler tests.

## NOT done / limits (P3 is NOT complete or accepted)
- UI for Projects/Specs/Plans/Tasks/Run timeline (V6 P3 item 7): not started. V5 UI untouched.
- ProjectService/RequirementService wiring into the app and persistence: storage is an injected interface only (real persistence is P8); no app code uses this package yet.
- Cancel is cooperative: a running task is not interrupted by the scheduler; the executor must observe it (same boundary as P1-D).
- Only file scopes are hashed for inputs; directory scopes are locked but not hashed. hashOf is injected and untested against a real disk in this slice.
- Crash/resume was tested by truncating an in-memory journal at every prefix, not by killing a real process. The prevHash check is redundant defence behind seq/hash checks (disabling it alone fails no test).
- WBS is level layering of the DAG, no estimation/durations.
- Windows: DEFERRED BY USER (EXCEPTION-001), not tested.
