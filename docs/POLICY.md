# Policy layer (P5 slice 4, ADR-P5-04)

One module, `core/forge-policy.js`, behind localStorage flag `forge.policy.enforce` (off by default; off = every
wrapper is a V5 pass-through). Page code can flip the flag: a tripwire, not a security boundary (T1). The word
"isolation" is NOT claimed for this phase. Tests: tests/architecture/policy.test.js.

## Capability probe
`Forge.policy.capabilityReport()` is LIVE state, re-checked on every call: the sandbox adapter probe (the stub
isolates nothing; ADR-P5-06), a live helper pairing check (live health + token-accepting info call, never `!!token`),
broker/policy flag states, the resource knobs, and the model gateway's capacity status. Never a cached claim.

## Fail closed to read/plan-only
When the flag is on: `helper.run` (risk:'run') and the helper write paths (`/fs/write`, `/fs/undo`) require a LIVE
paired helper - the only real boundary, ASSUMED here, verified on the user's device. Absent boundary = refusal with
`E_POLICY_NO_BOUNDARY`, before the network. Bridge destructive writes require the in-page guard to exist (advisory
boundary; the guard's own decision is V5's). Reads and plans are never refused by this layer.
Placement note: the check lives in this async wrapper, not the broker's synchronous decide path (recorded in
ADR-P5-04's status).

## Egress policy (T9)
Which hosts the page may talk to, and which may receive KEYS (API keys, the helper token), enforced by a `window.fetch`
wrapper. The host list is the one the census recorded (tests/architecture/execution-surface-baseline.txt):

| host | keys |
| --- | --- |
| 127.0.0.1, localhost, *.ts.net | yes (the pairing token) |
| generativelanguage.googleapis.com, api.groq.com, openrouter.ai, api.cerebras.ai, api.mistral.ai | yes (V5 cloud providers; P7 removes them from the execution path) |
| pypi.org, registry.npmjs.org, cdn.jsdelivr.net | no |

Unknown host: `E_EGRESS_HOST`. Key-bearing request (authorization / x-goog-api-key / api-key / x-api-key header) to a
no-keys host: `E_EGRESS_KEYS`. Both refuse before the network. `Forge.policy.checkEgress(url, headers)` is the pure
decision, exported for tests. This bounds where keys can go; it does not remove cloud providers (P7).

## Resource policy (T10)
One place (`Forge.policy.setResources`) for the knobs the census found per call site:
- `runTimeoutMs` (default 120000): clamps the timeout passed to the helper.
- `maxOutputBytes` (default 1048576): caps command output; truncation is marked `outputTruncated: true` and emitted as
  `policy:output-truncated`, never silent.
- `maxConcurrentRuns` (default 2): excess helper runs refuse with `E_POLICY_CONCURRENCY` - fail closed, no queue.
- `maxConcurrentModelCalls` (default 2): maps onto the model gateway's existing per-provider pool
  (`setProviderMaxConcurrent` for every registered adapter); enforcement is the gateway's own V5 machinery.

## Limits
- The egress wrapper covers `window.fetch` call sites. WebSocket / EventSource / script-src egress (census rows) is
  recorded but NOT wrapped in this slice; stated, not hidden.
- In-page code can flip the flag or call the unwrapped originals it captured earlier (T1). Contracts, not the page.
- The capability report describes; it does not itself isolate anything.
