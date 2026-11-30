# Brain Lifecycle & State Machine — Forge AI (Phase 3)

Modules: `brain/brain-manager.js` (`Forge.brain.manager`, `Forge.brain.STATES`) and `brain/capability-system.js` (`Forge.brain.capabilities`).

## 1. Explicit States

- `registered` — Definition present in Registry metadata
- `validated` — Passed strict `Forge.brain.contract` verification
- `initialized` — Isolated context created; prerequisite probes evaluated
- `ready` — Contract valid AND required runtime, tools, and model prerequisites confirmed available
- `busy` — Actively executing bounded task(s) within `maxConcurrentTasks`
- `paused` — Temporarily suspended without disposing state
- `degraded` — Initialized/running with optional/partial dependency degradation
- `failed` — Initialization or execution failure recorded in `lastError` & `Forge.errors`
- `disabled` — Soft-disabled in Registry without deleting definition
- `disposed` — Context cleared and resources released

Invalid state transitions throw `ForgeError('INVALID_LIFECYCLE_TRANSITION')` rather than mutating into corrupt states.

## 2. Operations

| Operation | Behavior |
|---|---|
| `initialize(brainId, opts)` | Verifies `validated` & not `disabled`, builds isolated context (`memory`, `project`, `model`), runs runtime/tool/model probes, emits `brain:initialized`. |
| `activate(brainId, opts)` | Auto-initializes if needed, refuses `ready` if runtime/tools/model are unavailable, emits `brain:ready` or `brain:failed`. |
| `runWithContext(brainId, taskSpec, fn)` | Enforces `ready`/`busy` state and `maxConcurrentTasks` cap, sets `busy`, catches errors to `failed`, restores `ready`. |
| `pause(brainId)` / `resume(brainId)` | Suspends and safely re-evaluates prerequisites upon resume. |
| `disable(brainId)` | Marks disabled in Registry and lifecycle without deleting metadata. |
| `reset(brainId, opts)` | Clears active state (and optional memory) and cleanly re-initializes. |
| `dispose(brainId)` | Releases context/active tasks and emits `brain:disposed`. |
| `healthCheck(brainId)` | Live check returning `healthy`, `degraded`, or `unhealthy` with missing tool/model info. |
| `recover(brainId, opts)` | Controlled recovery from `failed` or `degraded` states. |

## 3. Capability Readiness Tiers (`Forge.brain.capabilities`)

For every brain capability, Forge distinguishes three explicit states:
1. **`declared`**: Capability appears in `contract.capabilities`.
2. **`verified`**: Contract is valid, declared `toolRequirements` match capability requirements, and `permissionProfile` requests required permissions.
3. **`available`**: Capability is `verified`, brain lifecycle is `ready`/`busy`, required permissions are **granted**, and required tools, runtime, and model adapter are **live**.
