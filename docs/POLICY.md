# Policy layer (P5 slice 4, ADR-P5-04)

One module, `core/forge-policy.js`, behind localStorage flag `forge.policy.enforce` (off by default; off = every
wrapper is a V5 pass-through). Page code can flip the flag: a tripwire, not a security boundary (T1). The word
"isolation" is NOT claimed for this phase. Tests: tests/architecture/policy.test.js.

## Capability probe
`Forge.policy.capabilityReport()` is LIVE state, re-checked on every call: the sandbox adapter probe (the stub
isolates nothing; ADR-P5-06), a live helper pairing check (live health + token-accepting info call, never `!!token`),
broker/policy flag states, the resource knobs, and the model gateway's capacity status. Never a cached claim.

## Fail closed to read/plan-only
When the flag is on, every helper path is classified by ONE shared map (`core/forge-helper-paths.js`, also used by the
broker and helper trust): `run` and `write` paths (`helper.run`, `call('/run')`, `/fs/write`, `/fs/undo`) require a LIVE
paired helper - the only real boundary, ASSUMED here, verified on the user's device. Absent boundary = refusal with
`E_POLICY_NO_BOUNDARY`, before the network. A path the map does not list refuses with `E_POLICY_UNKNOWN_PATH`.
`read` paths and the human's `auth` channel (approve/kill/pair/revoke) are never refused by this layer. A direct
`call('/run')` gets the same boundary, concurrency and timeout-clamp gates as `run()` (review P5-1).
The workspace bridge (`Forge.brain.project.writeFile`) is NOT wrapped: it has a synchronous contract that callers read
immediately, so a wrapper would break it (review P5-5). Its boundary stays V5's guard, proven behaviourally in slice 2;
`executionBoundary('bridge-write')` remains as a check function only.
Placement note: the check lives in this async wrapper, not the broker's synchronous decide path (recorded in
ADR-P5-04's status).

## Egress policy (T9)
Which hosts the page may talk to, and which may receive KEYS (API keys, the helper token), enforced by a `window.fetch`
wrapper. The host list is the one the census recorded (tests/architecture/execution-surface-baseline.txt):

| host | keys |
| --- | --- |
| 127.0.0.1, localhost (http or https) | yes (the pairing token) |
| *.ts.net (https ONLY) | yes (the pairing token) |
| generativelanguage.googleapis.com, api.groq.com, openrouter.ai, api.cerebras.ai, api.mistral.ai | yes (V5 cloud providers; P7 removes them from the execution path) |
| pypi.org, registry.npmjs.org, cdn.jsdelivr.net | no |

URL parsing is strict (review P5-3): only plain http(s) URLs; userinfo (`127.0.0.1:1@evil.example`), protocol-relative,
other schemes, IPv6 literals and non-numeric ports refuse; the host must match exactly. Key detection (review P5-4)
covers ONLY `init.headers` given as a plain object (case-insensitive), a `Headers` instance or an array of pairs. NOT
covered: the headers of a `Request` object passed as the first argument, keys in the query string (`?key=...`), the
port (any numeric port on an allowed host passes), and redirects (the check is on the first URL only). Inputs may be a
string, a `URL` or a Request-like `{url}`; only the URL is read from the last two.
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
- The egress wrapper covers `window.fetch` call sites. WebSocket, EventSource, script-src, `navigator.sendBeacon`,
  `window.open` and remote dynamic `import()` are NOT wrapped; the census detects new ones and fails on any that is
  not in its baseline. Stated, not hidden.
- In-page code can flip the flag or call the unwrapped originals it captured earlier (T1). Contracts, not the page.
- The capability report describes; it does not itself isolate anything.
