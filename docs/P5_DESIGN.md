# P5 - Secure Runtime: design (DRAFT, no code)

Status: DRAFT for review. Nothing in this document is implemented. P4 is closed (tag p4-closed); no P5 code is merged
before this design and its ADRs are accepted. The product-scope decisions below are the builder's calls under the main
agent's instruction to keep moving through the phases; they are not the user's own words.

Scope from the V6 spec (P5, "Secure Runtime"):
1. Choose and document an OS sandbox adapter after real Windows testing.
2. Apply the Permission Broker as the single source of execution decisions.
3. Apply filesystem / network / process / resource isolation.
4. Bind Desktop Helper approvals to one-time, scope-bound tokens.
5. Prevent bypass through the direct tool registry or legacy workflows.
6. Threat model plus escape, approval-race and process-cancellation tests.
7. If no sandbox is available, autonomous execution is disabled; reading and planning only.
Deliverable in the spec's words: isolation that is proven in practice; no unsafe autonomous execution.

## What already exists (P4's output and V5's pieces this builds on)
- P4's `core/forge-broker.js`: one decision point in front of the tool registry, wrapped at registration, opt-in flag,
  per-risk grants, fail-closed codes, live bypass probes. Stated limit: a tripwire, not a security boundary - page code
  can call `Forge.broker.grant/enable/disable` or set the flag itself. P5's job is not to pretend that limit away; it is
  to make every execution entry point answerable to the broker and to state what remains unenforceable inside one page.
- V5 `brain/permission-guard.js`: default-deny profiles, path confinement (`validateScopedPath`), an OS-execution gate,
  a destructive-confirmation guard, an audit log. This is the decision implementation the broker already calls.
- V5 Desktop Helper client (`core/forge-helper-client.js`): loopback/ts.net URL allowlist, a per-device pairing token,
  per-command approval polling (`/approve`, `approveMode`), process kill (`/run/kill`). The token today is long-lived and
  bearer-shaped: possession equals authority for every helper path, which is exactly what P5 bullet 4 replaces.
- `tools/pc-tools.js`: every host-side call already goes through the helper (`H().call`, `H().run`); the helper blocks
  shells and asks for approval. This is the one execution path the app has into the OS, and it is the path P5 hardens.
- V5 capability system and brain manager: declared/verified/available capabilities, path confinement at the workspace
  bridge (`writeFile`/`deleteFile` call the guard themselves - P4 kept that as a source tripwire, noted as a limit).

## What is genuinely missing today (the real P5 work)
- The broker is opt-in and tripwire-grade. Nothing makes it the single source of execution decisions: `Forge.helper`
  calls can be made directly by any page script, legacy workflows (app*.js call sites) do not consult it, and
  `Forge.tools.get(id).run` is only covered because the broker loads first. There is no enumeration of every execution
  entry point with a per-entry decision assertion the way P4 did for tool ids.
- No sandbox concept at all: no capability report ("what can this runtime isolate?"), no read/plan-only mode, no
  fail-closed behaviour when isolation is unavailable. The spec's exit line demands this be proven, not asserted.
- The helper pairing token is long-lived and covers every helper path; an approval approves one command id, but nothing
  binds a granted execution to a scope (path, program, args hash) or makes it single-use from the app's side.
- No threat model document, no escape test suite, no approval-race test (approve twice, approve after expiry, approve
  the wrong id), no process-cancellation proof (kill actually stops the run).
- Windows: the spec orders the OS sandbox adapter to be chosen after real Windows testing. Windows is deferred by the
  user's own message of 2026-12-01 07:49:27 (EXCEPTION-001), so the OS-adapter choice is recorded as DEFERRED and the
  in-browser capability model is designed now, with the Windows-dependent parts marked as unproven until then.

## The design, as slices (each with its own gate, in order)

### Slice 1 - the execution surface, enumerated (ADR-P5-01, ADR-P5-02)
A runtime census of every path that can cause an effect outside the page: the tool registry (already done in P4), the
helper client (`call`, `run`, `approve`, `kill`), the brain workspace bridge (`writeFile`/`deleteFile` and their
siblings), the model gateway, and the legacy call sites in app*.js that touch any of these. The census is a test that
fails when a new effect path appears (same pattern as P4's index.html discovery), plus a written map in
docs/THREAT_MODEL.md. Until the census exists, nothing else in P5 can claim "single source of decisions".

### Slice 2 - the broker as the single decision source (ADR-P5-02)
Route every censused entry point through the broker: the helper client asks for a decision before `call`/`run`
(fail closed when the flag is on); the workspace bridge already asks the guard and gets a behavioural probe instead of
the current source tripwire where feasible; legacy call sites go through the wrapped registry. The kill-switch story
stays: flag off = V5 behaviour. The tripwire limit is restated wherever the claim is made.

### Slice 3 - one-time, scope-bound helper tokens (ADR-P5-03)
The app side of the helper flow gains execution tokens: a decision that grants one execution, bound to a scope
(program + args hash + path scope + expiry + single use). The helper protocol itself is outside this repo (it is the
user's desktop component), so this slice is the app-side contract plus a documented helper-side requirement, tested
against a stubbed helper that honours and rejects tokens. What the real helper does is verified on the user's device,
not claimed here.

### Slice 4 - isolation capability report and the read/plan-only mode (ADR-P5-04)
A capability probe that says what this runtime can isolate (in-browser: no process or filesystem isolation exists; path
confinement is advisory at the app layer; the helper is the only real boundary, and only when paired). Autonomous
execution is refused when the report says the required isolation is absent: planning and reading stay available. This is
the spec's "disable autonomous execution if sandbox unavailable", implemented as a gate the broker checks for
risk:'run' and destructive writes.

### Slice 5 - threat model and the escape suite (ADR-P5-05, ADR-P5-06)
docs/THREAT_MODEL.md: assets, actors, entry points, trust boundaries, and the explicit "cannot defend against" list
(code already running in the page with the user's full privileges). Tests: escape attempts (path traversal past the
scoped path, token reuse, expired token, mismatched scope, approval race: double-approve, approve-after-expiry,
approve-wrong-id, process cancellation: kill stops the stub run), each a named test. The suite proves the app-side
contract; it does not prove the desktop helper itself.

## What this phase will still NOT claim
- No real OS sandbox on Windows: deferred with EXCEPTION-001; the OS-adapter ADR records the decision as pending real
  Windows testing, per the spec's own ordering.
- No defence against in-page code: the broker remains a tripwire; the threat model says so as a boundary, not a caveat.
- No helper-side proof: the helper is the user's desktop component; this repo proves the app honours the contract and
  ships the contract text for the helper.

## Product-scope decisions to record as ADRs (builder's calls, labelled as such)
- ADR-P5-01: the execution surface is enumerated by a runtime census test, not a hand-written list.
- ADR-P5-02: the broker is the single decision source for every censused entry point, behind the existing flag.
- ADR-P5-03: helper executions are bound to one-time, scope-bound tokens; the helper-side protocol is a documented
  requirement, app-side behaviour is what is tested here.
- ADR-P5-04: isolation capability is probed and reported; autonomous execution fails closed to read/plan-only.
- ADR-P5-05: the threat model is a maintained document with a named escape/approval-race/cancellation test per threat.
- ADR-P5-06: the OS sandbox adapter choice is deferred to real Windows testing (EXCEPTION-001); designing against an
  unproven adapter is refused.
