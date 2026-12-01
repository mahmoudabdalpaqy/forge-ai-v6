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

## Definitions the rest of P5 uses (added after design review change 2)
- "Autonomous" execution: an execution whose initiator is NOT a user's own click in this session. The initiator is
  CALLER-ASSERTED today (`fromContent` and similar flags) and page code can forge it, so every P5 decision treats the
  initiator as untrusted input, not as a fact. The read/plan-only gate therefore keys on what an execution DOES
  (risk:'run', destructive write), not on who claims to have asked.
- "Destructive write": a file.create / file.delete / file.write over existing content, project.overwrite, or
  external.publish - the same set the V5 permission guard already calls sensitive-destructive, so one definition serves both.
- "Paired helper": a helper that answers a LIVE health/info call right now. A token sitting in localStorage is not
  pairing. "The helper is the only real boundary" is ASSUMED in this repo and verified on the user's device.

## The design, as slices (revised after design review round 1; each with its own gate, in order)

### Slice 1 - the execution surface census AND the threat model (ADR-P5-01, ADR-P5-05)
The threat model comes first and the census, gates and tests derive from it (review change 4). The census discovers,
at runtime and from the loaded scripts, every path that can cause an effect outside the page: the tool registry (P4
owns it), the helper client, the workspace bridge, the model gateway, the legacy call sites, AND the network egress
paths (model providers in app.js, PyPI/npm checks in app2.js, the app15.js fetch wrapper) and the resource paths
(timeouts, output caps, concurrency knobs), each recorded per file in the census baseline. docs/THREAT_MODEL.md carries
the threats; each threat names its test or the slice that adds it; each "cannot defend" row is a doc line.

### Slice 2 - the broker as the single decision source (ADR-P5-02)
Route every censused entry point through the broker's decision, fail closed when the flag is on, flag OFF by default,
V5 unchanged. The tripwire limit is restated wherever the claim is made.

### Slice 3 - helper trust: tokens, origin pinning, live pairing, emergency stop (ADR-P5-03)
- Execution tokens are ISSUED BY THE HELPER after a human approves in a channel the page cannot drive (helper UI / OS
  prompt); the page presents, it never grants. Page-callable `Forge.helper.approve()/kill()` with the same bearer token
  is a threat-model row (T2), and the only claim made is that OUTSIDE replay of a spent token authorises nothing.
- Origin pinning: the helper URL and token are pinned to the paired origin; a setUrl to another host refuses to send
  the token, and the token gets a client-side expiry (T3).
- "Paired" means a live health/info answer, not `!!token` (T-review change 5).
- Emergency stop: refuse all risk:'run' and write calls and kill every running id; a FAILED kill surfaces loudly -
  helper.run must not swallow a kill error and report "cancelled". A failing kill is a named test. Page unload does not
  cancel a running command; stated as a limit.
App-side contract + stub-tested token protocol only; what the real helper does is verified on the user's device.

### Slice 4 - capability probe, read/plan-only, egress and resource policy (ADR-P5-04)
A live capability probe reports what this runtime can isolate; risk:'run' and destructive writes fail closed when the
required boundary is absent (helper unpaired by the live check), while read and plan paths stay open. A network egress
policy (which hosts, with keys or without) and a resource policy (timeouts, output caps, concurrency) unify the per-call-site
knobs the census found. Because these two were missing from the first draft, this phase is NEVER called "isolation"
until their tests exist - and the close wording below still does not use the word (review change 3).

### Slice 5 - the escape suite (ADR-P5-05)
One named test per threat-model row that has a code defence: path traversal past a scoped path, token reuse / expiry /
scope mismatch, double-approve, approve-after-expiry, approve-wrong-id, a failing kill, a setUrl token-leak attempt.
The suite proves the app-side contract; it does not claim to prove the desktop helper.

## Close wording for P5 (fixed by the design review, change 9)
P5 closes, at most, as: "the app-side execution contract, with a stub-tested helper token protocol, a brokered
execution surface and a named-test escape suite". It does NOT close as "Secure Runtime done", "isolation proven" or
"approvals bound" - those need the real helper verified on the user's device and Windows tested. `terminal.execute`
stays denied until the OS gate is attached.

## What this phase will still NOT claim
- No real OS sandbox on Windows: deferred with EXCEPTION-001; the OS-adapter ADR records the decision as pending real
  Windows testing, per the spec's own ordering. The deferral covers the Windows run only; no other spec bullet is dropped.
- No defence against in-page code: the broker remains a tripwire; the threat model says so as a boundary, not a caveat.
- No helper-side proof: the helper is the user's desktop component; this repo proves the app honours the contract and
  ships the contract text for the helper.
- The word "isolation" is not claimed for this phase (egress and resource policy were added only after review; the
  Windows adapter is unchosen).

## Product-scope decisions to record as ADRs (builder's calls, labelled as such)
- ADR-P5-01: the execution surface is enumerated by a runtime census test, not a hand-written list.
- ADR-P5-02: the broker is the single decision source for every censused entry point, behind the existing flag.
- ADR-P5-03: helper executions are bound to one-time, scope-bound tokens; the helper-side protocol is a documented
  requirement, app-side behaviour is what is tested here.
- ADR-P5-04: isolation capability is probed and reported; autonomous execution fails closed to read/plan-only.
- ADR-P5-05: the threat model is a maintained document with a named escape/approval-race/cancellation test per threat.
- ADR-P5-06: the OS sandbox adapter choice is deferred to real Windows testing (EXCEPTION-001); designing against an
  unproven adapter is refused.
