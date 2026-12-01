# ADR (DRAFT, P3 prep): Task DAG, scheduler, run journal

Status: DRAFT. Not accepted. Depends on nothing in P2 (no import of packages/project-intelligence); file-hash checks take an injected `hashOf(path)`.

Review round 1 (of d995eb6) changed three proposed decisions: **scopes are literal paths and `dir/**` only** (globs are refused, comparison is case-folded and NFC-normalized); **the journal repairs a torn tail on open** and states what it does not detect (rollback, replay, forged chains, extra fields); **cancel has a terminal `cancelled` status** for work that never started while a running task still reports.

## Decisions proposed
1. **Task DAG** (`packages/planning`): tasks `{id, deps[], fileScope{reads[],writes[]}, retryLimit, status}`. Validation: unknown deps, duplicate ids, cycle detection (Kahn; the error names the cycle path). Pure, deterministic order (ties by id).
2. **Scheduler**: a task is ready only when all deps are `done`. Write-scope locks: two ready tasks whose `writes` overlap (path or directory prefix) never run together; reads may share. Retry: failure increments attempts; at `retryLimit` the task is `failed` and dependants are `blocked`, never run.
3. **Run journal**: append-only JSONL events `{seq, ts, type, taskId, data, prevHash, hash}`; a hash chain makes truncation/tampering detectable. Injected storage adapter (no disk in the pure module; persistence in P8).
4. **Checkpoint/resume/cancel**: state is rebuilt by replaying the journal (no separate mutable state file). Resume re-verifies the recorded hash of every file a `done` task wrote; a changed hash marks the task `stale` and re-queues it plus dependants. Cancel is cooperative: the scheduler stops issuing tasks; in-flight V5 calls are not interrupted (same disclosed limit as P1-D).
5. **Conflicts**: before a task starts, its `reads` hashes are compared to those recorded at plan time; mismatch -> `conflict` event, task paused for a decision (no silent overwrite).
6. **Spec model**: Requirement, Assumption (register with status open/confirmed/rejected), Clarification (question, answer, blocks[]), ADR record, versioned Spec/Plan (immutable versions, `supersedes`).

## Tests planned (written before implementation, run only when P3 starts)
- cycle detection (self, 2-cycle, long cycle), unknown dep, duplicate id
- gating: no task starts before deps done; blocked propagation on failure
- locks: overlapping writes serialized, disjoint writes parallel
- retry limit exact boundary
- journal: hash chain verifies; one flipped byte or removed line is detected
- crash/resume: kill after N events (simulated by truncating storage at every prefix), replay yields a consistent state; done tasks not re-run
- changed hash on resume -> stale + dependants re-queued
- file conflict -> conflict event, no write
- architecture: package imports only contracts + injected adapters

## Not claimed
No code exists; no P3 progress is claimed. UI (Projects/Specs/Plans/Tasks/Run timeline) is a later slice and must preserve V5 UI.
