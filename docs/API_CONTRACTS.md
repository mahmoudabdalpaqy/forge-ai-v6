# V6 API Contracts (P1)

The contract surface between V6 packages and the preserved V5 application. This
file is checked by `tests/contracts/api-contracts-doc.test.js`: every error code,
event name, facade method and owned state key must appear here, so a contract
change that skips the doc fails the suite instead of drifting.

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

`toForgeError()` normalizes anything thrown without throwing itself; it is
realm-aware in the facade (a V5 script may throw an `Error` from another realm,
where `instanceof Error` is false - see `packages/core/facade.js`).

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

- `Project { id, name, createdAt }` - `validateProject`
- `Spec { id, projectId, title, status }` - `validateSpec`
- `Plan { id, projectId, tasks[] }` - `validatePlan`; a plan whose task
  dependencies form a cycle is rejected (`findPlanCycles`)
- `Task { id, planId, title, state }` with `TASK_STATES` - `validateTask`

Ids follow `validateId`: non-empty, `[A-Za-z0-9._:-]` only.

## 4. Tool schemas (`packages/contracts/tool-schemas.js`)

`validateToolSchema(schema)` rejects a tool declaration that is not dispatchable;
`validateToolArgs(schema, args)` rejects arguments that do not match;
`dispatchBlockers(schema, args)` returns the reasons a dispatch must not happen
(empty array = dispatch allowed). The V6 rule is fail-closed: an unknown or
unvalidated tool is not dispatched.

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
`workflow`, `preview`), `ownership`, `logger`, `cancellation` (non-singleton
factory) and `ownedState` when an owner was supplied.

## 6. Compatibility facade (`packages/core/facade.js`)

`installCompatibilityFacade(forge, options)` attaches a frozen, non-writable
`forge.v6`. Installing twice throws `E_CONFLICT`: the boundary cannot be
redefined silently.

Contract table (checked against the live runtime at install; a missing method
fails install with `E_CONTRACT_INVALID` and lists the missing paths):

| Namespace | Methods |
|---|---|
| `errors` | `normalizeError`, `record`, `safeTry`, `getLog` |
| `events` | `on`, `once`, `off`, `emit`, `listenerCount` |
| `modules` | `register`, `get`, `list` |
| `security` | `escapeHtml`, `isSafeHttpUrl`, `redactSecrets` |
| `storage` | `readJson`, `writeJson`, `readText`, `writeText` |
| `state` | `getSummary`, `getFiles`, `replaceFiles`, `setFiles`, `setHist`, `setMem`, `setBusy` |
| `ai` | `ask`, `stream`, `listModels`, `pick`, `chainList` |
| `tools` | `list`, `run`, `describe`, `health`, `get`, `count` |
| `agent` | `parseCalls`, `runCalls`, `instructions`, `allowed` |
| `roles` | `list`, `plan`, `run`, `enabled` |
| `models` | `listAdapters`, `getAdapter`, `invoke`, `checkHealth` |
| `helper` | `call`, `connected`, `ping`, `configure`, `approve`, `kill` |
| `workflow` | `gateCheck`, `qadd`, `qgo`, `specStage`, `parseTasks` |
| `preview` | `assemble`, `runJs`, `checkWeb`, `clickTest` |

Guarantees: each method calls the live V5 function with its own namespace object
as `this`, the same arguments and the same return value; sync stays sync and a
promise stays a promise.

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
3. `withCorrelation(id, fn)` / `withSignal(signal, fn)` / `withScope({...}, fn)`
   set the ambient scope; the scope is popped when a returned promise settles.
4. Cancellation is cooperative and boundary-only: an aborted scope stops the
   next facade call with `E_CANCELLED`, and does **not** interrupt a V5 call
   already in flight (V5 has no cancellation plumbing).
5. `audit()` reports every contract function whose reference changed after
   install, and `assertIntact()` throws `E_CONFLICT` listing them. Wrappers keep
   calling the vetted original captured at install.
6. `call("namespace.method", args)` dispatches by string for contract paths only;
   anything outside the table throws `E_NOT_FOUND`.

## 7. Typed state ownership (`packages/core/state-ownership.js`)

State keys: `files`, `hist`, `mem`, `busy`.

`createOwnershipRegistry({ owners })` declares exactly one owner per key (two
owners for one key throws `E_CONFLICT` at construction). A write by a
non-owner throws `E_POLICY_DENIED` with `details.actualOwner`; an unowned key is
denied too rather than silently accepted. `createOwnedState({ state, ownership,
owner })` exposes a scoped writer over the injected V5 `Forge.state`; reads pass
through, writes are gated.

Status: the mechanism is implemented and tested. App-wide adoption (every V5
module declaring its keys) is P1 follow-through, not claimed here.

## 8. Changing this contract

Adding an error code, event, facade method or state key is a contract change:
update this file in the same commit. The doc-coverage test enforces the four
sections above; it does not judge whether the prose is accurate - that is what
independent review is for.
