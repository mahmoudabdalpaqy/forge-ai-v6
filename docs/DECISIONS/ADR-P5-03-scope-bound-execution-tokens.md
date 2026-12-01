# ADR-P5-03: helper executions are bound to one-time, scope-bound tokens the HELPER issues

Status: IMPLEMENTED app-side in P5 slice 3 (core/forge-exec-token.js, core/forge-helper-trust.js, flag-gated off by default; docs/HELPER_TRUST.md carries the helper contract). The helper-side protocol remains a handoff requirement verified on the user's device. (Design text below as accepted.)

## Context
The helper pairing token is long-lived and covers every helper path: possession equals authority. Worse, the page can
call `Forge.helper.approve(id, yes)` with that same token, so the page can approve its own execution request - the
approval is not a human decision the page cannot reach. And `setUrl` accepts any `*.ts.net` host, after which `raw()`
sends the Bearer token to it (threat-model T2, T3). The helper itself is the user's desktop component, not this repo.

## Decision
- An execution token is ISSUED BY THE HELPER after a human approves in a channel the page cannot drive (helper UI or an
  OS prompt). The page presents requests; it never grants. The token carries a nonce, an expiry, a scope (program,
  args hash, path scope), and is single-use.
- The helper URL and token are pinned to the paired origin: a `setUrl` to a different host refuses to send the token,
  and the token gets a client-side expiry.
- The app-side contract is proven against a stub helper that honours and rejects tokens: reuse, expiry, scope mismatch,
  a page-forged approval, and a setUrl token-leak attempt are all refusals, each a named test.
- The bounded claim, in exactly these words: an OUTSIDE replay of a spent token authorises nothing. No claim is made
  about page-driven approval beyond moving the grant into the helper's own channel, and that claim is verified on the
  user's device, not from this repo.

## Consequences
- Approval becomes a human act in a channel the page cannot drive, instead of a same-origin function call.
- A stolen or replayed approval authorises nothing beyond its one scope and its one use - for outside replay only.
- The helper-side protocol is an explicit handoff requirement for the desktop component, verified there.

Review round 1 note: the origin/expiry pin lives in the helper-trust module closure, not localStorage; the app-side token library (core/forge-exec-token.js) has no caller until the helper implements the contract. Accepted ADR is not an implemented guarantee.
