# Forge V6 threat model (P5)

Maintained document (ADR-P5-05). Slice 1 owns the census and this model; every gate and test in P5 derives from it.
Each threat names the test that proves the defence, or the slice that will add it. The "cannot defend" list is not a
caveat section - it is the boundary of every security claim in this repo.

## Assets
- The user's files on their own computer (reached only through the Desktop Helper).
- The helper pairing token (localStorage `forge.helper.token`): today a long-lived bearer token; possession = authority
  on every helper path.
- Model API keys (Forge settings; cloud providers exist in V5 - P7 removes them from the execution path).
- Project state in the page (`Forge.state.files`): integrity of what the user sees and what brains read/write.
- The user's approval: a click that means "yes, run this". Forging or racing it is an attack.

## Actors
- A brain/model output that is wrong or manipulated (prompt injection through file or web content the app reads).
- A script running in the page (the app's own scripts, a dependency, anything the user pastes into the console).
- Someone with network access to the helper's loopback port, or controlling a host the helper token gets sent to.
- The user's own mistakes (approving the wrong command), which the design must make hard, not impossible to blame.

## Trust boundaries
1. Page <-> Desktop Helper: the only real boundary, and only when paired (pairing = a LIVE health/info response, not
   the presence of a token - review change 5). "The helper is the boundary" is ASSUMED here, verified on the user's
   device, not from this repo.
2. App <-> model providers and registries: network egress (api.groq.com, openrouter.ai, generativelanguage.googleapis.com,
   api.cerebras.ai, api.mistral.ai, pypi.org, registry.npmjs.org, cdn.jsdelivr.net). Keys travel here.
3. Broker <-> tool registry and helper client: an in-page decision point (a tripwire, P4's wording, kept).
4. Workspace bridge <-> project state: in-browser state only (review change 8); it is a project-state integrity
   boundary, NOT an OS boundary.

## Entry points (from the census, tests/architecture/execution-surface-baseline.txt)
16 effect entries (slice 2 reclassified helper approve/kill as the human's auth channel, not executions; slice 3 added
helperTrust.emergencyStop) across Forge.helper (call, run), Forge.brain.project (writeFile, deleteFile),
Forge.brain.manager (lifecycle and task effects), Forge.models (invoke), Forge.helperTrust (emergencyStop). All 16
except emergencyStop are routed through the broker behind the off-by-default flag - emergencyStop is deliberately
unbrokered: the stop button always works. Auth entries: pair, disconnect, setUrl, approve, kill, registerAdapter,
setProviderMaxConcurrent, plus slice 3's helperTrust enable/disable/liftStop, execTokens issue/redeem, sandbox
register; plus the tool registry owned by P4's gate. Call sites: 10 direct helper-call/run sites
(tools/pc-tools.js, tools/game-tools.js), 4 model-invoke sites (brain-manager, brain-workflow, brain-factory,
skills-ui), 1 bridge-write (brain-workflow). Slice 4 added the policy root (Forge.policy: 3 auth + 6 readonly
members, no effect members - its WRAPS refuse, and those members were already censused on their own roots). Network
egress sites and resource knobs (timeout/output/concurrency) are recorded per file in the same baseline. Single
source of decisions when the flag is on: met for the censused surface; as shipped (flag off): NOT met.

## Threats and their tests
- T1 in-page flag flip or grant: page code calls Forge.broker.grant/enable/disable or writes the flag. CANNOT DEFEND
  in-page. Doc line, no test possible; stated in docs/BROKER.md and ADR-P4-03. Same boundary, stated explicitly (P5
  review round 1): Forge.helperTrust.liftStop(), enable() and disable() need NO authentication - page code can lift an
  emergency stop or switch the trust, policy and broker layers off. The stop is a tripwire against mistakes and
  non-page callers, not against code running in the page.
- T2 page-driven approval: Forge.helper.approve(id, yes) is callable by page code with the same bearer token, so the
  page can approve its own request. STILL OPEN as a real defence: page-callable approve exists in V5 and stays
  page-callable (as are kill and liftStop - T1/T2 are the same page-code boundary; the app-side token contract is
  proven against a STUBBED helper only); the row is stated honestly. Landed (slice 3): the helper-issued one-time scope-bound execution token
  protocol (core/forge-exec-token.js + Forge.helperTrust, flag-gated) and the contract for the helper
  (docs/HELPER_TRUST.md). Test: "the stub helper refuses page-driven approvals and approval races" - the stub refuses
  POST /approve carrying the page's bearer token; the real helper's refusal is verified on the user's device.
- T3 helper URL redirect: Forge.helper.setUrl accepts any *.ts.net host and raw() then sends the Bearer token to it.
  Landed (slice 3, flag forge.helper.trust): pair() pins the origin; setUrl to another origin refuses while a token is
  pinned; every token-carrying call re-checks the CURRENT url against the pin before the network; client-side token
  expiry. The pin (origin + expiry) lives in the module CLOSURE, not localStorage, so rewriting storage (url and
  meta together) cannot move the token (review P5-6); after a reload the closure is empty and a stored token fails
  closed with E_HELPER_UNPINNED until the user pairs again. The expiry is the shorter of the 12h client default and
  an expiresAt/tokenExpiresAt the helper exposes on /info (P5-7). Test: "origin pinning and client-side token expiry keep the token off the wrong host" - including direct
  localStorage tampering, proven to send zero requests.
- T4 hidden kill failure: helper.run swallows kill errors and reports 'cancelled'. Landed (slice 3):
  Forge.helperTrust.emergencyStop() refuses run + helper writes (reads stay open), kills every seen running id, and a
  FAILED kill rejects with E_HELPER_KILL_FAILED naming the ids, fires helper:estop-kill-failed, and is never reported
  as 'cancelled'; a kill failing inside run()'s timeout path replaces the quiet message when the flag is on. Review
  round 1: the estop and the policy gate use ONE shared path classification (core/forge-helper-paths.js), so a direct
  call('/run') is refused like run(); running ids are learned from every /run response, so kill-all also covers
  commands started by direct calls. Test: "emergency stop refuses run+writes, keeps reads and the stop button open,
  and a failed kill is loud" Test: "a kill that fails inside run()'s own timeout path replaces the quiet" Test: "P5
  review (P5-1): estop refuses direct call" Test: "P5 review (P5-2): emergency stop kills commands started by DIRECT
  call" Limit, stated: page unload does not cancel a running command - the helper outlives the page, and commands
  started before this module loaded or in an earlier page session are unknown to the page.
- T5 path traversal past a scoped path. Defence: permission-guard validateScopedPath. Test: "escape T5: path
  traversal past a scoped path is blocked, inside and outside the scope" - absolute paths, drive letters, UNC, ~/,
  file:, dot segments, control chars, and a clean path outside the brain's scope, through validateScopedPath and the
  authorize path the tools use.
- T6 approval race: double-approve, approve-after-expiry, approve-wrong-id. Landed (slice 3): one-time scope-bound
  tokens. Test: "the stub helper refuses page-driven approvals and approval races" Test: "the app-side
  execution-token protocol" Note (P5-8): core/forge-exec-token.js is a LIBRARY WITH NO CALLER YET; V5's helper
  returns no execution token, so nothing redeems one until the helper implements docs/HELPER_TRUST.md.
- T7 token replay outside the page: a copied execution token used again. Landed (slice 3): one-time, scope-bound
  tokens; a spent token redeems for nothing (E_TOKEN_SPENT), proven app-side and against the stub. Test: "escape
  T6/T7: token reuse, expiry, scope mismatch and the wrong command id all redeem for nothing". Claim stays
  bounded: prevents OUTSIDE replay of a spent token; says nothing about page-driven approval (T2).
- T8 forged initiator: "autonomous" vs "user-initiated" is caller-asserted today (fromContent and friends); page code
  can forge it. Definitions in docs/P5_DESIGN.md; the initiator is treated as untrusted input in every P5 decision,
  not as a fact. CANNOT DEFEND in-page (explicit id in scripts/threat-gate.mjs); no code defence is claimed.
- T9 egress exfiltration: model calls and registry checks send data and keys off the page (sites in the census
  baseline). Landed (slice 4, flag forge.policy.enforce): a window.fetch wrapper refuses unknown hosts
  (E_EGRESS_HOST) and key-bearing requests to no-keys hosts (E_EGRESS_KEYS), before the network; the host list is the
  census's. Review round 1: strict URL parsing (no userinfo, http(s) only, exact host; *.ts.net https only), and key
  detection over plain objects, Headers instances and pair arrays. Test: "the egress policy bounds which hosts the
  page may talk to, and which may receive keys" Limits, stated: WebSocket, EventSource, script-src, sendBeacon,
  window.open and dynamic import() egress are recorded in the census (it flags new ones) but NOT wrapped; the Gemini key
  moves to a header (app15.js #5) but still leaves the machine on cloud providers - P7 removes cloud from the
  execution path.
- T10 unbounded resources: timeouts, output caps and concurrency existed per-module with no unified policy. Landed
  (slice 4): Forge.policy.setResources unifies the knobs - helper-run timeout clamp, output cap (truncation marked +
  emitted, never silent), helper-run concurrency (refuse, not queue), model-call concurrency mapped onto the gateway's
  existing per-provider pool. Review round 1: the same gates apply to a direct call('/run'). Test: "the resource
  policy clamps timeouts, caps output loudly, and refuses excess concurrency" Test: "P5 review (P5-1): call(" is gated exactly like run()
- T11 project-state confusion through the bridge: writeFile/deleteFile mutate in-browser state under guard checks;
  a brain with a granted permission edits what the user sees. Integrity row: every bridge write is guard-checked and
  audited (existing); the OS is not involved (boundary 4). Test: "the workspace bridge asks the guard behaviourally,
  and a deny is enforced".

## Cannot defend against (each row is a boundary of every claim)
- Code already running in the page with the user's privileges (T1, T2, T8): it can flip flags, call approve, forge
  initiators, read localStorage. P5 defends the CONTRACTS, not the page.
- The desktop helper's own implementation: this repo proves the app side and ships the contract; the helper is
  verified on the user's device.
- Anything Windows: deferred by the user's EXCEPTION-001 (2026-12-01 07:49:27); the OS sandbox adapter choice is
  deferred with it (ADR-P5-06) and no isolation claim is made there.
