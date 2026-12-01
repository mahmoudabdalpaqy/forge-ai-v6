# V6 API Contracts (P1)

The contract surface between V6 packages and the preserved V5 application. This
file is checked by `tests/contracts/api-contracts-doc.test.js`: every error code,
event name, facade method, DTO field and owned state key must appear here, so a
contract change that skips the doc fails the suite instead of drifting.

Authority: spec P1 ("define packages/contracts: DTOs, error codes, events, tool
schemas" + "compatibility facade for the current Forge.* interfaces"). Code:
`packages/contracts/`, `packages/core/`.

## 1. Error codes (`packages/contracts/errors.js`)

One shape for every failure a V6 layer returns or a facade call rethrows:

```
ForgeError { code, message, correlationId?, details?, cause? }
```

| Code | Meaning | Typical source |
|---|---|---|
| `E_CONTRACT_INVALID` | A payload, token or injected dependency does not satisfy its declared shape | contract validation, registry registration, facade install |
| `E_POLICY_DENIED` | An action is outside what the caller is allowed to do | state ownership, policy broker (P5) |
| `E_APPROVAL_REQUIRED` | The action needs a human approval before it may run | helper approvals (P5) |
| `E_MODEL_UNAVAILABLE` | No local model endpoint is reachable | model gateway (P7) |
| `E_MODEL_FAILED` | A local model call ran and failed | `ai.*`, `models.*` through the facade |
| `E_TOOL_FAILED` | A tool or helper call ran and failed | `tools.*`, `helper.*`, `preview.*` |
| `E_STORAGE_FAILED` | A read/write to storage failed | `storage.*`, `state.*` |
| `E_CANCELLED` | The caller's cancellation scope was aborted before the call | facade boundary check |
| `E_TIMEOUT` | A bounded operation exceeded its deadline | run scheduler (P3) |
| `E_NOT_FOUND` | A named service, contract path or record does not exist | registry, `facade.call` |
| `E_CONFLICT` | The operation would redefine, duplicate or cycle something | registry, facade install, redefinition guard |
| `E_INTERNAL` | Unexpected internal failure with no more specific code | fallback |

`toForgeError()` normalizes anything thrown without throwing itself. The facade
adds a realm-safe path: a V5 script may throw an `Error` created in another
realm, where `instanceof Error` is false, so the facade duck-types
(`packages/core/facade.js`).

## 2. Events (`packages/contracts/events.js`)

| Event | Payload (required fields) |
|---|---|
| `project.created` | none declared (payload free) |
| `spec.approved` | none declared (payload free) |
| `plan.ready` | none declared (payload free) |
| `task.state.changed` | `taskId`, `from`, `to` (optional `correlationId`) |
| `run.started` | none declared (payload free) |
| `run.finished` | none declared (payload free) |
| `tool.invoked` | none declared (payload free) |
| `policy.denied` | `toolId`, `reason` (optional `correlationId`) |
| `model.unavailable` | `endpoint` (optional `correlationId`) |

"None declared" means the event name is frozen but its payload is not yet
validated - not that any payload is correct forever. Adding a validator is a
contract change.

## 3. DTOs (`packages/contracts/dto.js`)

The field lists below are compared against the factories by the doc test
(`Object.keys(makeProject(...))` etc.), so they cannot drift.

- `Project { id, name, kind, rootPath }` - `validateProject`
- `Spec { id, projectId, title, acceptance }` - `validateSpec`
- `Plan { id, specId, tasks }` - `validatePlan`; each task is
  `{ id, title, dependsOn }`, and a plan whose dependencies form a cycle is
  rejected (`findPlanCycles`)
- `Task { id, planId, title, state }` - `validateTask`, with `TASK_STATES` =
  `pending|running|blocked|done|failed|cancelled`

`id` fields follow `validateId`: non-empty, `[A-Za-z0-9._:-]` only. That is
enforced for `project.id`, `spec.id`, `spec.projectId`, `plan.id`, `plan.specId`,
`plan.tasks[].id`, `task.id` and `task.planId`.

## 4. Tool schemas (`packages/contracts/tool-schemas.js`)

- `validateToolSchema(schema)` rejects a tool declaration that is not
  dispatchable (`id`, `description`, `riskClass` in `read|write|exec|network`,
  `args` map with supported types).
- `validateToolArgs(schema, args)` validates call arguments against
  `schema.args`.
- `dispatchBlockers(schema, env)` takes `env` = `{ isolationBackend, approved }`
  and returns the reasons a dispatch must be blocked (empty = dispatchable). It
  gates by risk class only and **does not look at call arguments**: a caller must
  run `validateToolArgs(schema, args)` first and refuse the call when it fails.
  Calling `dispatchBlockers` alone is fail-open with respect to argument shape.

## 5. Service registry / DI (`packages/core/service-registry.js`)

- Tokens: non-empty, `[A-Za-z0-9._:-]`. Two registries share nothing.
- `register(token, factory, { deps, singleton })`, `registerValue(token, value)`.
- Resolution is lazy: the factory runs on first `resolve`, and its declared
  `deps` are resolved first. Singletons are cached until `reset()`.
- Failures: unknown token -> `E_NOT_FOUND`; duplicate registration ->
  `E_CONFLICT`; `override: true` on a missing token -> `E_NOT_FOUND`; dependency
  cycle -> `E_CONFLICT` with the cycle path; bad token or non-function factory ->
  `E_CONTRACT_INVALID`.
- `seal()` freezes the set of services: any later `register` throws
  `E_CONFLICT`. Services may still be resolved after sealing.
- `describe()` returns a frozen snapshot (name, sealed, count, resolved, per
  service token/deps/state/resolutions).

The facade pre-populates a registry named `forge-v6` with: `forge`, `facade`,
one entry per contract namespace (`errors`, `events`, `modules`, `security`,
`storage`, `state`, `ai`, `tools`, `agent`, `roles`, `models`, `helper`,
`workflow`, `preview`), `ownership`, `stateKeys`, `logger`, `cancellation`
(non-singleton factory) and `ownedState` when an owner was supplied.

## 6. Compatibility facade (`packages/core/facade.js`)

`installCompatibilityFacade(forge, options)` attaches `forge.v6`: non-writable
and **non-configurable**, so the boundary can be neither replaced nor deleted.
Installing twice throws `E_CONFLICT`.

Contract table (checked against the live runtime at install; a missing method
fails install with `E_CONTRACT_INVALID` and lists the missing paths):

| Namespace | Methods |
|---|---|
| `errors` | `normalizeError`, `record`, `safeTry`, `getLog` |
| `events` | `on`, `once`, `off`, `emit`, `listenerCount` |
| `modules` | `register`, `get`, `list` |
| `security` | `escapeHtml`, `isSafeHttpUrl`, `redactSecrets` |
| `storage` | `readJson`, `writeJson`, `readText`, `writeText` |
| `state` | `getSummary`, `getFiles` (READ-ONLY - see section 7) |
| `ai` | `ask`, `stream`, `listModels`, `pick`, `chainList` |
| `tools` | `list`, `run`, `describe`, `health`, `get`, `count` |
| `agent` | `parseCalls`, `runCalls`, `instructions`, `allowed` |
| `roles` | `list`, `plan`, `run`, `enabled` |
| `models` | `listAdapters`, `getAdapter`, `invoke`, `checkHealth` |
| `helper` | `call`, `connected`, `ping`, `configure`, `approve`, `kill` |
| `workflow` | `gateCheck`, `qadd`, `qgo`, `specStage`, `parseTasks` |
| `preview` | `assemble`, `runJs`, `checkWeb`, `clickTest` |

Guarantees: each method calls the vetted V5 function with its own namespace
object as `this`, the same arguments and the same return value; sync stays sync
and a promise stays a promise.

Documented differences from calling V5 directly (facade callers only - V5's own
call sites are untouched):

1. Errors are rethrown as `ForgeError`. The original message is preserved, the
   original error is kept as `cause`, and the fallback code is namespace-based
   (`ai`/`models` -> `E_MODEL_FAILED`, `tools`/`helper`/`preview` ->
   `E_TOOL_FAILED`, `storage`/`state` -> `E_STORAGE_FAILED`, otherwise
   `E_INTERNAL`). A thrown object whose own `code` is a V6 code keeps that code.
2. Every call is recorded in a bounded in-memory log (last 200) with service,
   method, outcome, duration and correlation id; an injected `logger` also
   receives the record.
3. `audit()` reports every contract function whose reference changed after
   install, and `assertIntact()` throws `E_CONFLICT` listing them. Calls keep
   using the vetted original captured at install.
4. `call("namespace.method", args)` dispatches by string for contract paths only;
   anything outside the table throws `E_NOT_FOUND`.

### Scopes, correlation and cancellation

A scope is a **view**, not ambient state:

```js
const facade = Forge.v6;                       // root view, no signal
facade.withCorrelation('run-42', (view) => {   // view bound to run-42
  view.tools.run('x');                         // logged with run-42
});
facade.withSignal(scope.signal, (view) => {    // view bound to the signal
  view.ai.ask('...');                          // E_CANCELLED once aborted
});
```

- A call is attributed to the scope of the view that made it. There is no
  mutable ambient stack, so two overlapping async runs cannot see each other's
  correlation id.
- A child view inherits the parent's correlation id when it does not set one,
  and **never inherits the parent's signal**: cancellation must be passed
  explicitly, so a cancelled branch cannot block a sibling.
- Cancellation is cooperative and boundary-only: an aborted scope refuses the
  next call with `E_CANCELLED`; it does not interrupt a V5 call already in
  flight (V5 has no cancellation plumbing).

## 7. Typed state ownership (`packages/core/state-ownership.js`)

The V5 store (`core/forge-state.js`, plus `state.ide` from
`editor/editor-state.js`) has twelve data keys: `cfg`, `files`, `hist`, `snaps`,
`mem`, `run`, `queue`, `checkpoints`, `modelStats`, `heldPatch`, `ui`, `ide`.
`STATE_KEYS` lists exactly these, and a test asserts the list equals the live
runtime's keys.

Ownership is an **owner per key plus a writers allowlist**: one primary owner per
key, and optionally extra modules explicitly allowed to write that key.

- `createOwnershipRegistry({ owners, writers })`
  - `owners`: owner -> keys it owns (one owner per key; two owners for one key
    throws `E_CONFLICT` at construction).
  - `writers`: key -> extra modules allowed to write it, for keys several V5
    modules legitimately write. The primary owner is always allowed. A
    `writers` entry for an undeclared key throws `E_CONTRACT_INVALID`.
- `assertWrite(owner, key)` allows the primary owner and declared writers, and
  throws `E_POLICY_DENIED` for anyone else, with `details.actualOwner` and
  `details.writers`. An unowned key is denied too, never silently accepted.
- `createOwnedState({ state, ownership, owner })` is the only write path the
  facade exposes. Extra arguments (V5's `reason`) are forwarded unchanged.
- `facade.ownerFor(name)` returns the handle for one module owner and caches it.
  An undeclared name throws `E_NOT_FOUND`; the install-time `owner` must be a
  declared owner or the install fails.
- The gated key for `setBusy` is `ui`, because that is where V5 stores busy
  (`state.ui.busy`), not a separate `busy` key.

Option shapes differ on purpose: `stateOwners` is owner -> keys,
`stateWriters` is key -> extra writers. Both are passed to
`installCompatibilityFacade`.

### Adoption in the shipped app

Every setter-mediated state write goes through `Forge.v6write(owner, method,
value, reason)` (`core/forge-v6-loader.js`), which uses the module's owned handle
when the facade is installed and the plain V5 setter when it is not:

| Call site | Write | Owner |
|---|---|---|
| `editor/editor-state.js` `commitFilesMap` (save, save-all, create, rename, folder rename, delete, replace, replace-all) | files | editor |
| `app2.js` (send start/finally), `app3.js` (check flow) | busy | runtime |
| `app4.js` (memory textarea, project import), `app6.js` (IndexedDB restore) | mem | memory |
| `app9.js` (checkpoint revert, held patch apply) | files | patches |
| `brain/brains-ui.js`, `brain/brain-manager.js` (brain write/delete/seed) | files | brain |

`tests/architecture/state-write-path.test.js` (with `scripts/state-write-scan.mjs`)
fails the build if a new direct state write appears: setter calls outside the
`app.js` definition and the documented `editor-state` fallback, property writes
not in `tests/architecture/state-write-path.baseline.txt`, or whole-namespace
aliasing (`const S = Forge.state`). It is a convention check, not a proof: it
cannot see a dynamic access built from strings at runtime.

Not covered yet, stated so it is not mistaken for done: 14 direct property
assignments to state fields remain ungated (`Forge.state.cfg = ...`,
`Forge.state.run = ...`, `Forge.state.modelStats = ...`, `Forge.state.heldPatch =
...`, `state.ui.activeFile` and similar, two of them inside documented
fallbacks). Gating those needs accessors on the store, which is P1
follow-through.

## 8. Changing this contract

Adding an error code, event, facade method, DTO field or state key is a contract
change: update this file in the same commit. The doc test enforces the four
sections above; it does not judge whether the prose is accurate - that is what
independent review is for.
