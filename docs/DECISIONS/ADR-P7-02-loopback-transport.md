# ADR-P7-02: one injected transport, loopback-only, redirect and proxy refused
Status: DRAFT r1 - proposed
Phase: P7 (Local Model Runtime)
Supersedes: none

## Context
core/forge-policy.js already has a strict URL parser (no userinfo, no odd ports, http(s) only) and an EGRESS allowlist,
but it guards helper calls, is off by default, and its allowlist includes `*.ts.net`. Model calls in V5 use bare `fetch`
(app.js:97, :122) with no host check at all. A redirect or a proxy turns any host check into decoration.

## Decision
The runtime has exactly one network entry point: an injected `transport` with a fetch-shaped signature, and every
adapter takes it. The runtime never calls global `fetch` itself. The transport refuses, before the socket:
- any URL that is not `http:` (or `https:` when the base URL says TLS) with no userinfo and an explicit or default port;
- any host that is not a literal loopback address (`127.0.0.0/8`, `::1`) or `localhost` whose resolved address is
  loopback at connect time (a name that resolves elsewhere is `E_NON_LOOPBACK`);
- any redirect: requests are issued with `redirect: 'error'`, so a 3xx is `E_REDIRECT`, never followed;
- any proxy: `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` set for this path is `E_PROXY`, and the transport never constructs a
  proxy agent;
- unix sockets, `0.0.0.0`, link-local, and any `*.ts.net` name.
Codes: `E_NON_LOOPBACK`, `E_REDIRECT`, `E_PROXY`, `E_BAD_URL`. The check is a pure function (`classifyBaseUrl`) with its
own tests, so the rule is testable without a socket, and it is exercised end to end against a real loopback stub server.

## Consequences
- Multi-device use is out by construction; V5's tunnel advice (app.js:221) is not a V6 feature and the design says so.
- A proxy-only environment cannot run V6; that is the intended refusal, and it is visible as `E_PROXY`.
- Loopback is not safety: the daemon behind it is trusted (M7), and the runtime says so.
- The transport is the only place egress policy applies to models, so a future allowlist change is one edit, not a hunt.
