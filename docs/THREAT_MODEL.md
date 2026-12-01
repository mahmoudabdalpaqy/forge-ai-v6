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
18 effect entries across Forge.helper (call, run, approve, kill), Forge.brain.project (writeFile, deleteFile),
Forge.brain.manager (lifecycle and task effects), Forge.models (invoke); 3 auth entries (pair, setUrl, registerAdapter);
plus the tool registry owned by P4's gate. Routed through the broker today: the tool registry only, behind an off-by-default
flag. Call sites: 10 direct helper-call/run sites (tools/pc-tools.js, tools/game-tools.js), 4 model-invoke sites
(brain-manager, brain-workflow, brain-factory, skills-ui), 1 bridge-write (brain-workflow). Network egress sites and
resource knobs (timeout/output/concurrency) are recorded per file in the same baseline. Single source of decisions:
NOT met.

## Threats and their tests
- T1 in-page flag flip or grant: page code calls Forge.broker.grant/enable/disable or writes the flag. CANNOT DEFEND
  in-page. Doc line, no test possible; stated in docs/BROKER.md and ADR-P4-03.
- T2 page-driven approval: Forge.helper.approve(id, yes) is callable by page code with the same bearer token, so the
  page can approve its own request. Fix: helper-issued execution token, granted only after a human approves in a channel
  the page cannot drive (helper UI/OS prompt) - ADR-P5-03, slice 3. Test (slice 3): an approval that did not come from
  the helper's own grant flow is refused by the stub helper.
- T3 helper URL redirect: Forge.helper.setUrl accepts any *.ts.net host and raw() then sends the Bearer token to it.
  Fix: pin URL+token to the paired origin, client-side token expiry (ADR-P5-03, slice 3). Test (slice 3): a setUrl to a
  host other than the paired origin refuses to send the token.
- T4 hidden kill failure: helper.run swallows kill errors and reports "cancelled". Emergency stop must refuse all
  risk:'run' and write calls and kill every running id, and a FAILED kill must surface loudly (slice 3). Test (slice 3):
  a stub whose /run/kill fails produces a visible failure, never "cancelled". Note: page unload does not cancel a
  running command - the helper outlives the page; stated as a limit.
- T5 path traversal past a scoped path. Existing: permission-guard validateScopedPath tests; escape cases added with
  the slice-5 suite.
- T6 approval race: double-approve, approve-after-expiry, approve-wrong-id. Slice 3 token model + named tests.
- T7 token replay outside the page: a copied execution token used again. Defence: one-time, scope-bound tokens
  (ADR-P5-03). Claim is bounded: prevents OUTSIDE replay of a spent token; says nothing about page-driven approval (T2).
- T8 forged initiator: "autonomous" vs "user-initiated" is caller-asserted today (fromContent and friends); page code
  can forge it. Definitions in docs/P5_DESIGN.md; the initiator is treated as untrusted input in every P5 decision,
  not as a fact. No code defence is claimed in this phase.
- T9 egress exfiltration: model calls and registry checks send data and keys off the page (sites in the census
  baseline). P5 records and classifies them; a policy gate for egress is slice 4. The Gemini key moves to a header
  (app15.js #5) but still leaves the machine on cloud providers - P7 removes cloud from the execution path.
- T10 unbounded resources: timeouts, output caps and concurrency exist per-module (census resource rows) with no
  unified policy; a runaway or huge output is bounded per call site, not per policy. Slice 4 policy + tests.
- T11 project-state confusion through the bridge: writeFile/deleteFile mutate in-browser state under guard checks;
  a brain with a granted permission edits what the user sees. Integrity row: every bridge write is guard-checked and
  audited (existing); the OS is not involved (boundary 4).

## Cannot defend against (each row is a boundary of every claim)
- Code already running in the page with the user's privileges (T1, T2, T8): it can flip flags, call approve, forge
  initiators, read localStorage. P5 defends the CONTRACTS, not the page.
- The desktop helper's own implementation: this repo proves the app side and ships the contract; the helper is
  verified on the user's device.
- Anything Windows: deferred by the user's EXCEPTION-001 (2026-12-01 07:49:27); the OS sandbox adapter choice is
  deferred with it (ADR-P5-06) and no isolation claim is made there.
