# ADR-P7-02: one injected transport, two enforcement profiles
Status: DRAFT r2 - proposed (revised after design review 1, R1)
Phase: P7 (Local Model Runtime)
Supersedes: none

## Context
Review 1 found the load-bearing gap: the first draft never said where `packages/model` runs. In a page you cannot pin
DNS, cannot read proxy environment variables, and cannot assert that an attempt "never left the process". Writing those
as page guarantees would have been a false claim. Meanwhile V5's model calls use bare `fetch` (app.js:97, :122) with no
host check, and core/forge-policy.js's parser (which does exist) guards helper calls only.

## Decision
Exactly one network entry point: an injected `transport` with a fetch-shaped signature; every adapter takes it and the
runtime never calls global `fetch` itself. Two profiles, because two environments can enforce different things.
Browser profile (the page, where V6 runs) enforces, before any socket:
- the host is a LITERAL loopback address (`127.0.0.0/8`, `::1`); hostnames are refused outright, `localhost` included,
  which disposes of DNS rebinding by construction instead of by a resolution check;
- `http:`, or `https:` when the base URL says TLS; an explicit port; no userinfo; no `0.0.0.0`, no link-local, no unix
  socket, no `*.ts.net`;
- `redirect: 'error'`, so a 3xx is `E_REDIRECT` and is never followed.
Node harness profile (tests and scripts, where evidence is produced) enforces the same rules plus proxy-environment
refusal (`HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` -> `E_PROXY`, never constructing a proxy agent), plus the capture and
deny-all transports.
The rule itself is a pure function (`classifyBaseUrl`) with its own tests, so it is testable without a socket; the
end-to-end cases run against a real `http.createServer` stub on `127.0.0.1`.

## Consequences
- Claims split by environment, and the close wording says which is which: in the page, "the transport refuses any host
  that is not a literal loopback address"; in the Node harness, "zero non-loopback attempts on the V6 model path", read
  from the capture log. DNS pinning and proxy refusal are harness-only proofs.
- Multi-device use is out by construction; V5's tunnel advice (app.js:221) is not a V6 feature.
- In the Node harness a proxy-only environment is refused as `E_PROXY`; in the page a proxy is invisible to the runtime,
  which can neither detect nor refuse one, and the close wording must not imply proxy safety in the shipped app.
- Loopback is not safety: the daemon behind it is trusted (M7), and any other page in the same browser can reach it. P7
  neither causes nor prevents that second fact.
